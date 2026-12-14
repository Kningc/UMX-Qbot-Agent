import type { IncomingMessage, MessageContent } from "@umx-bot/plugin-sdk";
import type { AgentRuntime } from "./runtime.js";

export type Reply = (content: MessageContent) => Promise<unknown>;

/**
 * Whether the host's command parser would refuse these arguments: it treats
 * quotes and backslashes as syntax and rejects an unclosed quote or a
 * trailing escape, which ordinary text ("what's up") often contains.
 */
export function failsCommandArgumentParsing(rawArgs: string): boolean {
  let quote: "'" | '"' | undefined;
  let escaping = false;
  for (const character of rawArgs) {
    if (escaping) {
      escaping = false;
    } else if (character === "\\") {
      escaping = true;
    } else if (quote) {
      if (character === quote) quote = undefined;
    } else if (character === "'" || character === '"') {
      quote = character;
    }
  }
  return escaping || quote !== undefined;
}

/** A command (or subcommand) whose arguments are free text, read verbatim. */
export interface RawArgumentRoute {
  /** The registered command name. */
  command: string;
  aliases: readonly string[];
  subcommand?: { name: string; aliases: readonly string[] };
  run(message: IncomingMessage, rawArgs: string, reply: Reply): Promise<void>;
}

function splitFirstWord(text: string): [string, string] {
  const separator = text.search(/\s/u);
  return separator < 0
    ? [text, ""]
    : [text.slice(0, separator), text.slice(separator).trim()];
}

/**
 * The host's router answers "引号没有闭合" before a plugin sees `/ai what's
 * up` or `/agentmd set don't …`. For exactly those messages, and only when
 * the access rules would let the author run that (sub)command here, this runs
 * the route itself. Everything else still goes through the router.
 */
export function registerRawArgumentFallback(
  runtime: AgentRuntime,
  routes: readonly RawArgumentRoute[]
): void {
  const { context } = runtime;
  const lower = (names: readonly string[]) =>
    new Set(names.map((name) => name.toLowerCase()));
  const compiled = routes.map((route) => ({
    route,
    invocations: lower(
      [route.command, ...route.aliases].map((name) =>
        context.commands.format(name)
      )
    ),
    subcommands: route.subcommand
      ? lower([route.subcommand.name, ...route.subcommand.aliases])
      : undefined
  }));

  context.middleware.use(
    async (middleware, next) => {
      const message = middleware.message;
      const [invocation, commandArgs] = splitFirstWord(message.content.trim());
      if (!failsCommandArgumentParsing(commandArgs)) {
        await next();
        return;
      }
      const [firstArg, afterFirstArg] = splitFirstWord(commandArgs);
      const match = compiled.find(
        ({ invocations, subcommands }) =>
          invocations.has(invocation.toLowerCase()) &&
          (!subcommands || subcommands.has(firstArg.toLowerCase()))
      );
      if (!match) {
        await next();
        return;
      }
      const { route } = match;
      const summary = (await context.commands.available(message)).find(
        (command) => command.name === route.command
      );
      const allowed = route.subcommand
        ? summary?.subcommands?.some(
            (sub) => sub.name === route.subcommand?.name
          )
        : summary !== undefined;
      if (!allowed) {
        await next();
        return;
      }
      middleware.handled = true;
      await route.run(
        message,
        route.subcommand ? afterFirstArg : commandArgs,
        middleware.reply
      );
    },
    { priority: 800 }
  );
}
