import * as RELEASE_SYNC_MODULE from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline
} from "quickjs-emscripten-core";
import {
  JAVASCRIPT_MAX_CODE_CHARS,
  JAVASCRIPT_MAX_INPUT_BYTES,
  JAVASCRIPT_MAX_LOG_CHARS,
  JAVASCRIPT_MAX_LOG_ENTRIES,
  JAVASCRIPT_MAX_OUTPUT_BYTES,
  JAVASCRIPT_MAX_STACK_BYTES
} from "./constants.js";

export const quickJsModulePromise = newQuickJSWASMModuleFromVariant(
  RELEASE_SYNC_MODULE.default as unknown as Parameters<
    typeof newQuickJSWASMModuleFromVariant
  >[0]
);

export function jsonByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  return new TextEncoder().encode(serialized ?? "").byteLength;
}

export async function executeRestrictedJavaScript(
  code: string,
  input: unknown,
  options: { timeoutMs: number; memoryMb: number }
): Promise<{
  result: unknown;
  resultType: string;
  logs: Array<{ level: "log" | "warn" | "error"; text: string }>;
  executionMs: number;
}> {
  if (code.length === 0 || code.length > JAVASCRIPT_MAX_CODE_CHARS) {
    throw new Error(
      "JavaScript 代码长度必须为 1 到 " +
        JAVASCRIPT_MAX_CODE_CHARS +
        " 个字符"
    );
  }
  const normalizedInput = input ?? null;
  if (jsonByteLength(normalizedInput) > JAVASCRIPT_MAX_INPUT_BYTES) {
    throw new Error("JavaScript 输入数据过大");
  }
  if (
    !Number.isInteger(options.timeoutMs) ||
    options.timeoutMs < 50 ||
    options.timeoutMs > 1_000
  ) {
    throw new Error("JavaScript 超时必须为 50 到 1000 毫秒");
  }
  if (
    !Number.isInteger(options.memoryMb) ||
    options.memoryMb < 4 ||
    options.memoryMb > 16
  ) {
    throw new Error("JavaScript 内存必须为 4 到 16 MB");
  }

  const inputSource = JSON.stringify(JSON.stringify(normalizedInput));
  const source = [
    '"use strict";',
    "const input = JSON.parse(" + inputSource + ");",
    "(() => {",
    "const __logs = [];",
    "const __formatLogValue = (value) => {",
    '  if (typeof value === "string") return value;',
    "  try {",
    "    const json = JSON.stringify(value);",
    '    return json === undefined ? String(value) : json;',
    "  } catch {",
    '    return "[无法序列化]";',
    "  }",
    "};",
    "const __writeLog = (level, values) => {",
    "  if (__logs.length >= " + JAVASCRIPT_MAX_LOG_ENTRIES + ") return;",
    "  __logs.push({",
    "    level,",
    "    text: values.map(__formatLogValue).join(\" \").slice(0, " +
      JAVASCRIPT_MAX_LOG_CHARS +
      ")",
    "  });",
    "};",
    "const console = Object.freeze({",
    '  log: (...values) => __writeLog("log", values),',
    '  warn: (...values) => __writeLog("warn", values),',
    '  error: (...values) => __writeLog("error", values)',
    "});",
    "const __result = (() => {",
    code,
    "})();",
    "return { result: __result, logs: __logs };",
    "})()"
  ].join("\n");
  const startedAt = Date.now();
  const quickJs = await quickJsModulePromise;
  let rawResult: unknown;
  try {
    rawResult = quickJs.evalCode(source, {
      shouldInterrupt: shouldInterruptAfterDeadline(
        Date.now() + options.timeoutMs
      ),
      memoryLimitBytes: options.memoryMb * 1_024 * 1_024,
      maxStackSizeBytes: JAVASCRIPT_MAX_STACK_BYTES
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "object" &&
            error !== null &&
            "message" in error &&
            typeof error.message === "string"
          ? error.message
          : String(error);
    if (/interrupted/iu.test(message)) {
      throw new Error(
        "JavaScript 执行超过 " + options.timeoutMs + " 毫秒"
      );
    }
    if (/memory|out of memory/iu.test(message)) {
      throw new Error(
        "JavaScript 执行超过 " + options.memoryMb + " MB 内存限制"
      );
    }
    throw new Error("JavaScript 执行失败：" + message.slice(0, 500));
  }

  if (
    typeof rawResult !== "object" ||
    rawResult === null ||
    !("result" in rawResult) ||
    !("logs" in rawResult) ||
    !Array.isArray(rawResult.logs)
  ) {
    throw new Error("JavaScript 返回了无效的内部结果");
  }
  const result = rawResult.result;
  const logs = rawResult.logs as Array<{
    level: "log" | "warn" | "error";
    text: string;
  }>;
  const resultType =
    result === null
      ? "null"
      : Array.isArray(result)
        ? "array"
        : typeof result;
  const serialized = JSON.stringify({ result, logs });
  if (serialized === undefined) {
    return {
      result: null,
      resultType,
      logs,
      executionMs: Date.now() - startedAt
    };
  }
  if (
    new TextEncoder().encode(serialized).byteLength >
    JAVASCRIPT_MAX_OUTPUT_BYTES
  ) {
    throw new Error("JavaScript 返回结果过大");
  }
  const normalized = JSON.parse(serialized) as {
    result?: unknown;
    logs: Array<{ level: "log" | "warn" | "error"; text: string }>;
  };
  return {
    result: normalized.result ?? null,
    resultType,
    logs: normalized.logs,
    executionMs: Date.now() - startedAt
  };
}
