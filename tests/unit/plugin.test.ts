import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { Info, ToolEditor, ToolContext as V2ToolContext } from "@opencode/plugin/promise/tool"
import type { PluginInput, ToolContext as V1ToolContext } from "@opencode-ai/plugin"
import plugin from "../../src/index"
import { clipResult, isolateProviderEnv, silentWav, toolResponse, WAV_URL } from "./fixtures"

const originalFetch = globalThis.fetch
const wav = silentWav(1)
const input = { prompt: "a knock", out: "knock.wav", seconds: 1 }
let restoreEnv: () => void
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "plugin-"))
  restoreEnv = isolateProviderEnv(dir)
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  restoreEnv()
  await rm(dir, { recursive: true, force: true })
})

function mockFetch() {
  const fetchMock = mock(async (url: string, _init?: RequestInit) =>
    url === WAV_URL ? new Response(wav) : toolResponse(clipResult()),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

async function registerV2(credential: unknown): Promise<Info[]> {
  const registered: Info[] = []
  await plugin.setup({
    tool: {
      transform: async (edit: (editor: ToolEditor) => void) => {
        edit({ add: (tool: Info) => registered.push(tool) } as unknown as ToolEditor)
      },
    },
    integration: { connection: { active: async () => ({ id: "cred" }), resolve: async () => credential } },
    provider: { get: async () => ({ data: { settings: {} } }) },
    session: { get: async () => ({ location: { directory: dir } }) },
  } as unknown as Context)
  return registered
}

describe("V2 plugin", () => {
  test("registers both tools as plain JSON Schema outside Code Mode", async () => {
    const tools = await registerV2(undefined)

    expect(tools.map((tool) => tool.name)).toEqual(["gpt_audiogen", "gpt_audio_voices"])
    for (const tool of tools) {
      expect(JSON.parse(JSON.stringify(tool.input))).toEqual(tool.input)
      expect(tool.options?.codemode).toBe(false)
    }
    expect(tools[0].input).toMatchObject({
      type: "object",
      required: ["prompt", "out", "seconds"],
      properties: { seconds: { minimum: 0.1, maximum: 180 } },
    })
  })

  test("uses the active OpenAI connection and saves into the session directory", async () => {
    const fetchMock = mockFetch()
    const [tool] = await registerV2({
      type: "oauth",
      methodID: "chatgpt-browser",
      access: "tok",
      metadata: { accountID: "acct" },
    })

    const result = await tool.execute(input, { sessionID: "ses_1" } as V2ToolContext)

    const savedPath = path.join(dir, "knock.wav")
    expect(await readFile(savedPath)).toEqual(wav)
    expect(result).toMatchObject({
      content: expect.stringContaining(`Generated audio saved to ${savedPath}.`),
      metadata: { out: savedPath, provider: "codex" },
    })
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: "Bearer tok",
      "ChatGPT-Account-Id": "acct",
    })
  })
})

describe("V1 plugin", () => {
  test("uses the stored ChatGPT sign-in and saves into the session directory", async () => {
    process.env.OPENCODE_AUTH_CONTENT = JSON.stringify({ openai: { type: "oauth", access: "tok" } })
    mockFetch()
    const hooks = await plugin.server({} as PluginInput)
    expect(Object.keys(hooks.tool ?? {})).toEqual(["gpt_audiogen", "gpt_audio_voices"])

    const result = await hooks.tool?.gpt_audiogen?.execute(input, { directory: dir } as V1ToolContext)

    const savedPath = path.join(dir, "knock.wav")
    expect(await readFile(savedPath)).toEqual(wav)
    expect(result).toMatchObject({ metadata: { out: savedPath, provider: "codex" } })
  })
})
