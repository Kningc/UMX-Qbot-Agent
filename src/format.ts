import type { RichMessageContent } from "@umx-bot/plugin-sdk";

export function limitOutput(text: string, maxChars: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}\n\n（回答已截断）`;
}

export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/^```[^\n]*\n/gmu, "")
    .replace(/^```\s*$/gmu, "")
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/gu, "$1 ($2)")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gu, "$1 ($2)")
    .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    .replace(/^\s{0,3}>\s?/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/~~([^~]+)~~/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/^\s*[-*_]{3,}\s*$/gmu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function formatAgentReply(markdown: string): RichMessageContent {
  return {
    text: markdownToPlainText(markdown),
    markdown
  };
}

export function extractMentionPrompt(content: string): string {
  const normalized = content.replace(/\u200b/gu, "").trim();
  const withoutMarkup = normalized
    .replace(/^(?:<@!?[^>\s]+>\s*)+/u, "")
    .trim();
  if (withoutMarkup !== normalized) return withoutMarkup;
  return normalized.replace(/^@\S+(?:\s+|$)/u, "").trim();
}
