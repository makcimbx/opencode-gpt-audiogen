import { Buffer } from "node:buffer"
import type { AudioClip, AudioRequest, OmniRouteAuth, Voice } from "./types"

let lastRequest: Promise<unknown> = Promise.resolve()

// The gateway serves one sound request per key at a time and answers 429 to the others, the voice catalog included.
// A task starts its own timeout, so the wait for its turn does not count against it.
export function queueOmniRoute<T>(task: () => Promise<T>): Promise<T> {
  const result = lastRequest.then(task)
  lastRequest = result.catch(() => {})
  return result
}

// The endpoint answers 400 to any field it does not know, so only documented fields are sent.
async function postSound(
  auth: OmniRouteAuth,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const res = await fetch(`${auth.baseURL}/audio/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth.key}`,
    },
    body: JSON.stringify({ model: "codex/sound", ...body }),
    signal,
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => "")
    throw new Error(`omniroute sound request failed: ${res.status} ${detail.slice(0, 500)}`)
  }
  return res
}

export async function generateViaOmniRoute(
  auth: OmniRouteAuth,
  { prompt, seconds, seed, speech }: AudioRequest,
  signal?: AbortSignal,
): Promise<AudioClip> {
  const body = {
    input: prompt,
    seconds,
    response_format: "wav",
    ...(seed === undefined ? {} : { seed }),
    ...(speech ? { voice: speech.voice, transcript: speech.transcript } : {}),
  }
  const res = await postSound(auth, body, signal)
  return { wav: Buffer.from(await res.arrayBuffer()), notes: [] }
}

export async function listVoicesViaOmniRoute(auth: OmniRouteAuth, signal?: AbortSignal): Promise<Voice[]> {
  const res = await postSound(auth, { action: "list_voices" }, signal)
  const { voices } = (await res.json()) as { voices?: Voice[] }
  if (!Array.isArray(voices)) throw new Error("omniroute returned no voice list")
  return voices
}
