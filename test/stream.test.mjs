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
    ['data: {"error":{"message":"blocked"}}\n\n' + done, ok, "api"],
    ["data: {broken}\n\n" + done, ok, "api"],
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

test("a damaged packet cannot be skipped before a valid end marker", () => {
  const { send, request, completions } = start();
  send(delta("Keep "));
  send([0xff]);
  send(delta("going") + done);
  request.handler(ok);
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

test("recognizes authentication errors without completing again on HTTP 401", () => {
  for (const chunks of [
    ["Invalid ", "token"],
    ['data: {"error":{"message":"Invalid token"}}\n\n'],
  ]) {
    const { request, send, completions } = start();
    chunks.forEach(send);
    request.handler({ response: { statusCode: 401 } });
    assert.equal(completions.length, 1);
    assert.equal(completions[0].error.type, "secretKey");
  }
});

test("preserves HTTP rate limit errors with a complete or buffered SSE error", () => {
  for (const ending of ["\n\n", ""]) {
    const { request, send, completions } = start();
    send('data: {"error":{"message":"busy"}}' + ending);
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
