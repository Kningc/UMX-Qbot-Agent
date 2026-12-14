import type {
  ConversationRef,
  IncomingMessage,
  KeyValueStore,
  PluginContext,
  ScopedSettings
} from "@umx-bot/plugin-sdk";
import type { AiAgentConfig } from "./config.js";
import { downloadImage, type ImageDownloader } from "./images.js";
import { type AgentMetrics, createAgentMetrics } from "./metrics.js";
import { createRequestGate, type RequestGate } from "./request-gate.js";
import {
  createSpontaneousTextResponder,
  createToolLoopResponder
} from "./responder.js";
import { type AiAgentSettings, defineAiAgentSettings } from "./settings.js";
import { RecentMessageCache } from "./spontaneous.js";
import type { AiAgentPluginDependencies, AiAgentResponder } from "./types.js";

/** The name the main AI command is registered under. */
export const AI_COMMAND_NAME = "ai";

/** Everything the plugin's entry points share during one plugin lifetime. */
export interface AgentRuntime {
  readonly context: PluginContext<AiAgentConfig>;
  readonly gate: RequestGate;
  readonly recent: RecentMessageCache;
  readonly metrics: AgentMetrics;
  readonly settings: ScopedSettings<AiAgentSettings>;
  /** The host's command prefix, such as "/". */
  readonly commandPrefix: string;
  random(): number;
  downloadImage: ImageDownloader;
  responder(): AiAgentResponder;
  spontaneousResponder(): AiAgentResponder;
  isAllowedGroup(message: IncomingMessage): boolean;
  conversationStore(target: ConversationRef): KeyValueStore;
  /**
   * Whether the author may use the AI in this chat right now. Middleware is
   * not covered by the host's access policy, so the mention and spontaneous
   * paths ask here: a `/acl` switch or blocklist that hides the ai command
   * also silences them.
   */
  canUseAi(message: IncomingMessage): Promise<boolean>;
}

export function createAgentRuntime(
  context: PluginContext<AiAgentConfig>,
  dependencies: AiAgentPluginDependencies
): AgentRuntime {
  const allowedGroupIds = new Set(context.config.allowedGroupIds);
  let responder: AiAgentResponder | undefined;
  let spontaneousResponder: AiAgentResponder | undefined;
  const aiInvocation = context.commands.format(AI_COMMAND_NAME);

  return {
    context,
    gate: createRequestGate(context.config),
    recent: new RecentMessageCache(),
    metrics: createAgentMetrics(context.metrics),
    settings: defineAiAgentSettings(context.settings, {
      spontaneousReplyProbability: context.config.spontaneousReplyProbability
    }),
    commandPrefix: aiInvocation.slice(0, -AI_COMMAND_NAME.length),
    random: dependencies.random ?? Math.random,
    downloadImage: dependencies.downloadImage ?? downloadImage,
    responder() {
      responder ??=
        dependencies.createResponder?.(context.config) ??
        createToolLoopResponder(context.config);
      return responder;
    },
    spontaneousResponder() {
      spontaneousResponder ??=
        dependencies.createSpontaneousResponder?.(context.config) ??
        createSpontaneousTextResponder(context.config);
      return spontaneousResponder;
    },
    isAllowedGroup(message) {
      return (
        message.scope === "group" && allowedGroupIds.has(message.conversationId)
      );
    },
    conversationStore(target) {
      return context.state.forConversation({
        platform: target.platform,
        scope: target.scope,
        conversationId: target.conversationId
      });
    },
    async canUseAi(message) {
      const available = await context.commands.available(message);
      return available.some((command) => command.name === AI_COMMAND_NAME);
    }
  };
}
