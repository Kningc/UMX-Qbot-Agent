import type { KeyValueStore } from "@umx-bot/plugin-sdk";

const DAILY_USAGE_STATE_KEY = "daily-usage";

/** Quota day in the group's timezone, so limits reset at Beijing midnight. */
export function beijingDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

export interface RequestGate {
  /** Whether a new request in this conversation would be turned away. */
  isBusy(conversationId: string): boolean;
  /**
   * Takes one bot-wide and one per-conversation slot. Returns the function
   * that gives them back (safe to call twice), or undefined when either
   * limit is reached.
   */
  tryAcquire(conversationId: string): (() => void) | undefined;
}

/** In-process concurrency limits shared by every way of reaching the model. */
export function createRequestGate(limits: {
  maxConcurrentRequests: number;
  maxConcurrentRequestsPerGroup: number;
}): RequestGate {
  const perConversation = new Map<string, number>();
  let active = 0;

  const isBusy = (conversationId: string) =>
    active >= limits.maxConcurrentRequests ||
    (perConversation.get(conversationId) ?? 0) >=
      limits.maxConcurrentRequestsPerGroup;

  return {
    isBusy,
    tryAcquire(conversationId) {
      if (isBusy(conversationId)) return undefined;
      active += 1;
      perConversation.set(
        conversationId,
        (perConversation.get(conversationId) ?? 0) + 1
      );
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
        const remaining = (perConversation.get(conversationId) ?? 1) - 1;
        if (remaining === 0) perConversation.delete(conversationId);
        else perConversation.set(conversationId, remaining);
      };
    }
  };
}

/**
 * Counts one request against the conversation's daily limit. Returns false,
 * without counting, once the limit is used up. A limit of 0 means unlimited.
 */
export async function consumeDailyQuota(
  store: KeyValueStore,
  limit: number,
  now = new Date()
): Promise<boolean> {
  if (limit <= 0) return true;
  const today = beijingDate(now);
  let allowed = true;
  await store.update<{ date: string; count: number }>(
    DAILY_USAGE_STATE_KEY,
    (current) => {
      const count = current?.date === today ? current.count : 0;
      if (count >= limit) {
        allowed = false;
        return current;
      }
      return { date: today, count: count + 1 };
    }
  );
  return allowed;
}
