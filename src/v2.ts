import type { Plugin } from "@opencode/plugin/promise/plugin"
import { z } from "zod"
import { createAudiogenTool } from "./audiogen"
import { loadOmniRouteSettings, loadOpenAIAuth } from "./v2-auth"
import { createVoicesTool } from "./voices"

export const setup: Plugin["setup"] = async (context) => {
  const sources = (directory: string) => ({
    openai: () => loadOpenAIAuth(context.integration.connection),
    omniroute: () => loadOmniRouteSettings(context, directory),
  })

  await context.tool.transform((editor) => {
    for (const tool of [createAudiogenTool(sources), createVoicesTool(sources)]) {
      editor.add({
        name: tool.name,
        description: tool.description,
        // Convert with the schema's own Zod instance so descriptions survive a different host Zod registry.
        input: z.toJSONSchema(tool.schema, { io: "input" }),
        // Keep the tool available when Code Mode's execute permission is denied.
        options: { codemode: false },
        async execute(args, execution) {
          const session = await context.session.get({ sessionID: execution.sessionID })
          const { message, metadata } = await tool.execute(args, session.location.directory, execution.signal)
          return { content: message, metadata }
        },
      })
    }
  })
}
