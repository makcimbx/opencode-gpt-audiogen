import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createAudiogenTool } from "../../src/audiogen"
import type { AuthSources } from "../../src/auth"
import { clipResult, isolateProviderEnv, requestBody, silentWav, toolResponse, VOICE_ID, WAV_URL } from "./fixtures"

const originalFetch = globalThis.fetch
const codex: AuthSources = { openai: async () => ({ type: "oauth", access: "tok" }) }
const omniroute: AuthSources = {
  openai: async () => undefined,
  omniroute: async () => ({ key: "omni-key", baseURL: "https://llm.example/v1" }),
}
const wav = silentWav(1.5)
let restoreEnv: () => void
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "audiogen-"))
  restoreEnv = isolateProviderEnv(dir)
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  restoreEnv()
  await rm(dir, { recursive: true, force: true })
})

function mockFetch(...notes: string[]) {
  const fetchMock = mock(async (url: string, _init?: RequestInit) =>
    url.endsWith("/ps/mcp") ? toolResponse(clipResult(...notes)) : new Response(wav),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

function run(sources: AuthSources, input: Record<string, unknown>, signal?: AbortSignal) {
  return createAudiogenTool(() => sources).execute(input, dir, signal)
}

describe("gpt_audiogen", () => {
  test("saves a clip from ChatGPT Sound and reports its duration and remarks", async () => {
    mockFetch("This recording has a long quiet ending.")

    const result = await run(codex, { prompt: "a knock", out: "sfx/knock.wav", seconds: 1.5 })

    const savedPath = path.join(dir, "sfx", "knock.wav")
    expect(await readFile(savedPath)).toEqual(wav)
    expect(result).toEqual({
      message:
        `Generated audio saved to ${savedPath}. ` +
        `The clip is 1.5 seconds long (WAV, 48000 Hz, stereo, ${wav.length} bytes). ` +
        "Sound says: This recording has a long quiet ending.",
      metadata: { out: savedPath, versioned: false, provider: "codex", seconds: 1.5 },
    })
  })

  test("falls back to OmniRoute without a ChatGPT sign-in", async () => {
    const fetchMock = mockFetch()

    const result = await run(omniroute, { prompt: "a knock", out: "knock.wav", seconds: 1.5 })

    expect(result.metadata.provider).toBe("omniroute")
    expect(fetchMock.mock.calls[0][0]).toBe("https://llm.example/v1/audio/generations")
    expect(await readFile(path.join(dir, "knock.wav"))).toEqual(wav)
  })

  test("versions the file instead of overwriting it", async () => {
    mockFetch()
    const input = { prompt: "a knock", out: "knock.wav", seconds: 1.5 }
    await run(codex, input)

    const result = await run(codex, input)

    expect(result.metadata).toMatchObject({ out: path.join(dir, "knock-v2.wav"), versioned: true })
    expect(result.message).toContain(`the requested path ${path.join(dir, "knock.wav")} already existed`)
  })

  test("rounds seconds to 0.1, drops null arguments and normalizes line breaks", async () => {
    const fetchMock = mockFetch()

    await run(codex, {
      prompt: "a",
      out: "a.wav",
      seconds: 0.30000000000000004,
      seed: null,
      transcript: null,
      voice: null,
    })
    await run(codex, { prompt: "a", out: "a.wav", seconds: 2, transcript: "One.\r\nTwo.", voice: VOICE_ID })

    const calls = fetchMock.mock.calls.filter(([url]) => url !== WAV_URL).map(([, init]) => requestBody(init).params)
    expect(calls[0].arguments).toEqual({ caption: { description: "a" }, seconds: 0.3 })
    expect(calls[1].arguments.transcript[0].text).toBe("One.\nTwo.")
  })

  test.each([
    ["a transcript without a voice", { transcript: "Hello." }, "transcript and voice go together"],
    ["a voice without a transcript", { voice: VOICE_ID }, "transcript and voice go together"],
    ["an invented voice", { transcript: "Hello.", voice: "alloy" }, "voice must be an ID returned by gpt_audio_voices"],
    ["another file type", { out: "a.mp3" }, "out must be a path ending in .wav"],
    ["a clip that is too long", { seconds: 181 }, "seconds"],
  ])("rejects %s before any request", async (_name, override, message) => {
    const fetchMock = mockFetch()

    const result = run(codex, { prompt: "a", out: "a.wav", seconds: 1, ...override })

    await expect(result).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("speaks through OmniRoute in the chosen voice", async () => {
    const fetchMock = mockFetch()

    await run(omniroute, { prompt: "calm", out: "a.wav", seconds: 2, transcript: "One.\r\nTwo.", voice: VOICE_ID })

    expect(requestBody(fetchMock.mock.calls[0][1])).toEqual({
      model: "codex/sound",
      input: "calm",
      seconds: 2,
      response_format: "wav",
      voice: VOICE_ID,
      transcript: "One.\nTwo.",
    })
  })

  test("sends parallel OmniRoute requests one at a time, also after a failure", async () => {
    let active = 0
    let mostActive = 0
    const statuses = [502, 200, 200]
    const fetchMock = mock(async () => {
      active++
      mostActive = Math.max(mostActive, active)
      await Bun.sleep(5)
      active--
      return new Response(wav, { status: statuses.shift() })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const results = await Promise.allSettled(
      ["a.wav", "b.wav", "c.wav"].map((out) => run(omniroute, { prompt: "a", out, seconds: 1 })),
    )

    // Any of the calls can be the first one to reach the queue.
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "fulfilled", "rejected"])
    expect(mostActive).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  test("does not switch to OmniRoute after a failed ChatGPT request", async () => {
    const fetchMock = mock(async (_url: string) => new Response("busy", { status: 429 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = run({ ...omniroute, ...codex }, { prompt: "a", out: "a.wav", seconds: 1 })

    await expect(result).rejects.toThrow("sound request failed: 429 busy")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("does not save a response that is not audio", async () => {
    globalThis.fetch = mock(async () => new Response("<html>gateway</html>")) as unknown as typeof fetch

    const result = run(omniroute, { prompt: "a", out: "a.wav", seconds: 1 })

    await expect(result).rejects.toThrow("the response is not a WAV file")
    expect(existsSync(path.join(dir, "a.wav"))).toBe(false)
  })

  test("stops when the user cancels", async () => {
    const controller = new AbortController()
    const reason = new Error("cancelled by the user")
    globalThis.fetch = mock(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
          controller.abort(reason)
        }),
    ) as unknown as typeof fetch

    const result = run(codex, { prompt: "a", out: "a.wav", seconds: 1 }, controller.signal)

    await expect(result).rejects.toBe(reason)
  })
})
