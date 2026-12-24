import type { Buffer } from "node:buffer"
import * as fs from "node:fs/promises"
import * as path from "node:path"

const MAX_OUTPUT_VERSION_SUFFIX = 999

export type WavInfo = { seconds: number; sampleRate: number; channels: number }

export function readWavInfo(wav: Buffer): WavInfo {
  if (wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") {
    throw new Error("the response is not a WAV file")
  }
  let format: { channels: number; sampleRate: number; byteRate: number } | undefined
  let offset = 12
  while (offset + 8 <= wav.length) {
    const id = wav.toString("latin1", offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === "fmt " && body + 12 <= wav.length) {
      format = {
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
        byteRate: wav.readUInt32LE(body + 8),
      }
    }
    if (id === "data" && format?.byteRate) {
      if (body + size > wav.length) throw new Error("the WAV file is cut off")
      return {
        seconds: size / format.byteRate,
        sampleRate: format.sampleRate,
        channels: format.channels,
      }
    }
    // Chunks are padded to an even length.
    offset = body + size + (size % 2)
  }
  throw new Error("the WAV file has no audio data")
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

async function ensureDir(dir: string): Promise<void> {
  try {
    await fs.mkdir(dir, { recursive: true })
  } catch (e) {
    // NOTE: Bun on Windows before 1.4.0 throws EEXIST for an existing ReadOnly directory such as Desktop.
    // https://github.com/oven-sh/bun/issues/34413
    if ((e as NodeJS.ErrnoException).code !== "EEXIST" || !(await isDirectory(dir))) throw e
  }
}

// Resolves the output path and creates its directory, so a bad path fails before a generation is spent on it.
export async function prepareOutput(out: string, directory: string): Promise<string> {
  const requestedPath = path.isAbsolute(out) ? out : path.resolve(directory, out)
  await ensureDir(path.dirname(requestedPath))
  return requestedPath
}

// Writes to the first free name among `clip.wav`, `clip-v2.wav`, and so on. The `wx` flag never replaces a file.
// maxVersion is injectable only so tests can reach the exhaustion branch cheaply; production callers use the default.
export async function writeWithoutOverwrite(
  requestedPath: string,
  data: Buffer,
  maxVersion = MAX_OUTPUT_VERSION_SUFFIX,
): Promise<string> {
  const { dir, name, ext } = path.parse(requestedPath)
  for (let n = 1; n <= maxVersion; n++) {
    const candidate = n === 1 ? requestedPath : path.join(dir, `${name}-v${n}${ext}`)
    try {
      await fs.writeFile(candidate, data, { flag: "wx" })
      return candidate
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
    }
  }
  throw new Error(
    `could not find a non-conflicting filename under ${dir}/${name}-vN${ext} (tried up to v${maxVersion})`,
  )
}
