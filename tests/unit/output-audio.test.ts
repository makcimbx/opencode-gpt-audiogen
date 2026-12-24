import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Buffer } from "node:buffer"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { prepareOutput, readWavInfo, writeWithoutOverwrite } from "../../src/output-audio"
import { silentWav } from "./fixtures"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "out-audio-"))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe("readWavInfo", () => {
  test("reads the duration, sample rate and channels", () => {
    expect(readWavInfo(silentWav(1.5))).toEqual({ seconds: 1.5, sampleRate: 48_000, channels: 2 })
  })

  test("skips chunks before the audio data, including odd-sized ones", () => {
    const wav = silentWav(0.5)
    const list = Buffer.from("LIST\x03\x00\x00\x00abc\x00", "latin1")
    const withList = Buffer.concat([wav.subarray(0, 36), list, wav.subarray(36)])

    expect(readWavInfo(withList).seconds).toBe(0.5)
  })

  test("rejects a response that is not a WAV file", () => {
    expect(() => readWavInfo(Buffer.from('{"error":"nope"}'))).toThrow("the response is not a WAV file")
  })

  test("rejects a file that is cut off", () => {
    expect(() => readWavInfo(silentWav(1).subarray(0, 1000))).toThrow("the WAV file is cut off")
  })

  test("rejects a file without audio data", () => {
    expect(() => readWavInfo(silentWav(1).subarray(0, 36))).toThrow("the WAV file has no audio data")
  })
})

describe("prepareOutput", () => {
  test("resolves a relative path against the directory and creates missing parents", async () => {
    const requested = await prepareOutput("a/b/clip.wav", dir)

    expect(requested).toBe(path.join(dir, "a", "b", "clip.wav"))
    expect((await stat(path.dirname(requested))).isDirectory()).toBe(true)
  })

  test("keeps an absolute path", async () => {
    const absolute = path.join(dir, "clip.wav")
    expect(await prepareOutput(absolute, "/some/other/directory")).toBe(absolute)
  })

  test("rejects when a file occupies the output directory path", async () => {
    await writeFile(path.join(dir, "occupied"), "x")
    await expect(prepareOutput("occupied/clip.wav", dir)).rejects.toMatchObject({ code: "EEXIST" })
  })
})

describe("writeWithoutOverwrite", () => {
  const data = Buffer.from("new")

  test("writes to the requested path when it is free", async () => {
    const requested = path.join(dir, "clip.wav")
    expect(await writeWithoutOverwrite(requested, data)).toBe(requested)
    expect(await readFile(requested)).toEqual(data)
  })

  test("takes the first free version and leaves existing files alone", async () => {
    const requested = path.join(dir, "my.clip.wav")
    await writeFile(requested, "first")
    await writeFile(path.join(dir, "my.clip-v2.wav"), "second")

    const saved = await writeWithoutOverwrite(requested, data)

    expect(saved).toBe(path.join(dir, "my.clip-v3.wav"))
    expect(await readFile(requested, "utf-8")).toBe("first")
  })

  test("gives parallel writers different files", async () => {
    const requested = path.join(dir, "clip.wav")
    const saved = await Promise.all([1, 2, 3].map(() => writeWithoutOverwrite(requested, data)))
    expect(new Set(saved).size).toBe(3)
  })

  test("throws once every version up to the limit is taken", async () => {
    const requested = path.join(dir, "clip.wav")
    await writeFile(requested, "first")
    await writeFile(path.join(dir, "clip-v2.wav"), "second")

    await expect(writeWithoutOverwrite(requested, data, 2)).rejects.toThrow(
      `could not find a non-conflicting filename under ${dir}/clip-vN.wav (tried up to v2)`,
    )
  })
})
