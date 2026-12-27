import type { Http, HttpResponse, ServiceError, TextTranslateQuery } from "@bob-translate/types";
import { handleGeneralError } from "./utils";

const invalidToken: ServiceError = {
  type: "secretKey",
  message: "配置错误 - 请确保您在插件配置中填入了正确的 API Keys",
  addition: "请在插件配置中填写正确的 API Keys",
  troubleshootingLink: "https://bobtranslate.com/service/translate/openai.html",
};

export async function streamTranslation(
  query: TextTranslateQuery,
  request: Parameters<Http["streamRequest"]>[0]
) {
  let pending: number[] = [];
  let buffer = "";
  let text = "";
  let ended = false;
  let completed = false;
  let streamError: ServiceError | undefined;

  const result = () => ({
    result: { from: query.detectFrom, to: query.detectTo, toParagraphs: [text] },
  });

  function fail(error: ServiceError | HttpResponse) {
    if (completed) return;
    completed = true;
    handleGeneralError(query, error);
  }

  function readLine(line: string): ServiceError | undefined {
    line = line.trim();
    if (!line.startsWith("data:")) {
      return line.includes("Invalid token") ? invalidToken : undefined;
    }

    const data = line.slice(5).trim();
    if (!data) return;
    if (data === "Invalid token") return invalidToken;
    if (data === "[DONE]") {
      ended = true;
      return;
    }

    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return { type: "api", message: "Invalid JSON in the API stream" };
    }

    if (event?.error || !Array.isArray(event?.choices)) {
      const message = event?.error?.message;
      if (typeof message !== "string") {
        return { type: "api", message: "Invalid API stream event" };
      }
      return message.includes("Invalid token") ? invalidToken : { type: "api", message };
    }
    const choice = event.choices[0];
    const content = choice?.delta?.content;
    if (content != null && typeof content !== "string") {
      return { type: "api", message: "Invalid API stream content" };
    }
    if (content && !ended) {
      text += content;
      query.onStream(result());
    }

    const reason = choice?.finish_reason;
    if (reason === "stop") {
      ended = true;
    } else if (reason) {
      return { type: "api", message: `Incomplete API response: ${reason}` };
    }
  }

  function finish(response: HttpResponse) {
    if (completed) return;
    if (!streamError && buffer) streamError = readLine(buffer);
    if (streamError?.type === "secretKey") return fail(streamError);
    if (response.response?.statusCode >= 400) return fail(response);
    if (streamError) return fail(streamError);
    if (response.error) {
      const error = response.error;
      const message = "message" in error ? error.message : error.localizedDescription;
      return fail({ type: "network", message });
    }
    if (pending.length || !ended) {
      return fail({ type: "api", message: "The API stream ended early. Retry or disable streaming." });
    }
    if (!text.trim()) return fail({ type: "api", message: "接口未返回结果" });

    completed = true;
    query.onCompletion(result());
  }

  try {
    const response = await $http.streamRequest({
      ...request,
      streamHandler({ text: chunk, rawData }) {
        if (completed || streamError) return;
        // Bob omits text for a split UTF-8 character. At most three bytes can be incomplete.
        if (chunk == null || pending.length) {
          const bytes = pending.concat(rawData.toByteArray());
          let end = bytes.length;
          while (end > 0 && bytes.length - end <= 3) {
            chunk = $data.fromByteArray(bytes.slice(0, end)).toUTF8();
            if (chunk != null) break;
            end--;
          }
          pending = bytes.slice(end);
          if (pending.length > 3) {
            streamError = { type: "api", message: "Invalid UTF-8 in the API stream" };
            return;
          }
        }

        if (!chunk) return;
        const lines = (buffer + chunk).split(/\r\n|\r|\n/);
        buffer = lines.pop()!;
        for (const line of lines) {
          streamError = readLine(line);
          if (streamError) return;
        }
      },
      handler: finish,
    });
    if (response?.response || response?.error) finish(response);
  } catch (error) {
    fail(streamError ?? { type: "network", message: error instanceof Error ? error.message : "API request failed" });
  }
}
