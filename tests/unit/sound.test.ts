import { afterEach, describe, expect, mock, test } from "bun:test"
import { generateViaSound, listVoicesViaSound } from "../../src/sound"
import type { OpenAIAuth } from "../../src/types"
import { clipResult, requestBody, silentWav, TASK_ID, toolResponse, VOICE_ID, WAV_URL } from "./fixtures"

const originalFetch = globalThis.fetch
const auth: OpenAIAuth = { type: "oauth", access: "tok", accountId: "acct" }
const wav = silentWav(0.1)

afterEach(() => {
  globalThis.fetch = originalFetch
})

// Serves the given tool results in order, and the WAV at its download link.
function mockSound(...results: Record<string, unknown>[]) {
  const fetchMock = mock(async (url: string, _init?: RequestInit) => {
    if (url === WAV_URL) return new Response(wav)
    const result = results.shift()
    if (!result) throw new Error("unexpected tool call")
    return toolResponse(result)
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

describe("generateViaSound", () => {
  test("calls generate_audio with ChatGPT credentials and downloads the WAV without them", async () => {
    const fetchMock = mockSound(clipResult())

    const clip = await generateViaSound(auth, { prompt: "a knock", seconds: 2, seed: 7 })

    expect(clip).toEqual({ wav, notes: [] })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://chatgpt.com/backend-api/ps/mcp")
    expect(init?.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer tok",
      "ChatGPT-Account-Id": "acct",
      "X-OpenAI-Product-Sku": "codex",
      originator: "opencode",
    })
    expect(requestBody(init)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "sound.generate_audio",
        arguments: { caption: { description: "a knock" }, seconds: 2, seed: 7 },
      },
    })
    expect(fetchMock.mock.calls[1][0]).toBe(WAV_URL)
    expect(fetchMock.mock.calls[1][1]?.headers).toBeUndefined()
  })

  test("speaks through extend_audio with the chosen voice", async () => {
    const fetchMock = mockSound(clipResult())

    await generateViaSound(auth, {
      prompt: "calm, quiet room",
      seconds: 8,
      speech: { transcript: "Hello there.", voice: VOICE_ID },
    })

    expect(requestBody(fetchMock.mock.calls[0][1]).params).toEqual({
      name: "sound.extend_audio",
      arguments: {
        caption: { description: "calm, quiet room" },
        seconds: 8,
        voice_id: VOICE_ID,
        transcript: [{ text: "Hello there.", start: 0, end: 8 }],
      },
    })
  })

  test("waits for an unfinished task and returns Sound's remarks without the task ID", async () => {
    const pending = { content: [{ type: "text", text: `Still working. Task ID: ${TASK_ID}` }], isError: false }
    const fetchMock = mockSound(pending, pending, clipResult("This recording has a long quiet ending."))

    const clip = await generateViaSound(auth, { prompt: "rain", seconds: 120 }, undefined, 1)

    expect(clip.notes).toEqual(["This recording has a long quiet ending."])
    expect(requestBody(fetchMock.mock.calls[1][1]).params).toEqual({
      name: "sound.get_audio_result",
      arguments: { task_id: TASK_ID },
    })
    // One generation, two polls and one download.
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  test("reports a tool error and does not repeat the request", async () => {
    const fetchMock = mockSound({ content: [{ type: "text", text: "Usage limit reached." }], isError: true })

    const result = generateViaSound(auth, { prompt: "rain", seconds: 1 })

    await expect(result).rejects.toThrow("Sound rejected the request: Usage limit reached.")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("reports the status and body of a failed HTTP request", async () => {
    globalThis.fetch = mock(async () => new Response("expired", { status: 401 })) as unknown as typeof fetch

    const result = generateViaSound(auth, { prompt: "rain", seconds: 1 })

    await expect(result).rejects.toThrow("sound request failed: 401 expired")
  })

  test("reads a JSON-RPC error from a plain JSON response", async () => {
    globalThis.fetch = mock(async () =>
      Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "unknown tool" } }),
    ) as unknown as typeof fetch

    const result = generateViaSound(auth, { prompt: "rain", seconds: 1 })

    await expect(result).rejects.toThrow("sound request failed: unknown tool")
  })

  test("fails when the result has neither a clip nor a task", async () => {
    mockSound({ content: [{ type: "text", text: "ok" }], isError: false })

    const result = generateViaSound(auth, { prompt: "rain", seconds: 1 })

    await expect(result).rejects.toThrow("Sound returned neither a clip nor a task to wait for")
  })

  test("does not reveal the signed link when the download fails", async () => {
    globalThis.fetch = mock(async (url: string) =>
      url === WAV_URL ? new Response("denied", { status: 403 }) : toolResponse(clipResult()),
    ) as unknown as typeof fetch

    const error = await generateViaSound(auth, { prompt: "rain", seconds: 1 }).catch((e: Error) => e)

    expect((error as Error).message).toBe("Sound generated the clip, but downloading it failed: 403")
  })
})

describe("listVoicesViaSound", () => {
  test("returns the voices of the shared catalog", async () => {
    const voices = [{ voice_id: VOICE_ID, description: "Calm." }]
    const fetchMock = mockSound({ content: [], structuredContent: { source: "voicecaster", total: 1, voices } })

    expect(await listVoicesViaSound(auth)).toEqual(voices)
    expect(requestBody(fetchMock.mock.calls[0][1]).params).toEqual({
      name: "sound.list_voices",
      arguments: { source: "voicecaster" },
    })
  })
})
