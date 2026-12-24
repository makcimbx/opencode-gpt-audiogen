import type { Plugin, ToolDefinition } from "@opencode-ai/plugin"
import { createAudiogenTool } from "./audiogen"
import type { AudioTool } from "./types"
import { createVoicesTool } from "./voices"

function toDefinition(tool: AudioTool): ToolDefinition {
  return {
    description: tool.description,
    args: tool.schema.shape,
    async execute(input, context) {
      const { message, metadata } = await tool.execute(input, context.directory, context.abort)
      return { output: message, metadata }
    },
  }
}

export const server: Plugin = async () => ({
  tool: Object.fromEntries([createAudiogenTool(), createVoicesTool()].map((tool) => [tool.name, toDefinition(tool)])),
})
