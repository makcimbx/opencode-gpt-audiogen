import { z } from "zod"
import { type AuthSources, resolveAudioProvider } from "./auth"
import { generateViaOmniRoute, queueOmniRoute } from "./omniroute"
import { prepareOutput, readWavInfo, writeWithoutOverwrite } from "./output-audio"
import { generateViaSound } from "./sound"
import type { AudioClip, AudioProvider, AudioRequest, AudioTool } from "./types"

const TIMEOUT_MS = 180_000

// Limits come from the input schema of Sound's own tools.
const schema = z
  .object({
    prompt: z
      .string()
      .min(1)
      .max(4000)
      .describe(
        "What to hear: foreground and background sounds, mood, distance, reverb, and how sounds start and fade. Name what must be absent, for example 'no music, no voice'. For speech, describe the language, the delivery, the room and any background sounds, not the voice itself.",
      ),
    out: z
      .string()
      .regex(/\.wav$/i, { error: "out must be a path ending in .wav" })
      .describe(
        "Output file path ending in `.wav`, relative to the project directory unless absolute. An existing file is kept, and the new clip gets a suffix such as `-v2`.",
      ),
    seconds: z
      .number()
      .min(0.1)
      .max(180)
      .describe(
        "Clip length in seconds, from 0.1 to 180, rounded to 0.1. For speech, allow about 1 second per 2.5 words.",
      ),
    transcript: z
      .string()
      .min(1)
      .max(8000)
      .nullish()
      .describe(
        "Words to speak. Requires `voice`. Put stage directions in brackets, for example '[quietly] Hello.' Omit for clips without speech.",
      ),
    voice: z
      .string()
      .regex(/^voice_[A-Za-z0-9_-]+$/, { error: "voice must be an ID returned by gpt_audio_voices" })
      .nullish()
      .describe("Voice ID from gpt_audio_voices. Requires `transcript`."),
    seed: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .nullish()
      .describe("Optional seed. Reuse one to get similar takes."),
  })
  .refine((args) => (args.transcript == null) === (args.voice == null), {
    error: "transcript and voice go together: Sound speaks only in a chosen voice. Pick one with gpt_audio_voices.",
  })

function toRequest(args: z.infer<typeof schema>): AudioRequest {
  return {
    prompt: args.prompt,
    seconds: Math.round(args.seconds * 10) / 10,
    ...(args.seed == null ? {} : { seed: args.seed }),
    ...(args.transcript != null && args.voice != null
      ? { speech: { transcript: args.transcript.replace(/\r\n?/g, "\n"), voice: args.voice } }
      : {}),
  }
}

async function generate(provider: AudioProvider, request: AudioRequest, signal?: AbortSignal): Promise<AudioClip> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    return provider.kind === "codex"
      ? await generateViaSound(provider.auth, request, combined)
      : await generateViaOmniRoute(provider.auth, request, combined)
  } catch (error) {
    if (!timeout.aborted || signal?.aborted) throw error
    throw new Error(`No clip arrived within ${TIMEOUT_MS / 1000} seconds. It may still have been generated.`)
  }
}

export function createAudiogenTool(sources: (directory: string) => AuthSources = () => ({})): AudioTool {
  return {
    name: "gpt_audiogen",
    description: [
      "Generate an audio clip with ChatGPT Sound: a sound effect, ambience, instrumental music or speech.",
      "Use it when the user asks for a sound or the task needs one, such as effects for a game, background audio for a video, or a voice line.",
      "It does not make songs with lyrics or singing, imitate named artists, clone real voices, or edit existing recordings.",
      "For speech, first pick a voice with gpt_audio_voices, then pass the words in `transcript` and the ID in `voice`.",
      "Each call makes one clip. For several sounds, call it once per sound.",
      "If an argument is rejected, fix it and call again. If the generation itself fails, report the error and let the user decide whether to try again.",
      "Always saves a WAV; convert the saved file, for example with ffmpeg, if the user needs MP3 or OGG.",
      "Returns the absolute path, the duration and any remarks from Sound. You cannot hear the clip, so leave judging the sound to the user.",
    ].join(" "),
    schema,
    async execute(input, directory, signal) {
      const parsed = schema.safeParse(input)
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error))
      const request = toRequest(parsed.data)

      const provider = await resolveAudioProvider(sources(directory))
      const requestedPath = await prepareOutput(parsed.data.out, directory)
      const start = () => generate(provider, request, signal)
      const { wav, notes } = await (provider.kind === "omniroute" ? queueOmniRoute(start) : start())
      const { seconds, sampleRate, channels } = readWavInfo(wav)
      const savedPath = await writeWithoutOverwrite(requestedPath, wav)

      const versioned = savedPath !== requestedPath
      const versionNote = versioned
        ? ` (the requested path ${requestedPath} already existed; the new clip was versioned to avoid overwriting it)`
        : ""
      const layout = channels === 1 ? "mono" : channels === 2 ? "stereo" : `${channels} channels`
      return {
        message: [
          `Generated audio saved to ${savedPath}${versionNote}.`,
          `The clip is ${Number(seconds.toFixed(2))} seconds long (WAV, ${sampleRate} Hz, ${layout}, ${wav.length} bytes).`,
          ...(notes.length ? [`Sound says: ${notes.join(" ")}`] : []),
        ].join(" "),
        metadata: { out: savedPath, versioned, provider: provider.kind, seconds },
      }
    },
  }
}
