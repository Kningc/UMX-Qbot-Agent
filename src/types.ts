import type { DeepReadonly } from "@umx-bot/plugin-sdk";
import type { AiAgentConfig } from "./config.js";

export interface AiAgentResponder {
  generate(
    prompt: string,
    options: {
      signal: AbortSignal;
      timeoutMs: number;
      onDiagnostic?: (diagnostic: AiAgentGenerationDiagnostic) => void;
      remember?: (text: string) => Promise<void>;
      chatHistorySnapshot?: ChatHistorySnapshot;
    }
  ): Promise<string>;
}

export interface ChatHistoryMessage {
  author: string;
  content: string;
}

export interface ChatHistorySnapshot {
  createdAt: string;
  messages: readonly ChatHistoryMessage[];
}

export interface AiAgentGenerationDiagnostic {
  activeTools: string[];
  finishReason: unknown;
  rawFinishReason: unknown;
  stepCount: number;
  maxToolSteps: number;
  lastStepHasToolCalls: boolean;
  steps: Array<{
    stepNumber: number;
    finishReason: unknown;
    rawFinishReason: unknown;
    textLength: number;
    toolNames: string[];
  }>;
  memoryWrites: {
    proposed: number;
    saved: number;
    blockedByExternalContent: boolean;
  };
  usage: unknown;
  providerMetadata: unknown;
}

export interface GroupMemoryEntry {
  text: string;
  createdBy: string;
  createdAt: string;
}

export interface AiAgentPluginDependencies {
  createResponder?: (
    config: DeepReadonly<AiAgentConfig>
  ) => AiAgentResponder;
  createSpontaneousResponder?: (
    config: DeepReadonly<AiAgentConfig>
  ) => AiAgentResponder;
  random?: () => number;
}
