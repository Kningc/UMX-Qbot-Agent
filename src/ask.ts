import type { IncomingMessage } from "@umx-bot/plugin-sdk";
import { createChatHistorySnapshot } from "./chat-history.js";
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
import { addGroupMemory, loadGroupContext } from "./group-memory.js";
import {
  collectImageInputs,
  describeImageInputs,
  isImageAttachment
} from "./images.js";
import type { AgentTrigger } from "./metrics.js";
import type { RawArgumentRoute, Reply } from "./raw-arguments.js";
import { consumeDailyQuota } from "./request-gate.js";
import { AI_COMMAND_NAME, type AgentRuntime } from "./runtime.js";
import type { AiAgentGenerationDiagnostic } from "./types.js";

/** Answers one question through the tool-loop model, with every guard. */
export function createAsk(runtime: AgentRuntime) {
  const { context, metrics } = runtime;
  const { config } = context;

  return async function ask(
    message: IncomingMessage,
    promptInput: string,
    reply: Reply,
    trigger: Exclude<AgentTrigger, "spontaneous">
  ): Promise<void> {
    // Freeze the request-scoped view before validation, I/O, or model work.
    // The responder releases it when generate() settles.
    const chatHistorySnapshot = createChatHistorySnapshot(
      runtime.recent.list(message.conversationId)
    );
    const reject = async (text: string) => {
      metrics.request(trigger, "rejected");
      await reply(text);
    };
    if (message.scope !== "group") {
      return reject("AI 助手仅在已启用的群聊中可用，私聊不可用。");
    }
    if (!runtime.isAllowedGroup(message)) {
      return reject("当前群未启用 AI 助手。");
    }
    const imageInput = config.enableImageInput;
    const ownImages = message.attachments.filter(isImageAttachment).length;
    const otherFiles = message.attachments.length - ownImages;
    const quotedImages = (message.quote?.attachments ?? []).filter(
      isImageAttachment
    ).length;
    if (!imageInput && message.attachments.length > 0) {
      return reject("当前未开启图片识别，请只发送文字问题。");
    }
    const prompt = promptInput.trim();
    if (!prompt && !(imageInput && ownImages + quotedImages > 0)) {
      return reject(
        otherFiles > 0
          ? "目前只能识别图片（JPEG、PNG、GIF、WebP），暂不支持其他文件。"
          : context.commands.format(AI_COMMAND_NAME, "<问题>")
      );
    }
    if (prompt.length > config.maxInputChars) {
      return reject(`问题过长，请控制在 ${config.maxInputChars} 个字符以内。`);
    }

    const release = runtime.gate.tryAcquire(message.conversationId);
    if (!release) return reject("AI 助手正忙，请稍后再试。");
    try {
      const store = runtime.conversationStore(message);
      if (!(await consumeDailyQuota(store, config.dailyRequestLimitPerGroup))) {
        return reject("当前群今天的 AI 调用额度已用完。");
      }

      const collected = imageInput
        ? await collectImageInputs(
            message,
            {
              maxImages: config.maxImagesPerRequest,
              maxBytes: config.maxImageBytes,
              proxyUrl: config.proxyUrl
            },
            runtime.downloadImage,
            context.signal
          )
        : undefined;
      if (collected) {
        metrics.images(collected);
        for (const failure of collected.failed) {
          context.logger.warn(
            { source: failure.source, position: failure.index },
            "AI agent could not read an attached image"
          );
        }
        if (!prompt && collected.images.length === 0) {
          metrics.request(trigger, "failed");
          await reply("图片读取失败，请稍后重新发送。");
          return;
        }
      }
      const question = [
        collected ? describeImageInputs(collected) : "",
        includeQuotedMessageInPrompt(
          prompt || "（用户没有附加文字，请根据图片内容作答。）",
          message,
          { imagesProvided: imageInput }
        )
      ]
        .filter(Boolean)
        .join("\n\n");

      let output: string;
      let diagnostic: AiAgentGenerationDiagnostic | undefined;
      const startedAt = performance.now();
      try {
        const groupContext = await loadGroupContext(store);
        output = limitOutput(
          await runtime.responder().generate(
            buildGroupAwarePrompt(
              question,
              groupContext.agentMarkdown,
              groupContext.memories
            ),
            {
              signal: context.signal,
              timeoutMs: config.timeoutMs,
              onDiagnostic(value) {
                diagnostic = value;
              },
              async remember(text) {
                await addGroupMemory(store, text, "model");
              },
              chatHistorySnapshot,
              ...(collected?.images.length ? { images: collected.images } : {})
            }
          ),
          config.maxOutputChars
        );
      } catch (error) {
        const failure = classifyAiAgentFailure(error, {
          timeoutMs: config.timeoutMs,
          stage: "generation"
        });
        metrics.failure(trigger, "generation", failure.category);
        metrics.request(trigger, "failed");
        context.logger.warn(
          { error, category: failure.category },
          "AI agent generation failed"
        );
        await reply(failure.message);
        return;
      } finally {
        metrics.generation(trigger, (performance.now() - startedAt) / 1_000);
        metrics.diagnostic(diagnostic);
      }

      context.logger.info({ diagnostic }, "AI agent generation completed");
      if (!output) {
        context.logger.warn({ diagnostic }, "AI agent returned empty output");
      }

      try {
        await reply(
          output ? formatAgentReply(output) : "模型没有返回可显示的内容。"
        );
        metrics.request(trigger, output ? "answered" : "empty");
      } catch (error) {
        const failure = classifyAiAgentFailure(error, {
          timeoutMs: config.timeoutMs,
          stage: "delivery"
        });
        metrics.failure(trigger, "delivery", failure.category);
        metrics.request(trigger, "undelivered");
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
      release();
    }
  };
}

/**
 * The ways to ask: `/ai <问题>` and `@机器人 <问题>`. Returns the route that
 * lets `/ai` take text the host's argument parser cannot read.
 */
export function registerAskEntryPoints(
  runtime: AgentRuntime
): RawArgumentRoute[] {
  const { context } = runtime;
  const ask = createAsk(runtime);
  const aliases = ["问"];

  context.commands.register({
    name: AI_COMMAND_NAME,
    aliases,
    description: "向受限 AI 助手提问",
    usage: "<问题>",
    examples: [{ args: "用三句话解释什么是向量数据库" }],
    panel: true,
    cooldownMs: context.config.cooldownMs,
    async execute(command) {
      await ask(command.message, command.rawArgs, command.reply, "command");
    }
  });

  // Help answers a bare mention at priority 1000; this takes the rest.
  context.middleware.use(
    async (middleware, next) => {
      const message = middleware.message;
      if (message.scope !== "group" || !message.botMentioned) {
        await next();
        return;
      }
      const prompt = extractMentionPrompt(message.content);
      if (prompt.startsWith(runtime.commandPrefix)) {
        await next();
        return;
      }
      if (!prompt && message.attachments.length === 0) {
        await next();
        return;
      }
      if (!(await runtime.canUseAi(message))) {
        await next();
        return;
      }
      middleware.handled = true;
      await ask(message, prompt, middleware.reply, "mention");
    },
    { priority: 900 }
  );

  return [
    {
      command: AI_COMMAND_NAME,
      aliases,
      run: (message, rawArgs, reply) => ask(message, rawArgs, reply, "command")
    }
  ];
}
