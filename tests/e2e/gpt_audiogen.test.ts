import { beforeAll, describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { readWavInfo } from "../../src/output-audio"

// These tests run the installed OpenCode with your own sign-ins, and each one generates a real clip.
// Set OPENCODE_MODEL to choose the chat model that calls the tools. The tests do not read your OpenCode config,
// so set GPT_AUDIOGEN_OMNIROUTE_BASE_URL unless your gateway runs at the default address.
const WORKDIR = await mkdtemp(path.join(os.tmpdir(), "qa-audiogen-work-"))
const XDG_CONFIG_HOME = await mkdtemp(path.join(os.tmpdir(), "qa-audiogen-cfg-"))
const REPO_DIR = path.resolve(import.meta.dir, "../..")
const RUN_TIMEOUT_MS = 300_000
const TEST_TIMEOUT_MS = RUN_TIMEOUT_MS + 10_000

function run(command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; shell?: boolean }) {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, {
      ...options,
      stdio: ["ignore", "inherit", "inherit"],
      timeout: RUN_TIMEOUT_MS,
    })
    proc.on("error", reject)
    proc.on("close", (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} failed (exit=${code} signal=${signal ?? "null"})`))
    })
  })
}

async function runOpencode(provider: "codex" | "omniroute", prompt: string): Promise<void> {
  const args = ["run", "--standalone", prompt]
  if (process.env.OPENCODE_MODEL) args.push("--model", process.env.OPENCODE_MODEL)
  await run(process.env.OPENCODE_BIN ?? "opencode", args, {
    cwd: WORKDIR,
    env: {
      ...process.env,
      PWD: WORKDIR,
      XDG_CONFIG_HOME,
      OPENCODE_CONFIG_DIR: path.join(XDG_CONFIG_HOME, "opencode"),
      OPENCODE_CONFIG: undefined,
      OPENCODE_CONFIG_CONTENT: undefined,
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      GPT_AUDIOGEN_AUTH_PROVIDER: provider,
    },
  })
}

async function expectClip(name: string, seconds: number): Promise<void> {
  const file = path.join(WORKDIR, name)
  const info = readWavInfo(await readFile(file))
  expect(info.seconds).toBeCloseTo(seconds, 1)
  console.log(`${file}: ${info.seconds} s, ${info.sampleRate} Hz, ${info.channels} channels`)
}

describe("gpt_audiogen e2e", () => {
  beforeAll(async () => {
    // Windows can only start npm's .cmd shim through a shell.
    await run("npm", ["run", "build"], { cwd: REPO_DIR, shell: process.platform === "win32" })
    const configDir = path.join(XDG_CONFIG_HOME, "opencode")
    await mkdir(configDir, { recursive: true })
    const config = {
      $schema: "https://opencode.ai/config.json",
      plugins: [pathToFileURL(path.join(REPO_DIR, "dist")).href],
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "gpt_audiogen", resource: "*", effect: "allow" },
        { action: "gpt_audio_voices", resource: "*", effect: "allow" },
      ],
    }
    await writeFile(path.join(configDir, "opencode.jsonc"), JSON.stringify(config, null, 2))
  }, TEST_TIMEOUT_MS)

  test(
    "sound effect with a ChatGPT sign-in",
    async () => {
      await runOpencode(
        "codex",
        "Use the gpt_audiogen tool to generate a 2 second clip at door.wav: a heavy wooden door creaks open and shuts, no voice, no music.",
      )
      await expectClip("door.wav", 2)
    },
    TEST_TIMEOUT_MS,
  )

  test(
    "speech in a catalog voice with a ChatGPT sign-in",
    async () => {
      await runOpencode(
        "codex",
        "Find one low, calm voice with gpt_audio_voices, then use gpt_audiogen to generate a 6 second clip at welcome.wav " +
          "in which it says: 'Welcome aboard. The next stop is the old harbor.' Quiet room, no music.",
      )
      await expectClip("welcome.wav", 6)
    },
    TEST_TIMEOUT_MS,
  )

  test(
    "sound effect through OmniRoute",
    async () => {
      await runOpencode(
        "omniroute",
        "Use the gpt_audiogen tool to generate a 1.5 second clip at coin.wav: a bright retro game coin pickup, no voice.",
      )
      await expectClip("coin.wav", 1.5)
    },
    TEST_TIMEOUT_MS,
  )

  test(
    "speech in a catalog voice through OmniRoute",
    async () => {
      await runOpencode(
        "omniroute",
        "Find one warm, friendly voice with gpt_audio_voices, then use gpt_audiogen to generate a 6 second clip at privet.wav " +
          "in which it says in Russian: 'Привет! Сегодня отличная погода. Давай пойдём гулять.' Quiet room, no music.",
      )
      await expectClip("privet.wav", 6)
    },
    TEST_TIMEOUT_MS,
  )
})
