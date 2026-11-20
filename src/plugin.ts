import {
  definePlugin,
  PLUGIN_API_VERSION,
  type IncomingMessage,
  type MessageContent
} from "@qq-bot/plugin-sdk";
import {
  createChatHistorySnapshot,
  toRecentChatMessage,
  type RecentChatMessage
} from "./chat-history.js";
import { configSchema } from "./config.js";
import {
  GROUP_AGENT_MAX_CHARS,
  GROUP_AGENT_STATE_KEY,
  GROUP_MEMORY_MAX_CHARS,
  GROUP_MEMORY_MAX_ENTRIES,
  GROUP_MEMORY_STATE_KEY,
  RECENT_MESSAGE_CACHE_SIZE,
  SPONTANEOUS_HISTORY_SIZE,
  SPONTANEOUS_MAX_OUTPUT_CHARS,
  SPONTANEOUS_TIMEOUT_MS
} from "./constants.js";
import { classifyAiAgentFailure } from "./errors.js";
import {
  extractMentionPrompt,
  formatAgentReply,
  limitOutput
} from "./format.js";
import {
  buildGroupAwarePrompt,
  includeQuotedMessageInPrompt
} from "./group-context.js";
import {
  createSpontaneousTextResponder,
  createToolLoopResponder
} from "./responder.js";
import type {
  AiAgentGenerationDiagnostic,
  AiAgentPluginDependencies,
  AiAgentResponder,
  GroupMemoryEntry
} from "./types.js";

/** Quota day in the group's timezone, so limits reset at Beijing midnight. */
export function beijingDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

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

export function createAiAgentPlugin(
  dependencies: AiAgentPluginDependencies = {}
) {
  return definePlugin({
    name: "ai-agent",
    version: "0.5.0",
    apiVersion: PLUGIN_API_VERSION,
    description: "只在白名单群聊中启用的受限 AI 助手",
    help: {
      title: "AI 助手",
      description: "向群聊中的受限 AI 助手提问",
      order: 20
    },
    configuration: {
      parse(value) {
        return configSchema.parse(value);
      }
    },
    setup(context) {
      const allowedGroupIds = new Set(context.config.allowedGroupIds);
      const activeGroupRequests = new Map<string, number>();
      let activeRequestCount = 0;
      const recentMessages = new Map<string, RecentChatMessage[]>();
      const random = dependencies.random ?? Math.random;
      let responder: AiAgentResponder | undefined;
      let spontaneousResponder: AiAgentResponder | undefined;
      const conversationStore = (message: IncomingMessage) =>
        context.state.forConversation({
          platform: message.platform,
          scope: message.scope,
          conversationId: message.conversationId
        });
      const loadGroupContext = async (message: IncomingMessage) => {
        const store = conversationStore(message);
        const [agentMarkdown, memories] = await Promise.all([
          store.get<string>(GROUP_AGENT_STATE_KEY),
          store.get<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY)
        ]);
        return { agentMarkdown, memories: memories ?? [] };
      };
      const getResponder = () => {
        responder ??=
          dependencies.createResponder?.(context.config) ??
          createToolLoopResponder(context.config);
        return responder;
      };
      const getSpontaneousResponder = () => {
        spontaneousResponder ??=
          dependencies.createSpontaneousResponder?.(context.config) ??
          createSpontaneousTextResponder(context.config);
        return spontaneousResponder;
      };
      const isAtConcurrencyLimit = (conversationId: string) =>
        activeRequestCount >= context.config.maxConcurrentRequests ||
        (activeGroupRequests.get(conversationId) ?? 0) >=
          context.config.maxConcurrentRequestsPerGroup;
      const acquireRequestSlot = (conversationId: string) => {
        activeRequestCount += 1;
        activeGroupRequests.set(
          conversationId,
          (activeGroupRequests.get(conversationId) ?? 0) + 1
        );
      };
      const releaseRequestSlot = (conversationId: string) => {
        activeRequestCount -= 1;
        const remaining = (activeGroupRequests.get(conversationId) ?? 1) - 1;
        if (remaining === 0) activeGroupRequests.delete(conversationId);
        else activeGroupRequests.set(conversationId, remaining);
      };
      const respond = async (
        message: IncomingMessage,
        promptInput: string,
        reply: (content: MessageContent) => Promise<unknown>
      ) => {
        // Freeze the request-scoped view before validation, I/O, or model work.
        // The responder releases this context when generate() settles; a future
        // multi-turn conversation can keep the same snapshot until its lifecycle ends.
        const chatHistorySnapshot = createChatHistorySnapshot(
          recentMessages.get(message.conversationId) ?? []
        );
        if (message.scope !== "group") {
          await reply("AI 助手仅在已启用的群聊中可用，私聊不可用。");
          return;
        }
        if (!allowedGroupIds.has(message.conversationId)) {
          await reply("当前群未启用 AI 助手。");
          return;
        }
        if (message.attachments.length > 0) {
          await reply("第一版暂不接收图片或文件，请只发送文字问题。");
          return;
        }

        const prompt = promptInput.trim();
        if (!prompt) {
          await reply(context.commands.format("ai", "<问题>"));
          return;
        }
        if (prompt.length > context.config.maxInputChars) {
          await reply(
            `问题过长，请控制在 ${context.config.maxInputChars} 个字符以内。`
          );
          return;
        }

        if (isAtConcurrencyLimit(message.conversationId)) {
          await reply("AI 助手正忙，请稍后再试。");
          return;
        }

        acquireRequestSlot(message.conversationId);
        try {
          if (context.config.dailyRequestLimitPerGroup > 0) {
            const today = beijingDate();
            let limitReached = false;
            await conversationStore(message).update<{ date: string; count: number }>(
              "daily-usage",
              (current) => {
                const count = current?.date === today ? current.count : 0;
                if (count >= context.config.dailyRequestLimitPerGroup) {
                  limitReached = true;
                  return current;
                }
                return { date: today, count: count + 1 };
              }
            );
            if (limitReached) {
              await reply("当前群今天的 AI 调用额度已用完。");
              return;
            }
          }

          let output: string;
          let diagnostic: AiAgentGenerationDiagnostic | undefined;
          try {
            const groupContext = await loadGroupContext(message);
            output = limitOutput(
              await getResponder().generate(
                buildGroupAwarePrompt(
                  includeQuotedMessageInPrompt(prompt, message),
                  groupContext.agentMarkdown,
                  groupContext.memories
                ),
                {
                  signal: context.signal,
                  timeoutMs: context.config.timeoutMs,
                  onDiagnostic(value) {
                    diagnostic = value;
                  },
                  async remember(text) {
                    await conversationStore(message).update<GroupMemoryEntry[]>(
                      GROUP_MEMORY_STATE_KEY,
                      (current) => {
                        const entries = current ?? [];
                        if (
                          entries.some((entry) => entry.text === text) ||
                          entries.length >= GROUP_MEMORY_MAX_ENTRIES
                        ) {
                          return entries;
                        }
                        return [
                          ...entries,
                          {
                            text,
                            createdBy: "model",
                            createdAt: new Date().toISOString()
                          }
                        ];
                      }
                    );
                  },
                  chatHistorySnapshot
                }
              ),
              context.config.maxOutputChars
            );
          } catch (error) {
            const failure = classifyAiAgentFailure(error, {
              timeoutMs: context.config.timeoutMs,
              stage: "generation"
            });
            context.logger.warn(
              { error, category: failure.category },
              "AI agent generation failed"
            );
            await reply(failure.message);
            return;
          }

          context.logger.info(
            { diagnostic },
            "AI agent generation completed"
          );

          if (!output) {
            context.logger.warn(
              { diagnostic },
              "AI agent returned empty output"
            );
          }

          try {
            await reply(
              output ? formatAgentReply(output) : "模型没有返回可显示的内容。"
            );
          } catch (error) {
            const failure = classifyAiAgentFailure(error, {
              timeoutMs: context.config.timeoutMs,
              stage: "delivery"
            });
            context.logger.warn(
              { error, category: failure.category },
              "AI agent reply delivery failed"
            );
            try {
              await reply(failure.message);
            } catch (fallbackError) {
              context.logger.warn(
                { error: fallbackError },
                "AI agent failure notice delivery failed"
              );
            }
          }
        } finally {
          releaseRequestSlot(message.conversationId);
        }
      };

      const aiCommand = context.commands.format("ai");
      const commandPrefix = aiCommand.slice(0, -"ai".length);
      context.middleware.use(
        async (middleware, next) => {
          const message = middleware.message;
          if (
            message.scope !== "group" ||
            !allowedGroupIds.has(message.conversationId)
          ) {
            await next();
            return;
          }

          const target = toRecentChatMessage(message);
          const conversationHistory =
            recentMessages.get(message.conversationId) ?? [];
          const history = conversationHistory.slice(
            -SPONTANEOUS_HISTORY_SIZE
          );
          if (target.content) {
            conversationHistory.push(target);
            if (conversationHistory.length > RECENT_MESSAGE_CACHE_SIZE) {
              conversationHistory.splice(
                0,
                conversationHistory.length - RECENT_MESSAGE_CACHE_SIZE
              );
            }
            recentMessages.set(message.conversationId, conversationHistory);
          }

          const eligible =
            !message.botMentioned &&
            message.attachments.length === 0 &&
            target.content.length > 0 &&
            !target.content.startsWith(commandPrefix);
          if (
            !eligible ||
            context.config.spontaneousReplyProbability === 0 ||
            random() >= context.config.spontaneousReplyProbability ||
            isAtConcurrencyLimit(message.conversationId)
          ) {
            await next();
            return;
          }

          middleware.handled = true;
          acquireRequestSlot(message.conversationId);
          try {
            let output: string;
            try {
              output = normalizeSpontaneousOutput(
                await getSpontaneousResponder().generate(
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
              context.logger.warn(
                { error, category: failure.category },
                "spontaneous AI generation failed"
              );
              return;
            }
            if (!output) return;
            try {
              await middleware.reply(output);
            } catch (error) {
              const failure = classifyAiAgentFailure(error, {
                timeoutMs: SPONTANEOUS_TIMEOUT_MS,
                stage: "delivery"
              });
              context.logger.warn(
                { error, category: failure.category },
                "spontaneous AI reply delivery failed"
              );
            }
          } finally {
            releaseRequestSlot(message.conversationId);
          }
        },
        { priority: 1_100 }
      );

      context.navigation.register({
        items: [
          {
            id: "ai-agent",
            label: "询问 AI",
            command: "ai",
            description: "仅在已配置的群聊中可用",
            featured: true,
            scopes: ["group"]
          }
        ]
      });

      context.commands.register({
        name: "agentmd",
        aliases: ["群规则"],
        description: "查看或修改本群 AI 的长期规则",
        usage: "[show | set <Markdown> | clear]",
        permission: "admin",
        cooldownMs: 0,
        async execute({ message, rawArgs, reply }) {
          if (message.scope !== "group") return reply("该命令仅支持群聊。");
          const store = conversationStore(message);
          const input = rawArgs.trim();
          if (!input || input === "show") {
            const current = await store.get<string>(GROUP_AGENT_STATE_KEY);
            return reply(current ? `本群 AGENT.md：\n\n${current}` : "本群尚未设置 AGENT.md。");
          }
          if (input === "clear") {
            await store.delete(GROUP_AGENT_STATE_KEY);
            return reply("已清除本群 AGENT.md。");
          }
          const value = input.replace(/^set\s+/iu, "").trim();
          if (value === input || !value) return reply("用法：agentmd set <Markdown>、agentmd show 或 agentmd clear");
          if (value.length > GROUP_AGENT_MAX_CHARS) return reply(`群规则不能超过 ${GROUP_AGENT_MAX_CHARS} 个字符。`);
          await store.set(GROUP_AGENT_STATE_KEY, value);
          return reply("已更新本群 AGENT.md。");
        }
      });

      context.commands.register({
        name: "memory",
        aliases: ["记忆"],
        description: "管理本群 AI 的长期记忆",
        usage: "[list | add <事实> | delete <序号> | clear]",
        permission: "admin",
        cooldownMs: 0,
        async execute({ message, rawArgs, reply }) {
          if (message.scope !== "group") return reply("该命令仅支持群聊。");
          const store = conversationStore(message);
          const input = rawArgs.trim();
          if (!input || input === "list") {
            const memories =
              (await store.get<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY)) ?? [];
            return reply(
              memories.length
                ? `本群记忆：\n${memories.map((entry, index) => `${index + 1}. ${entry.text}`).join("\n")}`
                : "本群还没有长期记忆。"
            );
          }
          if (input === "clear") {
            await store.delete(GROUP_MEMORY_STATE_KEY);
            return reply("已清除本群全部记忆。");
          }
          const addValue = input.replace(/^add\s+/iu, "").trim();
          if (addValue !== input) {
            if (!addValue) return reply("请提供要记住的事实。");
            if (addValue.length > GROUP_MEMORY_MAX_CHARS) {
              return reply(`单条记忆不能超过 ${GROUP_MEMORY_MAX_CHARS} 个字符。`);
            }
            // Read-modify-write inside update() so a concurrent model write or
            // another admin command cannot be lost.
            let outcome = "added" as "added" | "duplicate" | "full";
            const next = await store.update<GroupMemoryEntry[]>(
              GROUP_MEMORY_STATE_KEY,
              (current) => {
                const entries = current ?? [];
                if (entries.some((entry) => entry.text === addValue)) {
                  outcome = "duplicate";
                  return current;
                }
                if (entries.length >= GROUP_MEMORY_MAX_ENTRIES) {
                  outcome = "full";
                  return current;
                }
                return [
                  ...entries,
                  {
                    text: addValue,
                    createdBy: message.author.id,
                    createdAt: new Date().toISOString()
                  }
                ];
              }
            );
            if (outcome === "duplicate") return reply("本群已有这条记忆。");
            if (outcome === "full") {
              return reply(
                `本群最多保存 ${GROUP_MEMORY_MAX_ENTRIES} 条记忆，请先删除旧条目。`
              );
            }
            return reply(`已记住（第 ${next?.length ?? 1} 条）。`);
          }
          const deleteMatch = /^delete\s+(\d+)$/iu.exec(input);
          if (deleteMatch) {
            const index = Number(deleteMatch[1]) - 1;
            let removed = false;
            await store.update<GroupMemoryEntry[]>(
              GROUP_MEMORY_STATE_KEY,
              (current) => {
                const entries = current ?? [];
                if (index < 0 || index >= entries.length) return current;
                removed = true;
                const remaining = entries.filter((_, position) => position !== index);
                return remaining.length ? remaining : undefined;
              }
            );
            return reply(removed ? "已删除该条记忆。" : "没有这个记忆序号。");
          }
          return reply("用法：memory add <事实>、memory list、memory delete <序号> 或 memory clear");
        }
      });

      context.middleware.use(
        async (middleware, next) => {
          if (
            middleware.message.scope !== "group" ||
            !middleware.message.botMentioned
          ) {
            await next();
            return;
          }

          const prompt = extractMentionPrompt(middleware.message.content);
          if (prompt.startsWith(commandPrefix)) {
            await next();
            return;
          }
          if (!prompt && middleware.message.attachments.length === 0) {
            await next();
            return;
          }

          middleware.handled = true;
          await respond(middleware.message, prompt, middleware.reply);
        },
        { priority: 900 }
      );

      context.commands.register({
        name: "ai",
        aliases: ["问"],
        description: "向受限 AI 助手提问",
        usage: "<问题>",
        examples: [{ args: "用三句话解释什么是向量数据库" }],
        cooldownMs: context.config.cooldownMs,
        async execute(command) {
          await respond(command.message, command.rawArgs, command.reply);
        }
      });
    }
  });
}
