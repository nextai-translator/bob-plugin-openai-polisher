import type { Http, HttpResponse, ServiceError, TextTranslateQuery } from "@bob-translate/types";
import { handleGeneralError } from "./utils";

const invalidToken: ServiceError = {
  type: "secretKey",
  message: "配置错误 - 请确保您在插件配置中填入了正确的 API Keys",
  addition: "请在插件配置中填写正确的 API Keys",
  troubleshootingLink: "https://bobtranslate.com/service/translate/openai.html",
};

function parseJSON(data: string) {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function isInvalidToken(message: unknown) {
  return typeof message === "string" && /^Invalid token(?: \([^()\r\n]+\))?$/.test(message);
}

function isObject(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function streamTranslation(
  query: TextTranslateQuery,
  request: Parameters<Http["streamRequest"]>[0]
) {
  // Prefix each line so Foundation can't strip a BOM in the middle of the stream.
  const lineBytes = [0x20];
  let firstLine = true;
  let plainBody: string[] | undefined = [];
  let skipLF = false;
  const dataLines: string[] = [];
  let eventName = "";
  let text = "";
  let stopped = false;
  let done = false;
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

  function readLine(interruption?: ServiceError): ServiceError | undefined {
    let line = lineBytes.length === 1 ? "" : $data.fromByteArray(lineBytes).toUTF8()?.slice(1);
    lineBytes.length = 1;
    if (line == null) return interruption ?? { type: "api", message: "Invalid UTF-8 in the API stream" };
    if (firstLine) {
      firstLine = false;
      line = line.replace(/^\uFEFF/, "");
    }
    if (!line) return readEvent();
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field === "data" || field === "event") {
      plainBody = undefined;
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "data") dataLines.push(value);
      else eventName = value;
      return;
    }
    if (plainBody?.length === 0) {
      const start = line.trim();
      if (!start) return;
      if (start[0] !== "{" && start[0] !== '"' && !isInvalidToken(start)) plainBody = undefined;
    }
    plainBody?.push(line);
  }

  function readEvent(interruption?: ServiceError): ServiceError | undefined {
    const namedError = eventName === "error";
    eventName = "";
    if (!dataLines.length) return;
    const data = dataLines.join("\n");
    dataLines.length = 0;
    if (data === "[DONE]") {
      done = true;
      return;
    }
    if (isInvalidToken(data)) return invalidToken;

    const event = parseJSON(data);
    if (event === undefined) return interruption ?? { type: "api", message: "Invalid JSON in the API stream" };

    if (namedError || event?.error || !Array.isArray(event?.choices)) {
      const message = event?.error?.message ?? (namedError ? event?.message : undefined);
      if (typeof message !== "string") {
        return { type: "api", message: "Invalid API stream event" };
      }
      return isInvalidToken(message) ? invalidToken : { type: "api", message };
    }
    if (!event.choices.length) return;
    const choice = event.choices[0];
    if (!isObject(choice) || (choice.delta != null && !isObject(choice.delta))) {
      return { type: "api", message: "Invalid API stream choice" };
    }
    const content = choice.delta?.content;
    if (content != null && typeof content !== "string") {
      return { type: "api", message: "Invalid API stream content" };
    }
    if (content && !stopped) {
      text += content;
      query.onStream(result());
    }

    const reason = choice.finish_reason;
    if (reason === "stop") {
      stopped = true;
    } else if (reason != null) {
      if (typeof reason !== "string" || !reason) return { type: "api", message: "Invalid API stream finish reason" };
      return { type: "api", message: `Incomplete API response: ${reason}` };
    }
  }

  function finish(response: HttpResponse) {
    if (completed) return;
    const error = response.error;
    const interruption: ServiceError | undefined = error && {
      type: "network",
      message: "message" in error ? error.message : error.localizedDescription,
    };
    if (!streamError && lineBytes.length > 1) streamError = readLine(interruption);
    if (!streamError) streamError = readEvent(interruption) ?? interruption;
    if (response.response?.statusCode === 401) return fail(invalidToken);
    if (plainBody?.length) {
      const body = plainBody.join("\n").trim();
      const parsed = parseJSON(body) ?? body;
      const message = parsed.error?.message ?? parsed.message ?? parsed.error ?? parsed;
      if (isInvalidToken(message)) return fail(invalidToken);
    }
    if (streamError?.type === "secretKey") return fail(streamError);
    if (response.response?.statusCode >= 400) return fail(response);
    if (streamError) return fail(streamError);
    if (!done && !stopped) {
      return fail({ type: "api", message: "The API stream ended early. Retry or disable streaming." });
    }
    if (!text.trim()) return fail({ type: "api", message: "接口未返回结果" });

    completed = true;
    query.onCompletion(result());
  }

  try {
    const response = await $http.streamRequest({
      ...request,
      streamHandler({ rawData }) {
        if (completed || streamError || done) return;
        for (const byte of rawData.toByteArray()) {
          const skip = skipLF && byte === 0x0a;
          skipLF = byte === 0x0d;
          if (skip) continue;
          if (byte === 0x0d || byte === 0x0a) {
            streamError = readLine();
            if (streamError || done) return;
          } else {
            lineBytes.push(byte);
          }
        }
      },
      handler: finish,
    });
    if (response?.response || response?.error) finish(response);
  } catch (error) {
    fail(streamError ?? { type: "network", message: error instanceof Error ? error.message : "API request failed" });
  }
}
