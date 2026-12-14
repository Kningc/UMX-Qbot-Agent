export { failsCommandArgumentParsing } from "./raw-arguments.js";
export { evaluateExpression } from "./calculator.js";
export {
  createChatHistorySnapshot,
  readChatHistorySnapshot
} from "./chat-history.js";
export type { AiAgentConfig } from "./config.js";
export {
  classifyAiAgentFailure,
  type AiAgentFailure,
  type AiAgentFailureCategory
} from "./errors.js";
export {
  extractMentionPrompt,
  formatAgentReply,
  markdownToPlainText
} from "./format.js";
export {
  buildGroupAwarePrompt,
  collectRememberedFacts,
  includeQuotedMessageInPrompt
} from "./group-context.js";
export {
  createPublicWebLookup,
  createWebpageAgent,
  isPublicIpAddress,
  normalizePublicWebUrl,
  toWebResponse
} from "./network.js";
export { createAiAgentPlugin } from "./plugin.js";
export {
  createToolLoopResponder,
  prepareFinalAnswerStep
} from "./responder.js";
export { executeRestrictedJavaScript } from "./sandbox.js";
export type {
  AiAgentGenerationDiagnostic,
  AiAgentPluginDependencies,
  AiAgentResponder,
  ChatHistoryMessage,
  ChatHistorySnapshot,
  GroupMemoryEntry
} from "./types.js";
export { extractWebpageText } from "./webpage.js";

import { createAiAgentPlugin } from "./plugin.js";

export default createAiAgentPlugin();
