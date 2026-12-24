import { Buffer } from "node:buffer"

export const TASK_ID = `audiogen_${"a1".repeat(16)}`
export const WAV_URL = "https://files.example/clip.wav?sig=secret"
export const VOICE_ID = "voice_vc_1"

// A silent 16-bit stereo WAV with the same layout as Sound's clips.
export function silentWav(seconds: number, sampleRate = 48_000): Buffer<ArrayBuffer> {
  const byteRate = sampleRate * 4
  const size = Math.round(seconds * byteRate)
  const wav = Buffer.alloc(44 + size)
  wav.write("RIFF", 0, "latin1")
  wav.writeUInt32LE(36 + size, 4)
  wav.write("WAVEfmt ", 8, "latin1")
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(byteRate, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36, "latin1")
  wav.writeUInt32LE(size, 40)
  return wav
}

// Sound answers tool calls with an event stream that carries one JSON-RPC message.
export function toolResponse(result: Record<string, unknown>): Response {
  return new Response(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\r\n\r\n`, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

export function clipResult(...notes: string[]): Record<string, unknown> {
  return {
    content: [
      { type: "resource_link", mimeType: "audio/wav", _meta: { "openai/downloadUrl": WAV_URL } },
      {
        type: "resource_link",
        mimeType: "application/octet-stream",
        _meta: { "openai/downloadUrl": "https://files.example/clip.dat" },
      },
      ...notes.map((text) => ({ type: "text", text })),
      { type: "text", text: `Task ID: ${TASK_ID}` },
    ],
    isError: false,
    structuredContent: null,
  }
}

export function requestBody(init: RequestInit | undefined) {
  return JSON.parse(init?.body as string)
}

export function isolateProviderEnv(directory: string) {
  const keys = [
    "OPENCODE_AUTH_CONTENT",
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "GPT_AUDIOGEN_AUTH_PROVIDER",
    "GPT_AUDIOGEN_OMNIROUTE_API_KEY",
    "GPT_AUDIOGEN_OMNIROUTE_BASE_URL",
  ]
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  for (const key of keys) delete process.env[key]
  process.env.OPENCODE_AUTH_CONTENT = "{}"
  process.env.CODEX_HOME = directory
  process.env.XDG_CONFIG_HOME = directory
  return () => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
  }
}
