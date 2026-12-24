import type { z } from "zod"

// Credentials needed by the ChatGPT Sound endpoint.
export type OpenAIAuth = { type: "oauth"; access: string; accountId?: string }

export type LoadOpenAIAuth = () => Promise<OpenAIAuth | undefined>

export type OmniRouteAuth = { type: "api"; key: string; baseURL: string }
export type AudioProviderMode = "auto" | "codex" | "omniroute"
export type AudioProvider = { kind: "codex"; auth: OpenAIAuth } | { kind: "omniroute"; auth: OmniRouteAuth }

export type AudioRequest = {
  prompt: string
  seconds: number
  seed?: number
  speech?: { transcript: string; voice: string }
}

// `notes` holds remarks from Sound about the clip, such as a long quiet ending.
export type AudioClip = { wav: Buffer; notes: string[] }

export type Voice = { voice_id: string; description: string }

export type AudioTool = {
  name: string
  description: string
  schema: z.ZodObject
  execute(
    input: unknown,
    directory: string,
    signal?: AbortSignal,
  ): Promise<{ message: string; metadata: Record<string, unknown> }>
}
