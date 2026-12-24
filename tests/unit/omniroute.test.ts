import { afterEach, describe, expect, mock, test } from "bun:test"
import { generateViaOmniRoute } from "../../src/omniroute"
import type { OmniRouteAuth } from "../../src/types"
import { requestBody, silentWav } from "./fixtures"

const originalFetch = globalThis.fetch
const auth: OmniRouteAuth = { type: "api", key: "omni-key", baseURL: "https://llm.example/v1" }

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("generateViaOmniRoute", () => {
  test("sends only the documented fields and returns the WAV body", async () => {
    const wav = silentWav(0.1)
    const fetchMock = mock(async (_url: string, _init: RequestInit) => new Response(wav))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const clip = await generateViaOmniRoute(auth, { prompt: "a knock", seconds: 1.5 })

    expect(clip).toEqual({ wav, notes: [] })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://llm.example/v1/audio/generations")
    expect(init.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer omni-key" })
    expect(requestBody(init)).toEqual({
      model: "codex/sound",
      input: "a knock",
      seconds: 1.5,
      response_format: "wav",
    })
  })

  test("passes the seed, including zero", async () => {
    const fetchMock = mock(async (_url: string, _init: RequestInit) => new Response(silentWav(0.1)))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await generateViaOmniRoute(auth, { prompt: "a knock", seconds: 1, seed: 0 })

    expect(requestBody(fetchMock.mock.calls[0][1]).seed).toBe(0)
  })

  test("reports the status and body of a failed request without repeating it", async () => {
    const fetchMock = mock(async () =>
      Response.json({ error: { message: "Sound: generate failed", type: "sound_error" } }, { status: 502 }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = generateViaOmniRoute(auth, { prompt: "a knock", seconds: 1 })

    await expect(result).rejects.toThrow(
      'omniroute sound request failed: 502 {"error":{"message":"Sound: generate failed","type":"sound_error"}}',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
