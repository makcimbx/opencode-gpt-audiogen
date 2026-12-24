import { Buffer } from "node:buffer"
import { setTimeout as sleep } from "node:timers/promises"
import type { AudioClip, AudioRequest, OpenAIAuth, Voice } from "./types"

// Codex serves its hosted apps, Sound among them, from this MCP endpoint.
// https://github.com/openai/codex/blob/c38deaad/codex-rs/codex-mcp/src/mcp/mod.rs
const SOUND_MCP_URL = "https://chatgpt.com/backend-api/ps/mcp"
const POLL_INTERVAL_MS = 3000
const TASK_ID = /\b(?:ag|audiogen)_[a-f0-9]{32}\b/

type ContentItem = { type?: string; text?: string; mimeType?: string; _meta?: Record<string, unknown> }
type ToolResult = { content?: ContentItem[]; structuredContent?: unknown; isError?: boolean }
type RpcMessage = { id?: unknown; result?: ToolResult; error?: { message?: string } }

// The endpoint answers with plain JSON or with an event stream, depending on the call.
function parseMessages(body: string, contentType: string): RpcMessage[] {
  if (!contentType.includes("text/event-stream")) return [JSON.parse(body) as RpcMessage]
  return body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length))
        .join("\n"),
    )
    .filter((data) => data.trim())
    .map((data) => JSON.parse(data) as RpcMessage)
}

function textItems(result: ToolResult): string[] {
  return (result.content ?? []).flatMap((item) => (item.type === "text" && item.text ? [item.text] : []))
}

async function callSoundTool(
  auth: OpenAIAuth,
  action: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const res = await fetch(SOUND_MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${auth.access}`,
      ...(auth.accountId ? { "ChatGPT-Account-Id": auth.accountId } : {}),
      "X-OpenAI-Product-Sku": "codex",
      originator: "opencode",
    },
    // The endpoint keeps no session, so a tool call needs no MCP handshake before it.
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: `sound.${action}`, arguments: args },
    }),
    signal,
  })
  const body = await res.text()
  if (!res.ok) throw new Error(`sound request failed: ${res.status} ${body.slice(0, 500)}`)

  const message = parseMessages(body, res.headers.get("content-type") ?? "").find((entry) => entry.id === 1)
  if (message?.error) throw new Error(`sound request failed: ${message.error.message ?? "unknown error"}`)
  if (!message?.result) throw new Error("sound request failed: the response has no result")
  if (message.result.isError) {
    throw new Error(`Sound rejected the request: ${textItems(message.result).join(" ") || "unknown error"}`)
  }
  return message.result
}

function wavDownloadUrl(result: ToolResult): string | undefined {
  const link = result.content?.find((item) => item.type === "resource_link" && item.mimeType === "audio/wav")
  const url = link?._meta?.["openai/downloadUrl"]
  return typeof url === "string" ? url : undefined
}

// The link is signed, so no credentials are sent with it, and errors leave it out.
async function downloadWav(url: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`Sound generated the clip, but downloading it failed: ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

// pollIntervalMs is injectable only so tests do not wait; production callers use the default.
export async function generateViaSound(
  auth: OpenAIAuth,
  { prompt, seconds, seed, speech }: AudioRequest,
  signal?: AbortSignal,
  pollIntervalMs = POLL_INTERVAL_MS,
): Promise<AudioClip> {
  const args = {
    caption: { description: prompt },
    seconds,
    ...(seed === undefined ? {} : { seed }),
  }
  // generate_audio rejects spoken words with `voice_required`; only extend_audio takes a voice.
  let result = speech
    ? await callSoundTool(
        auth,
        "extend_audio",
        { ...args, voice_id: speech.voice, transcript: [{ text: speech.transcript, start: 0, end: seconds }] },
        signal,
      )
    : await callSoundTool(auth, "generate_audio", args, signal)

  let url = wavDownloadUrl(result)
  while (!url) {
    const taskId = JSON.stringify(result).match(TASK_ID)?.[0]
    if (!taskId) throw new Error("Sound returned neither a clip nor a task to wait for")
    await sleep(pollIntervalMs, undefined, { signal })
    result = await callSoundTool(auth, "get_audio_result", { task_id: taskId }, signal)
    url = wavDownloadUrl(result)
  }

  return {
    wav: await downloadWav(url, signal),
    notes: textItems(result).filter((text) => !TASK_ID.test(text)),
  }
}

export async function listVoicesViaSound(auth: OpenAIAuth, signal?: AbortSignal): Promise<Voice[]> {
  const result = await callSoundTool(auth, "list_voices", { source: "voicecaster" }, signal)
  const voices = (result.structuredContent as { voices?: Voice[] } | null | undefined)?.voices
  if (!Array.isArray(voices)) throw new Error("Sound returned no voice list")
  return voices
}
