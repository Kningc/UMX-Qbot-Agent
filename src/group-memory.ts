import type { KeyValueStore } from "@umx-bot/plugin-sdk";
import {
  GROUP_AGENT_STATE_KEY,
  GROUP_MEMORY_MAX_ENTRIES,
  GROUP_MEMORY_STATE_KEY
} from "./constants.js";
import type { GroupMemoryEntry } from "./types.js";

/** Persistent per-group rules and memories, kept in conversation state. */
export interface GroupContext {
  agentMarkdown: string | undefined;
  memories: GroupMemoryEntry[];
}

export async function loadGroupContext(
  store: KeyValueStore
): Promise<GroupContext> {
  const [agentMarkdown, memories] = await Promise.all([
    store.get<string>(GROUP_AGENT_STATE_KEY),
    store.get<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY)
  ]);
  return { agentMarkdown, memories: memories ?? [] };
}

export function getAgentMarkdown(
  store: KeyValueStore
): Promise<string | undefined> {
  return store.get<string>(GROUP_AGENT_STATE_KEY);
}

export async function setAgentMarkdown(
  store: KeyValueStore,
  markdown: string
): Promise<void> {
  await store.set(GROUP_AGENT_STATE_KEY, markdown);
}

export async function clearAgentMarkdown(store: KeyValueStore): Promise<void> {
  await store.delete(GROUP_AGENT_STATE_KEY);
}

export async function listGroupMemories(
  store: KeyValueStore
): Promise<GroupMemoryEntry[]> {
  return (await store.get<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY)) ?? [];
}

export type AddGroupMemoryResult =
  | { status: "added"; count: number }
  | { status: "duplicate" }
  | { status: "full" };

/**
 * Appends a memory unless it is already stored or the group is full. The
 * read-modify-write happens inside update() so a model write and an admin
 * command running at the same time cannot lose each other's entry.
 */
export async function addGroupMemory(
  store: KeyValueStore,
  text: string,
  createdBy: string,
  now = new Date()
): Promise<AddGroupMemoryResult> {
  let result: AddGroupMemoryResult = { status: "added", count: 0 };
  await store.update<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY, (current) => {
    const entries = current ?? [];
    if (entries.some((entry) => entry.text === text)) {
      result = { status: "duplicate" };
      return current;
    }
    if (entries.length >= GROUP_MEMORY_MAX_ENTRIES) {
      result = { status: "full" };
      return current;
    }
    const next = [
      ...entries,
      { text, createdBy, createdAt: now.toISOString() }
    ];
    result = { status: "added", count: next.length };
    return next;
  });
  return result;
}

/** Removes the entry at a zero-based position; false when there is none. */
export async function deleteGroupMemory(
  store: KeyValueStore,
  index: number
): Promise<boolean> {
  let removed = false;
  await store.update<GroupMemoryEntry[]>(GROUP_MEMORY_STATE_KEY, (current) => {
    const entries = current ?? [];
    if (index < 0 || index >= entries.length) return current;
    removed = true;
    const remaining = entries.filter((_, position) => position !== index);
    return remaining.length ? remaining : undefined;
  });
  return removed;
}

export async function clearGroupMemories(store: KeyValueStore): Promise<void> {
  await store.delete(GROUP_MEMORY_STATE_KEY);
}
