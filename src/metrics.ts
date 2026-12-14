import type { MetricsRegistry } from "@umx-bot/plugin-sdk";
import type { AiAgentFailureCategory } from "./errors.js";
import type { CollectedImages } from "./images.js";
import type { AiAgentGenerationDiagnostic } from "./types.js";

/** How a request reached the model. */
export type AgentTrigger = "command" | "mention" | "spontaneous";

/**
 * How a request ended. `rejected` is turned away before the model runs
 * (busy, quota, input checks); `undelivered` was generated but not sent.
 */
export type AgentOutcome =
  | "answered"
  | "empty"
  | "failed"
  | "rejected"
  | "undelivered";

export interface AgentMetrics {
  request(trigger: AgentTrigger, outcome: AgentOutcome): void;
  failure(
    trigger: AgentTrigger,
    stage: "generation" | "delivery",
    category: AiAgentFailureCategory
  ): void;
  generation(trigger: AgentTrigger, seconds: number): void;
  diagnostic(diagnostic: AiAgentGenerationDiagnostic | undefined): void;
  images(collected: CollectedImages): void;
}

/** Plugin metrics; every label value is from a small fixed set. */
export function createAgentMetrics(registry: MetricsRegistry): AgentMetrics {
  const requests = registry.counter("requests_total", "AI 请求结果", {
    labels: ["trigger", "outcome"]
  });
  const failures = registry.counter("failures_total", "AI 失败分类", {
    labels: ["trigger", "stage", "category"]
  });
  const duration = registry.histogram(
    "generation_seconds",
    "模型生成耗时（秒）",
    { labels: ["trigger"], buckets: [1, 2, 5, 10, 20, 40, 80, 160, 300] }
  );
  const toolCalls = registry.counter("tool_calls_total", "模型工具调用次数", {
    labels: ["tool"]
  });
  const memoryWrites = registry.counter(
    "memory_writes_total",
    "模型提出的群记忆写入",
    { labels: ["result"] }
  );

  const images = registry.counter("images_total", "随问题提交的图片", {
    labels: ["source", "result"]
  });

  return {
    images(collected) {
      for (const image of collected.images) {
        images.inc({ source: image.source, result: "attached" });
      }
      for (const failure of collected.failed) {
        images.inc({ source: failure.source, result: "failed" });
      }
      if (collected.skipped > 0) {
        images.inc({ source: "any", result: "over_limit" }, collected.skipped);
      }
    },
    request(trigger, outcome) {
      requests.inc({ trigger, outcome });
    },
    failure(trigger, stage, category) {
      failures.inc({ trigger, stage, category });
    },
    generation(trigger, seconds) {
      duration.observe(seconds, { trigger });
    },
    diagnostic(diagnostic) {
      if (!diagnostic) return;
      for (const step of diagnostic.steps) {
        for (const tool of step.toolNames) toolCalls.inc({ tool });
      }
      const { proposed, saved, blockedByExternalContent } =
        diagnostic.memoryWrites;
      if (saved > 0) memoryWrites.inc({ result: "saved" }, saved);
      if (proposed > saved) {
        memoryWrites.inc(
          { result: blockedByExternalContent ? "blocked" : "skipped" },
          proposed - saved
        );
      }
    }
  };
}
