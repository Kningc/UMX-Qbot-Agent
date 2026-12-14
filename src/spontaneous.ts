import {
  type RecentChatMessage,
  toRecentChatMessage
} from "./chat-history.js";
import {
  RECENT_MESSAGE_CACHE_SIZE,
  SPONTANEOUS_HISTORY_SIZE,
  SPONTANEOUS_MAX_OUTPUT_CHARS,
  SPONTANEOUS_TIMEOUT_MS
} from "./constants.js";
import { classifyAiAgentFailure } from "./errors.js";
import { limitOutput } from "./format.js";
import type { AgentRuntime } from "./runtime.js";

export function spontaneousPrompt(
  history: readonly RecentChatMessage[],
  target: RecentChatMessage
): string {
  const context = history.length
    ? history
        .map(
          (message, index) =>
            `${index + 1}. ${message.author}：${message.content}`
        )
        .join("\n")
    : "（没有更早的消息）";
  return [
    `以下是目标消息之前最多 ${SPONTANEOUS_HISTORY_SIZE} 条群聊记录：`,
    context,
    "",
    "目标消息：",
    `${target.author}：${target.content}`
  ].join("\n");
}

export function normalizeSpontaneousOutput(text: string): string {
  return limitOutput(
    text.replace(/\s+/gu, " "),
    SPONTANEOUS_MAX_OUTPUT_CHARS
  );
}

/**
 * The last text messages of each allowlisted group, kept in memory only. It
 * feeds spontaneous replies and the frozen snapshot behind read_chat_history.
 */
export class RecentMessageCache {
  private readonly byConversation = new Map<string, RecentChatMessage[]>();

  public constructor(private readonly capacity = RECENT_MESSAGE_CACHE_SIZE) {}

  public list(conversationId: string): readonly RecentChatMessage[] {
    return this.byConversation.get(conversationId) ?? [];
  }

  public push(conversationId: string, message: RecentChatMessage): void {
    const messages = this.byConversation.get(conversationId) ?? [];
    messages.push(message);
    if (messages.length > this.capacity) {
      messages.splice(0, messages.length - this.capacity);
    }
    this.byConversation.set(conversationId, messages);
  }
}

/**
 * Records every allowlisted group message and, now and then, answers a plain
 * one with a short quip from the fast model. Runs before help and the
 * mention handler so the cache also sees messages they consume.
 */
export function registerSpontaneousReplies(runtime: AgentRuntime): void {
  const { context, metrics } = runtime;
  const commandPrefix = runtime.commandPrefix;

  const probabilityFor = async (
    message: Parameters<AgentRuntime["isAllowedGroup"]>[0]
  ) => {
    const cap = context.config.spontaneousReplyProbability;
    try {
      const value = (await runtime.settings.get(message))
        .spontaneousReplyProbability;
      return Math.min(value, cap);
    } catch (error) {
      // A stored override can exceed a cap the operator lowered later.
      context.logger.warn(
        { error },
        "invalid AI agent settings; using the manifest value"
      );
      return cap;
    }
  };

  context.middleware.use(
    async (middleware, next) => {
      const message = middleware.message;
      if (!runtime.isAllowedGroup(message)) {
        await next();
        return;
      }

      const target = toRecentChatMessage(message);
      const history = runtime.recent
        .list(message.conversationId)
        .slice(-SPONTANEOUS_HISTORY_SIZE);
      if (target.content) runtime.recent.push(message.conversationId, target);

      const eligible =
        !message.botMentioned &&
        message.attachments.length === 0 &&
        target.content.length > 0 &&
        !target.content.startsWith(commandPrefix);
      if (
        !eligible ||
        context.config.spontaneousReplyProbability === 0 ||
        runtime.gate.isBusy(message.conversationId)
      ) {
        await next();
        return;
      }
      const probability = await probabilityFor(message);
      if (probability === 0 || runtime.random() >= probability) {
        await next();
        return;
      }
      // Checked last: it reads the access policy, so only for the rare hit.
      if (!(await runtime.canUseAi(message))) {
        await next();
        return;
      }
      const release = runtime.gate.tryAcquire(message.conversationId);
      if (!release) {
        await next();
        return;
      }

      middleware.handled = true;
      try {
        let output: string;
        const startedAt = performance.now();
        try {
          output = normalizeSpontaneousOutput(
            await runtime.spontaneousResponder().generate(
              spontaneousPrompt(history, target),
              {
                signal: context.signal,
                timeoutMs: SPONTANEOUS_TIMEOUT_MS
              }
            )
          );
        } catch (error) {
          const failure = classifyAiAgentFailure(error, {
            timeoutMs: SPONTANEOUS_TIMEOUT_MS,
            stage: "generation"
          });
          metrics.failure("spontaneous", "generation", failure.category);
          metrics.request("spontaneous", "failed");
          context.logger.warn(
            { error, category: failure.category },
            "spontaneous AI generation failed"
          );
          return;
        } finally {
          metrics.generation(
            "spontaneous",
            (performance.now() - startedAt) / 1_000
          );
        }
        if (!output) {
          metrics.request("spontaneous", "empty");
          return;
        }
        try {
          await middleware.reply(output);
          metrics.request("spontaneous", "answered");
        } catch (error) {
          const failure = classifyAiAgentFailure(error, {
            timeoutMs: SPONTANEOUS_TIMEOUT_MS,
            stage: "delivery"
          });
          metrics.failure("spontaneous", "delivery", failure.category);
          metrics.request("spontaneous", "undelivered");
          context.logger.warn(
            { error, category: failure.category },
            "spontaneous AI reply delivery failed"
          );
        }
      } finally {
        release();
      }
    },
    { priority: 1_100 }
  );
}
