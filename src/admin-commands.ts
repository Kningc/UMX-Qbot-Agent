import {
  CommandArgumentError,
  type CommandArgsSchema,
  type CommandContext,
  defineArgs,
  defineCommand,
  defineSubcommand,
  type IncomingMessage
} from "@umx-bot/plugin-sdk";
import {
  GROUP_AGENT_MAX_CHARS,
  GROUP_MEMORY_MAX_CHARS,
  GROUP_MEMORY_MAX_ENTRIES
} from "./constants.js";
import {
  addGroupMemory,
  clearAgentMarkdown,
  clearGroupMemories,
  deleteGroupMemory,
  getAgentMarkdown,
  listGroupMemories,
  setAgentMarkdown
} from "./group-memory.js";
import type { RawArgumentRoute, Reply } from "./raw-arguments.js";
import type { AgentRuntime } from "./runtime.js";

/**
 * The whole remaining text, with its line breaks and spacing kept: group
 * rules are Markdown, which the word-splitting `rest` argument would flatten.
 */
function textArgument(
  label: string,
  maxChars: number,
  tooLong: string
): CommandArgsSchema<{ text: string }> {
  return {
    usage: `<${label}>`,
    parse({ rawArgs }) {
      const text = rawArgs.trim();
      if (!text) throw new CommandArgumentError(`缺少参数 ${label}`);
      if (text.length > maxChars) throw new CommandArgumentError(tooLong);
      return { text };
    }
  };
}

/** No arguments, so a stray word gets the usage instead of being ignored. */
const noArguments = defineArgs({});

/** A free-text subcommand, reachable from the router and the raw route. */
interface TextSubcommand {
  command: string;
  commandAliases: readonly string[];
  name: string;
  aliases: readonly string[];
  args: CommandArgsSchema<{ text: string }>;
  run(message: IncomingMessage, text: string, reply: Reply): Promise<void>;
}

/**
 * `/agentmd` and `/memory`: group admins manage what the model is told.
 * Returns the routes that let `set` and `add` take text with stray quotes.
 */
export function registerAdminCommands(
  runtime: AgentRuntime
): RawArgumentRoute[] {
  const { context } = runtime;

  const showRules = async ({ message, reply }: CommandContext) => {
    const current = await getAgentMarkdown(runtime.conversationStore(message));
    await reply(
      current ? `本群 AGENT.md：\n\n${current}` : "本群尚未设置 AGENT.md。"
    );
  };

  const listMemories = async ({ message, reply }: CommandContext) => {
    const memories = await listGroupMemories(
      runtime.conversationStore(message)
    );
    await reply(
      memories.length
        ? `本群记忆：\n${memories.map((entry, index) => `${index + 1}. ${entry.text}`).join("\n")}`
        : "本群还没有长期记忆。"
    );
  };

  const setRules: TextSubcommand = {
    command: "agentmd",
    commandAliases: ["群规则"],
    name: "set",
    aliases: ["设置"],
    args: textArgument(
      "Markdown",
      GROUP_AGENT_MAX_CHARS,
      `群规则不能超过 ${GROUP_AGENT_MAX_CHARS} 个字符。`
    ),
    async run(message, text, reply) {
      await setAgentMarkdown(runtime.conversationStore(message), text);
      await reply("已更新本群 AGENT.md。");
    }
  };

  const addMemory: TextSubcommand = {
    command: "memory",
    commandAliases: ["记忆"],
    name: "add",
    aliases: ["添加"],
    args: textArgument(
      "事实",
      GROUP_MEMORY_MAX_CHARS,
      `单条记忆不能超过 ${GROUP_MEMORY_MAX_CHARS} 个字符。`
    ),
    async run(message, text, reply) {
      const result = await addGroupMemory(
        runtime.conversationStore(message),
        text,
        message.author.id
      );
      if (result.status === "duplicate") {
        await reply("本群已有这条记忆。");
      } else if (result.status === "full") {
        await reply(
          `本群最多保存 ${GROUP_MEMORY_MAX_ENTRIES} 条记忆，请先删除旧条目。`
        );
      } else {
        await reply(`已记住（第 ${result.count} 条）。`);
      }
    }
  };

  const asSubcommand = (sub: TextSubcommand, description: string) =>
    defineSubcommand({
      name: sub.name,
      aliases: [...sub.aliases],
      description,
      args: sub.args,
      async execute({ message, parsed, reply }) {
        await sub.run(message, parsed.text, reply);
      }
    });

  // Same checks and messages as the router gives a bad argument.
  const asRawRoute = (sub: TextSubcommand): RawArgumentRoute => ({
    command: sub.command,
    aliases: sub.commandAliases,
    subcommand: { name: sub.name, aliases: sub.aliases },
    async run(message, rawArgs, reply) {
      let text: string;
      try {
        ({ text } = sub.args.parse({ args: [], rawArgs }));
      } catch (error) {
        if (!(error instanceof CommandArgumentError)) throw error;
        await reply(
          `${error.message}\n用法：${context.commands.format(
            `${sub.command} ${sub.name}`,
            sub.args.usage
          )}`
        );
        return;
      }
      await sub.run(message, text, reply);
    }
  });

  context.commands.register(
    defineCommand({
      name: setRules.command,
      aliases: [...setRules.commandAliases],
      description: "查看或修改本群 AI 的长期规则",
      usage: "[show | set <Markdown> | clear]",
      examples: [
        { args: "set 回答时先给结论", description: "设置本群规则" }
      ],
      permission: "admin",
      scopes: ["group"],
      panel: false,
      args: noArguments,
      execute: showRules,
      subcommands: [
        defineSubcommand({
          name: "show",
          aliases: ["查看"],
          description: "查看本群规则",
          args: noArguments,
          execute: showRules
        }),
        asSubcommand(setRules, "替换本群规则"),
        defineSubcommand({
          name: "clear",
          aliases: ["清除"],
          description: "清除本群规则",
          args: noArguments,
          async execute({ message, reply }) {
            await clearAgentMarkdown(runtime.conversationStore(message));
            await reply("已清除本群 AGENT.md。");
          }
        })
      ]
    })
  );

  context.commands.register(
    defineCommand({
      name: addMemory.command,
      aliases: [...addMemory.commandAliases],
      description: "管理本群 AI 的长期记忆",
      usage: "[list | add <事实> | delete <序号> | clear]",
      examples: [
        { args: "add 本群项目叫 QBot", description: "添加一条记忆" },
        { args: "delete 1", description: "删除第 1 条记忆" }
      ],
      permission: "admin",
      scopes: ["group"],
      panel: false,
      args: noArguments,
      execute: listMemories,
      subcommands: [
        defineSubcommand({
          name: "list",
          aliases: ["列出"],
          description: "列出本群记忆",
          args: noArguments,
          execute: listMemories
        }),
        asSubcommand(
          addMemory,
          `添加一条记忆（最多 ${GROUP_MEMORY_MAX_ENTRIES} 条）`
        ),
        defineSubcommand({
          name: "delete",
          aliases: ["删除"],
          description: "按序号删除一条记忆",
          args: defineArgs({ 序号: { type: "integer", min: 1 } }),
          async execute({ message, parsed, reply }) {
            const removed = await deleteGroupMemory(
              runtime.conversationStore(message),
              parsed.序号 - 1
            );
            await reply(removed ? "已删除该条记忆。" : "没有这个记忆序号。");
          }
        }),
        defineSubcommand({
          name: "clear",
          aliases: ["清空"],
          description: "清除本群全部记忆",
          args: noArguments,
          async execute({ message, reply }) {
            await clearGroupMemories(runtime.conversationStore(message));
            await reply("已清除本群全部记忆。");
          }
        })
      ]
    })
  );

  return [asRawRoute(setRules), asRawRoute(addMemory)];
}
