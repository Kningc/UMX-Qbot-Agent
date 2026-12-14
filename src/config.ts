import { z } from "zod";
import { DEFAULT_INSTRUCTIONS, DEFAULT_MODEL } from "./constants.js";

export const configSchema = z
  .object({
    allowedGroupIds: z.array(z.string().trim().min(1)).min(1),
    baseURL: z.url().refine((value) => value.startsWith("https://"), {
      message: "baseURL must use HTTPS"
    }),
    apiKey: z.string().trim().min(1),
    model: z.string().trim().min(1).default(DEFAULT_MODEL),
    /**
     * Deprecated and ignored: the Responses transport never sent it for
     * non-OpenAI models. Still accepted so existing manifests keep loading.
     */
    reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
    spontaneousReplyProbability: z.number().min(0).max(1).default(0.05),
    spontaneousModel: z
      .string()
      .trim()
      .min(1)
      .default(DEFAULT_MODEL),
    webSearchApiKey: z.string().trim().min(1).optional(),
    webSearchMaxResults: z.int().min(1).max(10).default(5),
    enableJavaScriptTool: z.boolean().default(true),
    /** Pass message and quoted pictures to the model (needs a vision model). */
    enableImageInput: z.boolean().default(true),
    maxImagesPerRequest: z.int().min(1).max(8).default(4),
    maxImageBytes: z
      .int()
      .min(64 * 1_024)
      .max(20 * 1_024 * 1_024)
      .default(5 * 1_024 * 1_024),
    /** Provider hint for how closely to look; "auto" sends none. */
    imageDetail: z.enum(["auto", "low", "high"]).default("auto"),
    javascriptTimeoutMs: z.int().min(50).max(1_000).default(300),
    javascriptMemoryMb: z.int().min(4).max(16).default(8),
    proxyUrl: z
      .string()
      .trim()
      .refine(
        (value) =>
          value.length === 0 ||
          value.startsWith("socks5://") ||
          value.startsWith("socks5h://"),
        { message: "proxyUrl must use socks5:// or socks5h://" }
      )
      .default(""),
    instructions: z.string().trim().min(1).default(DEFAULT_INSTRUCTIONS),
    maxInputChars: z.int().min(1).max(8_000).default(2_000),
    maxOutputChars: z.int().min(100).max(8_000).default(2_000),
    timeoutMs: z.int().min(1_000).max(300_000).default(90_000),
    maxOutputTokens: z.int().min(32).max(16_384).default(1_024),
    maxConcurrentRequests: z.int().min(1).max(4).default(3),
    maxConcurrentRequestsPerGroup: z.int().min(1).max(4).default(3),
    maxToolSteps: z.int().min(1).max(8).default(3),
    cooldownMs: z.int().min(0).max(60_000).default(10_000),
    dailyRequestLimitPerGroup: z.int().min(0).max(10_000).default(200)
  })
  .strict()
  .transform(({ reasoningEffort: _deprecated, ...config }) => ({
    ...config,
    allowedGroupIds: [...new Set(config.allowedGroupIds)]
  }));

export type AiAgentConfig = z.infer<typeof configSchema>;
