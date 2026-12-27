import { HttpResponse, ServiceError, TextTranslateQuery, ValidationCompletion } from "@bob-translate/types";
import { HTTP_ERROR_CODES } from "./const";

function buildHeader(isAzureServiceProvider: boolean, apiKey: string): {
  "Content-Type": string;
  "api-key"?: string;
  Authorization?: string;
} {
  return {
    "Content-Type": "application/json",
    [isAzureServiceProvider ? "api-key" : "Authorization"]:
      isAzureServiceProvider ? apiKey : `Bearer ${apiKey}`,
  };
}

function ensureHttpsAndNoTrailingSlash(url: string): string {
  const hasProtocol = /^[a-z]+:\/\//i.test(url);
  const modifiedUrl = hasProtocol ? url : "https://" + url;

  return modifiedUrl.endsWith("/") ? modifiedUrl.slice(0, -1) : modifiedUrl;
}

function getApiKey(apiKeys: string): string {
  const trimmedApiKeys = apiKeys.endsWith(",")
    ? apiKeys.slice(0, -1)
    : apiKeys;
  const apiKeySelection = trimmedApiKeys.split(",").map((key) => key.trim());
  return apiKeySelection[Math.floor(Math.random() * apiKeySelection.length)];
}

export function httpError(statusCode: HttpResponse["response"]["statusCode"]): ServiceError {
  return {
    type: statusCode < 500 ? "param" : "api",
    message: `接口响应错误 - ${HTTP_ERROR_CODES[statusCode] ?? statusCode}`,
  };
}

function handleGeneralError(
  query: TextTranslateQuery,
  error: ServiceError | HttpResponse
) {
  query.onCompletion({
    error: "response" in error ? httpError(error.response.statusCode) : {
      ...error,
      type: error.type || "unknown",
      message: error.message || "Unknown error",
    },
  });
}

function handleValidateError(
  completion: ValidationCompletion,
  error: ServiceError
) {
  completion({
    result: false,
    error: {
      ...error,
      type: error.type || "unknown",
      message: error.message || "Unknown error",
    },
  });
}

function replacePromptKeywords(
  prompt: string,
  query: TextTranslateQuery
): string {
  if (!prompt) return prompt;
  return prompt
    .replace("$text", query.text)
    .replace("$sourceLang", query.detectFrom)
    .replace("$targetLang", query.detectTo);
}

export {
  buildHeader,
  ensureHttpsAndNoTrailingSlash,
  getApiKey,
  handleGeneralError,
  handleValidateError,
  replacePromptKeywords,
};