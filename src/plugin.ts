import { definePlugin, PLUGIN_API_VERSION } from "@umx-bot/plugin-sdk";
import { registerAdminCommands } from "./admin-commands.js";
import { registerAskEntryPoints } from "./ask.js";
import { configSchema } from "./config.js";
import { registerRawArgumentFallback } from "./raw-arguments.js";
import { AI_COMMAND_NAME, createAgentRuntime } from "./runtime.js";
import { registerSpontaneousReplies } from "./spontaneous.js";
import type { AiAgentPluginDependencies } from "./types.js";

export function createAiAgentPlugin(
  dependencies: AiAgentPluginDependencies = {}
) {
  return definePlugin({
    name: "ai-agent",
    version: "0.6.0",
    apiVersion: PLUGIN_API_VERSION,
    description: "只在白名单群聊中启用的受限 AI 助手",
    help: {
      title: "AI 助手",
      description: "向群聊中的受限 AI 助手提问",
      order: 20
    },
    // Only the message middleware is a restricted power; declaring it keeps
    // the plugin out of the legacy unrestricted mode.
    permissions: ["middleware"],
    configuration: {
      parse(value) {
        return configSchema.parse(value);
      }
    },
    setup(context) {
      const runtime = createAgentRuntime(context, dependencies);

      registerSpontaneousReplies(runtime);
      registerRawArgumentFallback(runtime, [
        ...registerAskEntryPoints(runtime),
        ...registerAdminCommands(runtime)
      ]);

      context.navigation.register({
        items: [
          {
            id: "ai-agent",
            label: "询问 AI",
            command: AI_COMMAND_NAME,
            description: "仅在已配置的群聊中可用",
            featured: true,
            scopes: ["group"]
          }
        ]
      });
    }
  });
}
