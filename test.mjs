import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./tools.mjs";

const clientForTest = () => new Client({ name: "offline-test", version: "1" });
const call = (client, name, text) => client.callTool({ name, arguments: { text } });
const sample = {
  request_id: "example_request_01", labels: [], verdict: "clean",
  enforcement: "monitor_only", policy_revision: 1,
};
const context = {
  correlation_id: "14fae838-d667-48cd-bfa5-c657b29fb481",
  enforcement_context: "private-fixture-context",
};

async function setup(t, request) {
  const server = createServer("test-key", request);
  const client = clientForTest();
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return client;
}

test("stdio discovery and local help run with no key", async t => {
  const client = clientForTest();
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
    env: { BROOMPT_API_KEY: "" },
  });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(),
    ["get_integration_guide", "scan_document", "scan_prompt", "scan_tool_output"]);
  const guide = await client.callTool({ name: "get_integration_guide", arguments: {} });
  assert.match(guide.content[0].text, /firewall.scan/);
  assert.ok(guide.content[0].text.includes("api_key: process.env.BROOMPT_API_KEY"));
  const result = await call(client, "scan_prompt", "hello");
  assert.ok(result.isError);
  assert.match(result.content[0].text, /Set BROOMPT_API_KEY.*No scan sent/);
});

test("one exact item per request, fixed host and minimal response", async t => {
  const inputs = [
    ["scan_prompt", { messages: [{ role: "user", content: "  hello  " }] },
      { target_role: "user", ...context }],
    ["scan_document", { document: "日".repeat(16384) },
      { target_kind: "document", labels: ["blocklist"], verdict: "flagged" }],
    ["scan_tool_output", { messages: [{ role: "tool", content: "🦊".repeat(16384) }] },
      { target_role: "tool", verdict: "unknown", enforcement: "enforce" }],
  ];
  const seen = [];
  const client = await setup(t, async (url, options) => {
    seen.push([url, options.method, options.redirect, options.headers.Authorization, JSON.parse(options.body)]);
    return Response.json({ ...sample, ...inputs[seen.length - 1][2], extra: "sensitive" });
  });
  for (const [name, body, reply] of inputs) {
    const result = await call(client, name, body.document ?? body.messages[0].content);
    assert.deepEqual(seen.at(-1), ["https://api.broompt.com/v1/scan", "POST", "error", "Bearer test-key", body]);
    assert.equal(result.structuredContent.verdict, reply.verdict ?? "clean");
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.doesNotMatch(JSON.stringify(result), /private-fixture|sensitive|test-key|hello/);
  }
  assert.equal(seen.length, 3);
});

test("invalid inputs never reach transport", async t => {
  let calls = 0;
  const client = await setup(t, () => { calls++; });
  for (const args of [{ text: "" }, { text: "x".repeat(16385) }, { text: "\ud800" },
    { text: "hi", url: "https://example.invalid" }, { text: [] }]) {
    const result = await client.callTool({ name: "scan_document", arguments: args });
    assert.ok(result.isError);
  }
  assert.equal(calls, 0);
});

test("no retries, error details or false clean on unusable replies", async t => {
  const doc = { ...sample, target_kind: "document" };
  const responses = [
    () => { throw new Error("test-key private"); },
    ...[401, 422, 429, 503].map(status => () => new Response("private", { status })),
    () => new Response("{"),
    ...[{ ...sample, target_role: "user" }, { ...doc, labels: ["blocklist"] },
      { ...doc, verdict: "flagged" }, { ...doc, verdict: "safe" }, { ...doc, request_id: null },
      { ...doc, labels: ["private"] }].map(value => () => Response.json(value)),
  ];
  let sent = 0;
  const client = await setup(t, () => responses[sent++]());
  for (let i = 0; i < responses.length; i++) {
    const result = await call(client, "scan_document", "private");
    assert.ok(result.isError);
    assert.equal(result.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(result), /test-key|private/);
    assert.equal(sent, i + 1);
  }
});

test("stdio scan tools use the correct endpoints and never echo submitted text", async t => {
  const client = clientForTest();
  // Replace fetch before the child loads the server. No traffic leaves the process.
  const stub = `
    globalThis.fetch = async (url, init) => {
      if (url !== "https://api.broompt.com/v1/scan" || init.headers.Authorization !== "Bearer fixture-only") {
        throw new Error("unexpected transport");
      }
      const { messages, document } = JSON.parse(init.body);
      if ((document ?? messages?.[0]?.content) !== "sample item") throw new Error("wrong item");
      return Response.json({
        request_id: "example_request_03", policy_revision: 1, enforcement: "monitor_only",
        labels: [], verdict: "clean", policy_response: { refusal_message: "private response" },
        ...(document ? { target_kind: "document" } : { target_role: messages[0].role }),
        ...(messages?.[0]?.role === "user" && ${JSON.stringify(context)}),
      });
    };`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "data:text/javascript," + encodeURIComponent(stub),
      fileURLToPath(new URL("./server.mjs", import.meta.url))],
    env: { BROOMPT_API_KEY: "fixture-only" },
  });
  t.after(() => client.close());
  await client.connect(transport);
  for (const name of ["scan_prompt", "scan_tool_output", "scan_document"]) {
    const result = await call(client, name, "sample item");
    assert.equal(result.structuredContent?.verdict, "clean");
    assert.doesNotMatch(JSON.stringify(result), /sample item|private response|fixture-only|private-fixture/);
  }
});
