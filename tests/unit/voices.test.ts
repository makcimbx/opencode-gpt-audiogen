import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { AuthSources } from "../../src/auth"
import { createVoicesTool, searchVoices } from "../../src/voices"
import { isolateProviderEnv, requestBody, toolResponse } from "./fixtures"

const voices = [
  { voice_id: "voice_vc_1", description: "A cold Boston guard. She clips her words." },
  { voice_id: "voice_vc_2", description: "Low baritone narrator with an Irish lilt. He takes his time." },
  { voice_id: "voice_vc_3", description: "A bright Irish teenager." },
]

const originalFetch = globalThis.fetch
let restoreEnv: () => void
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "voices-"))
  restoreEnv = isolateProviderEnv(dir)
  globalThis.fetch = mock(async () => toolResponse({ structuredContent: { voices } })) as unknown as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  restoreEnv()
  await rm(dir, { recursive: true, force: true })
})

describe("searchVoices", () => {
  test("puts voices that match more words first and leaves out the rest", () => {
    expect(searchVoices(voices, "Irish, baritone").map((voice) => voice.voice_id)).toEqual(["voice_vc_2", "voice_vc_3"])
  })

  test("matches word beginnings but not the middle of a word", () => {
    expect(searchVoices(voices, "narrat").map((voice) => voice.voice_id)).toEqual(["voice_vc_2"])
    expect(searchVoices(voices, "aritone")).toEqual([])
  })

  test("matches short words only as whole words", () => {
    expect(searchVoices(voices, "he").map((voice) => voice.voice_id)).toEqual(["voice_vc_2"])
    expect(searchVoices(voices, "she").map((voice) => voice.voice_id)).toEqual(["voice_vc_1"])
  })

  test("returns every voice for an empty query", () => {
    expect(searchVoices(voices, "  ")).toEqual(voices)
  })
})

describe("gpt_audio_voices", () => {
  const codex: AuthSources = { openai: async () => ({ type: "oauth", access: "tok" }) }

  test("lists matching voices with their IDs up to the limit", async () => {
    const result = await createVoicesTool(() => codex).execute({ query: "irish", limit: 1 }, dir)

    expect(result).toEqual({
      message:
        "Showing 1 of 2 matching voices (3 in the catalog).\n" +
        "- voice_vc_2: Low baritone narrator with an Irish lilt. He takes his time.",
      metadata: { total: 3, found: 2, shown: 1 },
    })
  })

  test("suggests another search when nothing matches", async () => {
    const result = await createVoicesTool(() => codex).execute({ query: "klingon" }, dir)

    expect(result.message).toContain("None of the 3 voices match")
  })

  test("reads the catalog through OmniRoute without a ChatGPT sign-in", async () => {
    const fetchMock = mock(async (_url: string, _init: RequestInit) =>
      Response.json({ source: "voicecaster", total: voices.length, voices }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const sources: AuthSources = {
      openai: async () => undefined,
      omniroute: async () => ({ key: "omni-key", baseURL: "https://llm.example/v1" }),
    }

    const result = await createVoicesTool(() => sources).execute({ query: "boston" }, dir)

    expect(result.metadata).toEqual({ total: 3, found: 1, shown: 1 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://llm.example/v1/audio/generations")
    expect(requestBody(init)).toEqual({ model: "codex/sound", action: "list_voices" })
  })
})
