// Adapted from Translator's protocols.ts and json.ts. Attribution is in the bundle banner.
import type { ServiceError } from "@bob-translate/types";

export const invalidToken: ServiceError = {
  type: "secretKey",
  message: "配置错误 - 请确保您在插件配置中填入了正确的 API Keys",
  addition: "请在插件配置中填写正确的 API Keys",
  troubleshootingLink: "https://bobtranslate.com/service/translate/openai.html",
};

function isInvalidToken(message: unknown) {
  return typeof message === "string" && /^Invalid token(?: \([^()\r\n]+\))?$/.test(message);
}

type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asRecord = (value: unknown): Json =>
  isRecord(value) ? value : {};

const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";

const firstChoice = ({ choices }: Json) =>
  asRecord(Array.isArray(choices) ? choices[0] : undefined);

const isOpenAiAuthError = (error: Json): boolean =>
  asString(error.code).includes("api_key") ||
  /authentication|permission/.test(asString(error.type));

const createOpenAiError = (error: Json): ServiceError => {
  const addition = ["code", "type", "param"]
    .filter((field) => asString(error[field]))
    .map((field) => `${field}: ${error[field]}`)
    .join(", ");
  return {
    type: isOpenAiAuthError(error) ? "secretKey" : "api",
    message: asString(error.message) || "API 请求失败",
    ...(addition && { addition }),
  };
};

const findOpenAiError = (data: Json, namedError: boolean): ServiceError | undefined => {
  const error = asRecord(data.error);
  const message = [error.message, data.error, data.message].find(
    (text) => typeof text === "string" && text.trim()
  );
  if (data.error != null || namedError || (message && (!Array.isArray(data.choices) || !data.choices.length))) {
    if (isInvalidToken(message)) return invalidToken;
    return createOpenAiError({ ...error, message });
  }
};

// A compatible service can use its own success reason. Exclude known
// interruptions and tool requests, which cannot complete a polishing query.
const UNFINISHED_REASONS = [
  "aborted",
  "content_filter",
  "error",
  "function_call",
  "insufficient_system_resource",
  "length",
  "MAX_TOKENS",
  "model_context_window_exceeded",
  "model_length",
  "network_error",
  "SAFETY",
  "sensitive",
  "tool_calls",
];

const findChatError = (value: unknown, namedError = false): ServiceError | undefined => {
  if (isInvalidToken(value)) return invalidToken;
  const data = asRecord(value);
  const reason = asString(firstChoice(data).finish_reason);
  return (
    findOpenAiError(data, namedError) ??
    (UNFINISHED_REASONS.includes(reason)
      ? { type: "api", message: `Incomplete API response: ${reason}` }
      : undefined)
  );
};

export const chatCompletions = {
  findError: findChatError,
  readText: (data: Json) => asString(asRecord(firstChoice(data).message).content),
  readStreamText: ({ choices }: Json): string => {
    if (!Array.isArray(choices)) throw new Error("Invalid API stream event");
    if (!choices.length) return "";
    const choice = choices[0];
    if (!isRecord(choice) || (choice.delta != null && !isRecord(choice.delta))) {
      throw new Error("Invalid API stream choice");
    }
    const content = choice.delta?.content;
    if (content != null && typeof content !== "string") throw new Error("Invalid API stream content");
    return content ?? "";
  },
  // Empty reasons occur on intermediate packets. Only [DONE] stops the transport.
  isStreamEnd: (event: Json | "[DONE]"): boolean => {
    if (event === "[DONE]") return true;
    const reason = firstChoice(event).finish_reason;
    if (reason != null && (typeof reason !== "string" || reason !== reason.trim())) {
      throw new Error("Invalid API stream finish reason");
    }
    return Boolean(reason);
  },
};
