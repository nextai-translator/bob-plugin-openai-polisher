import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";

const plugin = new Script(readFileSync(new URL("../dist/main.js", import.meta.url), "utf8"));
const ok = { response: { statusCode: 200 } };
const done = "data: [DONE]\n\n";
const delta = (content, finish_reason = null) =>
  "data: " + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + "\n\n";

function data(bytes) {
  return {
    toByteArray: () => Array.from(bytes),
    toUTF8() {
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes));
      } catch {
        return undefined;
      }
    },
  };
}

function start(options = {}, response) {
  let request;
  const host = {
    exports: {},
    $option: { apiKeys: "test", apiUrl: "https://api.example.test", model: "test", stream: "1", ...options },
    $http: {
      streamRequest(config) {
        request = config;
        return response;
      },
    },
    $data: { fromByteArray: data },
  };
  plugin.runInNewContext(host);
  const updates = [];
  const completions = [];
  const cancelSignal = {};
  host.exports.translate({
    text: "Example",
    detectFrom: "en",
    detectTo: "en",
    cancelSignal,
    onStream: ({ result }) => updates.push(result.toParagraphs[0]),
    onCompletion: (value) => completions.push(value),
  });
  function send(chunk) {
    const rawData = data(Buffer.from(chunk));
    request.streamHandler({ rawData, text: rawData.toUTF8() });
  }
  return { request, cancelSignal, send, updates, completions };
}

test("preserves cumulative output at every byte boundary and one byte at a time", () => {
  const wire = Buffer.from("\uFEFF" + delta("Café ") + delta("不") + delta("🙂") + done);
  function check(packets) {
    const { send, request, updates, completions } = start();
    packets.forEach(send);
    assert.deepEqual(updates, ["Café ", "Café 不", "Café 不🙂"]);
    request.handler(ok);
    assert.equal(completions.length, 1);
    assert.equal(completions[0].result.toParagraphs[0], "Café 不🙂");
  }
  for (let i = 0; i < wire.length; i++) check([wire.subarray(0, i), wire.subarray(i)]);
  check(Array.from(wire, byte => [byte]));
});

test("joins data lines across split CRLFs and flushes the last event at EOF", () => {
  const { request, send, updates, completions } = start();
  const wire = 'data: {"choices":\r\n: ping\r\ndata:\r\ndata:[{"delta":{"content":"好🙂"}}]}\r\n\r\n';
  for (const byte of Buffer.from(wire)) send([byte]);
  assert.deepEqual(updates, ["好🙂"]);
  send('data: {"choices":\rdata: [{"delta":{"content":"!"},"finish_reason":"stop"}]}');
  request.handler(ok);
  assert.equal(completions.length, 1);
  assert.equal(completions[0].result.toParagraphs[0], "好🙂!");
});

test("matches literal data fields and strips only one stream-initial BOM", () => {
  const { request, send, completions } = start();
  send("\uFEFF\uFEFF" + done + delta("A"));
  send("\uFEFF" + done + " " + done + "\t" + delta("ignored") + delta("B") + done);
  request.handler(ok);
  assert.equal(completions[0].result.toParagraphs[0], "AB");
});

test("ignores authentication text in SSE metadata even across packets", () => {
  for (const response of [ok, { response: { statusCode: 429 } }]) {
    const { request, send, completions } = start();
    send(": Invalid ");
    send("token\r\nid: Invalid token\nevent: Invalid token\nretry: Invalid token\nx: Invalid token\n");
    send(delta("Invalid token") + done);
    request.handler(response);
    if (response === ok) assert.equal(completions[0].result.toParagraphs[0], "Invalid token");
    else assert.match(completions[0].error.message, /请求过于频繁/);
  }
});

test("rejects extra data or spacing around [DONE] in the same event", () => {
  for (const chunks of [
    ["data: [DONE]\r", "\n" + delta("more")],
    ["data: [DONE]\ndata:\n\n"],
    ["data: [DONE] \n\n"],
    ["data:  [DONE]\n\n"],
  ]) {
    const { request, send, updates, completions } = start();
    send(delta("First"));
    chunks.forEach(send);
    request.handler(ok);
    assert.deepEqual(updates, ["First"]);
    assert.equal(completions.length, 1);
    assert.equal(completions[0].error.type, "api");
  }
});

test("preserves a multiline provider error after a stop reason", () => {
  const { request, send, completions } = start();
  send(delta("First", "stop") + 'data: {"error":\ndata: {"message":"blocked"}}\n');
  request.handler(ok);
  assert.equal(completions[0].error.message, "blocked");
});

test("reports named errors before reading choices in either field order", () => {
  for (const tail of [
    'event: error\ndata: {"message":"denied","choices":[]}\n\n' + done,
    'data: {"message":"denied","choices":[{"delta":{"content":"ignored"}}]}\r\nevent:error',
  ]) {
    const { request, send, updates, completions } = start();
    send(delta("First"));
    for (const byte of Buffer.from(tail)) send([byte]);
    request.handler(ok);
    assert.deepEqual(updates, ["First"]);
    assert.equal(completions[0].error.type, "api");
    assert.equal(completions[0].error.message, "denied");
  }
});

test("uses only the last event name in the current record", () => {
  const { request, send, completions } = start();
  send("event: error\n\n" + delta("event: error"));
  send("event: error\nevent: message\n" + delta(" is text") + done);
  request.handler(ok);
  assert.equal(completions[0].result.toParagraphs[0], "event: error is text");
});

test("ignores damaged bytes and subsequent errors after a complete [DONE]", () => {
  const { request, send, completions } = start();
  send(Buffer.concat([Buffer.from(delta("First") + done), Buffer.from([0xff, 0, 0, 0])]));
  send('data: {"error":{"message":"blocked"}}\n\n');
  request.handler(ok);
  assert.equal(completions[0].result.toParagraphs[0], "First");
});

test("accepts Azure annotations and a final stop without [DONE]", () => {
  const { request, send, completions, cancelSignal } = start({
    apiUrl: "https://example.openai.azure.com",
    deploymentName: "demo",
  });
  assert.equal(request.cancelSignal, cancelSignal);
  send(': ping\r\ndata:{"choices":[],"prompt_filter_results":[]}\r');
  send("\n\r\n" + delta("Keep ").replaceAll("\n", "\r\n") + delta("Invalid token", "stop").trimEnd());
  request.handler(ok);
  assert.equal(completions[0].result.toParagraphs[0], "Keep Invalid token");
});

test("accepts role, annotation and usage chunks around a null final delta", () => {
  const { request, send, updates, completions } = start();
  send('data: {"choices":[{"delta":{"role":"assistant","content":null}}]}\n\n');
  send(delta("First"));
  send('data: {"choices":[{"delta":null,"finish_reason":"stop"}]}\n\n');
  send('data: {"choices":[{"content_filter_results":{},"finish_reason":null}]}\n\n');
  send('data: {"choices":[],"usage":{"total_tokens":10}}\n\n');
  request.handler(ok);
  assert.deepEqual(updates, ["First"]);
  assert.equal(completions[0].result.toParagraphs[0], "First");
});

test("stops appending text at [DONE] but waits for the HTTP result", () => {
  const { request, send, updates, completions } = start({
    apiUrl: "https://gateway.ai.cloudflare.com/v1/example/demo/openai",
  });
  send("data:\r\n" + delta("First").replace("data: ", "data:") + done + delta("late"));
  assert.deepEqual(updates, ["First"]);
  assert.equal(completions.length, 0);
  request.handler(ok);
  assert.equal(completions[0].result.toParagraphs[0], "First");
});

test("keeps partial text and reports one error even if more callbacks arrive", () => {
  for (const [tail, response, type] of [
    ["", ok, "api"],
    [delta("", "length") + done, ok, "api"],
    [delta("", "content_filter") + done, ok, "api"],
    ['data: {"choices":[null]}\n\n' + done, ok, "api"],
    ['data: {"choices":[{"delta":"lost","finish_reason":"stop"}]}\n\n', ok, "api"],
    ['data: {"choices":[{"delta":[]}]}\n\n' + done, ok, "api"],
    [delta("", false) + done, ok, "api"],
    [delta("", "") + done, ok, "api"],
    ['data: {"error":{"message":"blocked"}}\n\n' + done, ok, "api"],
    ["data: {broken}\n\n" + done, ok, "api"],
    [delta("", "stop") + "data:", ok, "api"],
    [Buffer.concat([Buffer.from(delta("", "stop")), Buffer.from([0xe4])]), ok, "api"],
    [done, { response: { statusCode: 429 } }, "param"],
    [done, { error: { message: "Disconnected" } }, "network"],
  ]) {
    const { request, send, updates, completions } = start();
    send(delta("First"));
    send(tail);
    request.handler(response);
    send(delta("late"));
    request.handler(ok);
    assert.deepEqual(updates, ["First"]);
    assert.equal(completions.length, 1);
    assert.equal(completions[0].error.type, type);
  }
});

test("distinguishes interrupted data from provider errors on disconnect", async () => {
  const disconnected = { error: { message: "Disconnected" } };
  const partial = Buffer.from('data: {"choices":\r\ndata: [{"delta":{"content":"好');
  for (const [tail, type, message] of [
    ["data: ", "network", "Disconnected"],
    [partial.subarray(0, -1), "network", "Disconnected"],
    ['data: {"error":{"message":"blocked"}}', "api", "blocked"],
  ]) {
    for (const response of [undefined, Promise.resolve(disconnected)]) {
      const { request, send, updates, completions } = start({}, response);
      send(delta("First"));
      send(tail);
      if (response) await new Promise(setImmediate);
      else request.handler(disconnected);
      assert.equal(completions[0].error.type, type);
      assert.equal(completions[0].error.message, message);
      send(delta("late"));
      request.handler(ok);
      assert.deepEqual(updates, ["First"]);
      assert.equal(completions.length, 1);
    }
  }
});

test("a damaged packet cannot be skipped before a valid end marker", () => {
  const { send, request, completions } = start();
  send(delta("Keep "));
  send([0xff]);
  send(delta("going") + done);
  request.handler(ok);
  assert.equal(completions[0].error.type, "api");
});

test("keeps complete events before invalid UTF-8 in the same packet", () => {
  const { send, request, updates, completions } = start();
  send(Buffer.concat([Buffer.from(delta("First")), Buffer.from([0xff]), Buffer.from(done)]));
  request.handler(ok);
  assert.deepEqual(updates, ["First"]);
  assert.equal(completions[0].error.type, "api");
});

test("a promise response and a late HTTP callback finish the same request once", async () => {
  const { send, request, completions } = start({}, Promise.resolve(ok));
  send(delta("Complete") + done);
  await new Promise(setImmediate);
  assert.equal(completions[0].result.toParagraphs[0], "Complete");
  request.handler(ok);
  assert.equal(completions.length, 1);
});

test("classifies HTTP 401 as an authentication error regardless of the body", () => {
  for (const chunks of [
    [],
    ["Unauthorized"],
    ["Invalid token."],
    [' {"error":{"message":"bad ', 'key","type":"authentication_error"}}'],
  ]) {
    const { request, send, completions } = start();
    chunks.forEach(send);
    request.handler({ response: { statusCode: 401 } });
    assert.equal(completions.length, 1);
    assert.equal(completions[0].error.type, "secretKey");
  }
});

test("recognizes invalid token bodies even without HTTP 401", () => {
  for (const chunks of [
    ["Invalid ", "token"],
    ["\n  \r", "\nInvalid token"],
    ['"Invalid ', 'token"'],
    ['"Invalid\\u00', '20token (request id: demo)"'],
    ['{"error":"Invalid token"}'],
    ['\uFEFF\r\n\t\n{"error":{"message":"Invalid token"}}'],
    ['{"message":"Invalid ', 'token"}'],
    ['event: error\ndata: {"message":"Invalid token"}\n\n'],
    ["data: Invalid token\n\n"],
    ['{\n  "error": {"message":"Invalid ', 'token (request id: demo)"}\n}\n'],
    ['data: {"error":{"message":"Invalid token"}}\n\n'],
    ['data: {"error":\n', 'data: {"message":"Invalid token"}}'],
  ]) {
    for (const response of [ok, { response: { statusCode: 401 } }]) {
      const { request, send, completions } = start();
      chunks.forEach(send);
      request.handler(response);
      assert.equal(completions.length, 1);
      assert.equal(completions[0].error.type, "secretKey");
    }
  }
});

test("preserves HTTP rate limit errors for unrelated bodies and SSE errors", () => {
  for (const body of [
    '"Invalid token (example) appears in the text"',
    'data: {"error":{"message":"busy"}}\n\n',
    'data: {"error":{"message":"busy"}}',
    'data: {"error":{"message":"Invalid token count"}}\n\n',
  ]) {
    const { request, send, completions } = start();
    send(body);
    request.handler({ response: { statusCode: 429 } });
    assert.equal(completions.length, 1);
    assert.equal(completions[0].error.type, "param");
    assert.match(completions[0].error.message, /请求过于频繁/);
  }
});

test("stops before making a request when the model is missing", () => {
  const { request, completions } = start({ model: "custom", customModel: "" });
  assert.equal(request, undefined);
  assert.equal(completions.length, 1);
  assert.equal(completions[0].error.type, "param");
});
