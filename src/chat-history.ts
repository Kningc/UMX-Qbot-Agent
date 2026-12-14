import type { IncomingMessage } from "@umx-bot/plugin-sdk";
import {
  CHAT_HISTORY_TOOL_PAGE_SIZE,
  SPONTANEOUS_MAX_MESSAGE_CHARS
} from "./constants.js";
import { isImageAttachment } from "./images.js";
import type { ChatHistoryMessage, ChatHistorySnapshot } from "./types.js";

export function readChatHistorySnapshot(
  snapshot: ChatHistorySnapshot,
  offsetFromNewest = 0,
  limit = CHAT_HISTORY_TOOL_PAGE_SIZE
) {
  const total = snapshot.messages.length;
  const end = Math.max(0, total - offsetFromNewest);
  const start = Math.max(0, end - limit);
  return {
    snapshotCreatedAt: snapshot.createdAt,
    total,
    offsetFromNewest,
    hasOlder: start > 0,
    nextOffsetFromNewest: start > 0 ? offsetFromNewest + (end - start) : null,
    messages: snapshot.messages.slice(start, end).map((message, index) => ({
      position: start + index + 1,
      ...message
    }))
  };
}

export type RecentChatMessage = ChatHistoryMessage;

export function createChatHistorySnapshot(
  messages: readonly RecentChatMessage[],
  createdAt = new Date().toISOString()
): ChatHistorySnapshot {
  return Object.freeze({
    createdAt,
    messages: Object.freeze(
      messages.map((message) =>
        Object.freeze({ author: message.author, content: message.content })
      )
    )
  });
}

export function toRecentChatMessage(message: IncomingMessage): RecentChatMessage {
  const text = message.content.replace(/\s+/gu, " ").trim();
  // The cache keeps text only; a marker tells the model a picture was there.
  const pictures = message.attachments.filter(isImageAttachment).length;
  const marker = pictures > 0 ? `[图片×${pictures}]` : "";
  return {
    author: (message.author.name ?? "群友")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 40),
    content: [text, marker]
      .filter(Boolean)
      .join(" ")
      .slice(0, SPONTANEOUS_MAX_MESSAGE_CHARS)
  };
}
