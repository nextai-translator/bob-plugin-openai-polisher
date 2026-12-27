// Adapted from Translator's transport.ts. Attribution is in the bundle banner.
import type { Http, HttpResponse, ServiceError, TextTranslateQuery } from "@bob-translate/types";
import { createParser } from "eventsource-parser";
import { chatCompletions, invalidToken, isRecord } from "./chat";
import { handleGeneralError } from "./utils";

const MAX_BODY_LENGTH = 1024 * 1024;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

// A UTF-8 character can leave up to three bytes for the next packet.
// Prefix a space so Foundation leaves BOM handling to the SSE parser.
const decode = (bytes: number[]): [text: string, rest: number[]] => {
  for (let end = bytes.length; end > 0 && end > bytes.length - 4; end -= 1) {
    const text = $data.fromByteArray([0x20].concat(bytes.slice(0, end))).toUTF8();
    if (typeof text === "string") return [text.slice(1), bytes.slice(end)];
  }
  return ["", bytes];
};

export async function streamText(
  query: TextTranslateQuery,
  request: Parameters<Http["streamRequest"]>[0]
) {
  const { findError, isStreamEnd, readStreamText } = chatCompletions;
  let body: string | undefined = "";
  let text = "";
  let ended = false;
  let done = false;
  let closed = false;
  let undecoded: number[] = [];
  let streamError: ServiceError | undefined;
  let interruption: ServiceError | undefined;

  const result = () => ({
    result: { from: query.detectFrom, to: query.detectTo, toParagraphs: [text] },
  });

  const failParsing = (addition: string) => {
    streamError = interruption ?? {
      type: "api",
      message: "API 返回的数据无法读取，润色结果可能不完整，请重试",
      addition,
    };
  };

  const handleEvent = (data: string, namedError: boolean) => {
    if (streamError || done) return;
    // An empty event dispatched only by finish() can be a truncated data field.
    if (!data && !namedError && !closed) return;
    body = undefined;
    if (data.length > MAX_BODY_LENGTH) return failParsing("Stream event too large");
    if (data === "[DONE]" && !namedError) {
      done = true;
      ended = isStreamEnd(data);
      return;
    }
    try {
      const event = parseJson(data);
      const error = findError(event, namedError);
      if (!isRecord(event) || namedError || event.error != null || !event.choices) {
        if (error) streamError = error;
        else failParsing("Invalid API stream event");
        return;
      }
      const delta = readStreamText(event);
      if (delta) {
        if (text.length + delta.length > MAX_BODY_LENGTH) return failParsing("Stream text too large");
        text += delta;
        query.onStream(result());
      }
      // A provider can send more text or an error after a choice finishes.
      streamError = error;
      ended = isStreamEnd(event) || ended;
    } catch (error) {
      failParsing(error instanceof Error ? error.message : "Unable to parse SSE event");
    }
  };

  const parser = createParser({
    maxBufferSize: MAX_BODY_LENGTH,
    onError: (error) => {
      if (!done && !streamError && error.type === "max-buffer-size-exceeded") failParsing(error.message);
    },
    onEvent: (event) => handleEvent(event.data, event.event === "error"),
  });

  const feed = (chunk: string) => {
    if (body !== undefined) {
      body = body.length + chunk.length <= MAX_BODY_LENGTH ? body + chunk : undefined;
    }
    parser.feed(chunk);
  };

  function finish(response: HttpResponse) {
    if (closed) return;
    closed = true;
    const error = response.error;
    interruption = error && {
      type: "network",
      message: "message" in error ? error.message : error.localizedDescription,
    };
    if (!streamError && !done) {
      if (undecoded.length) failParsing("The stream is not valid UTF-8");
      else parser.feed("\n\n"); // Some services omit the last event separator.
    }

    // Bob delivers plain JSON errors through streamHandler, even on HTTP 200.
    const bodyError = body && findError(parseJson(body.trim()));
    const statusCode = response.response?.statusCode;
    const fail = (reason: ServiceError | HttpResponse) => handleGeneralError(query, reason);
    if (statusCode === 401 || streamError === invalidToken || bodyError === invalidToken) return fail(invalidToken);
    if (statusCode >= 400) return fail(response);
    if (streamError) return fail(streamError);
    if (interruption) return fail(interruption);
    if (bodyError) return fail(bodyError);
    if (!ended) {
      return fail({ type: "api", message: "The API stream ended early. Retry or disable streaming." });
    }
    if (!text.trim()) return fail({ type: "api", message: "接口未返回结果" });
    query.onCompletion(result());
  }

  try {
    const response = await $http.streamRequest({
      ...request,
      streamHandler: ({ text: chunk, rawData }) => {
        if (closed || streamError || done) return;
        const bytes = rawData.toByteArray();
        if (chunk && !undecoded.length && bytes[0] !== 0xef) return feed(chunk);

        // Decode through each line break so a corrupt byte cannot hide an
        // earlier event in the same packet. The parser owns all SSE framing.
        let start = 0;
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] !== 10 && bytes[i] !== 13 && i + 1 < bytes.length) continue;
          [chunk, undecoded] = decode(undecoded.concat(bytes.slice(start, i + 1)));
          start = i + 1;
          if (undecoded.length > 3) {
            undecoded = [];
            return failParsing("The stream is not valid UTF-8");
          }
          if (chunk) feed(chunk);
          if (streamError || done) return;
        }
      },
      handler: finish,
    });
    if (response?.response || response?.error) finish(response);
  } catch (error) {
    if (closed) return;
    closed = true;
    handleGeneralError(query, streamError ?? {
      type: "network",
      message: error instanceof Error ? error.message : "API request failed",
    });
  }
}
