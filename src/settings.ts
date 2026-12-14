import type { ScopedSettings, SettingsRegistry } from "@umx-bot/plugin-sdk";
import { z } from "zod";

/** Per-conversation settings, managed with the host's `/config` command. */
export interface AiAgentSettings {
  /** Chance that a plain group message gets a spontaneous reply. */
  spontaneousReplyProbability: number;
}

/**
 * Group admins may lower or switch off spontaneous replies for their group,
 * but never raise them above the operator's manifest value: each reply is a
 * paid model call that nobody asked for. Quotas, models and the allowlist
 * stay in the manifest for the same reason.
 */
export function defineAiAgentSettings(
  registry: SettingsRegistry,
  defaults: AiAgentSettings
): ScopedSettings<AiAgentSettings> {
  const maxProbability = defaults.spontaneousReplyProbability;
  return registry.define<AiAgentSettings>({
    version: 1,
    defaults: { ...defaults },
    schema: z
      .object({
        spontaneousReplyProbability: z
          .number()
          .min(0)
          .max(maxProbability, {
            message: `spontaneousReplyProbability 不能超过 ${maxProbability}`
          })
      })
      .strict()
  });
}
