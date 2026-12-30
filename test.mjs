import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./tools.mjs";

const clientForTest = () => new Client({ name: "offline-test", version: "1" });
const scan = (client, input) => client.callTool({ name: "scan", arguments: input });
const user = content => ({ messages: [{ role: "user", content }] });
const tool = (content, id) => ({
  messages: [{ role: "tool", content, ...(id !== undefined && { tool_call_id: id }) }],
});
const declareCalls = (...ids) => ({
  role: "assistant", content: null, tool_calls: ids.map(id => ({ id, type: "function" })),
});
const resultFor = id => ({ role: "tool", content: "result", tool_call_id: id });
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
    ["get_integration_guide", "scan"]);
  assert.equal(client.getServerVersion().version, "0.3.0");
  const input = tools.find(t => t.name === "scan").inputSchema;
  assert.equal(input.type, "object");
  assert.equal(input.additionalProperties, false);
  assert.deepEqual([input.minProperties, input.maxProperties], [1, 1]);
  assert.deepEqual(Object.keys(input.properties).sort(), ["document", "messages"]);
  const { messages, document } = input.properties;
  assert.equal(messages.minItems, 1);
  assert.equal(messages.maxItems, undefined);
  assert.equal(document.maxLength, 16384);
  assert.match(tools.find(t => t.name === "scan").description, /last message is the detection target.*Earlier turns are optional context/);
  assert.ok(messages.items.anyOf.some(s => s.properties.tool_calls));
  const guide = await client.callTool({ name: "get_integration_guide", arguments: {} });
  assert.match(guide.content[0].text, /firewall.scan/);
  assert.match(guide.content[0].text, /last message is the detection target.*Earlier turns are optional context/);
  assert.ok(guide.content[0].text.includes("api_key: process.env.BROOMPT_API_KEY"));
  const result = await scan(client, user("hello"));
  assert.ok(result.isError);
  assert.match(result.content[0].text, /Set BROOMPT_API_KEY.*No scan sent/);
});

test("one request per scan, fixed host and minimal response", async t => {
  const id = "!".repeat(256);
  const inputs = [
    [user("  hello  "), { target_role: "user", ...context, meta: { runtime_revision: "fixture" } }],
    [{ document: "日".repeat(16384) },
      { target_kind: "document", labels: ["blocklist"], verdict: "flagged" }],
    [tool("🦊".repeat(16384)), { target_role: "tool", verdict: "unknown", enforcement: "enforce" }],
    [tool("hello", id), { target_role: "tool", tool_call_id: id, verdict: "unknown" }],
    [{ messages: [
      { role: "system", content: "A" }, { role: "developer", content: "B" },
      { role: "user", content: "C" }, { role: "assistant", content: "🦊".repeat(32765) },
      { role: "user", content: "日".repeat(16384) },
    ] }, { target_role: "user", ...context }],
    [{ messages: [declareCalls("a", "b"), resultFor("b"), resultFor("a")] },
      { target_role: "tool", tool_call_id: "a" }],
    [{ messages: [declareCalls("a", "b"), resultFor("b")] }, { target_role: "tool", tool_call_id: "b" }],
    [{ messages: [declareCalls("a"), resultFor("a"), { role: "user", content: "hello" }] },
      { target_role: "user", ...context }],
  ];
  const seen = [];
  const client = await setup(t, async (url, options) => {
    seen.push([url, options.method, options.redirect, options.headers.Authorization, JSON.parse(options.body)]);
    return Response.json({ ...sample, ...inputs[seen.length - 1][1], extra: "sensitive" });
  });
  for (const [body, reply] of inputs) {
    const result = await scan(client, body);
    assert.deepEqual(seen.at(-1), ["https://api.broompt.com/v1/scan", "POST", "error", "Bearer test-key", body]);
    assert.equal(result.structuredContent.verdict, reply.verdict ?? "clean");
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.doesNotMatch(JSON.stringify(result), /private-fixture|sensitive|test-key|hello|tool_call_id/);
  }
  assert.equal(seen.length, inputs.length);
});

test("preserve ordered tool bindings and omit function metadata in the transmitted history", async t => {
  const declaration = declareCalls("lookup");
  declaration.tool_calls[0].function = { name: "fixture", arguments: "private-argument" };
  const input = { messages: [{ role: "user", content: "private-context" }, declaration, resultFor("lookup")] };
  const sent = [];
  const client = await setup(t, async (_, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ ...sample, target_role: "tool", tool_call_id: "lookup" });
  });
  const result = await scan(client, input);
  assert.equal(result.structuredContent.verdict, "clean");
  assert.deepEqual(sent, [{ messages: [input.messages[0], declareCalls("lookup"), resultFor("lookup")] }]);
  assert.doesNotMatch(JSON.stringify(result), /private-context|private-argument|lookup/);
});

test("invalid or ambiguous inputs fail locally without truncation or a fallback role", async t => {
  let calls = 0;
  const client = await setup(t, () => { calls++; });
  const invalid = [
    {}, { text: "old format" }, { source: "user", ...user("hello") },
    { document: "x", ...user("hello") }, { document: "" }, { document: ["x"] },
    { document: "x".repeat(16385) }, { document: "\ud800" },
    { messages: [] },
    { messages: [{ role: "assistant", content: "x".repeat(32768) }, ...user("x").messages, ...tool("y").messages] },
    { messages: [...user("x").messages, ...tool("🦊".repeat(16385)).messages] },
    { messages: [...user("\ud800").messages, ...user("x").messages] },
    { messages: [...user("x").messages, { role: "assistant", content: "reply" }] },
    { messages: [declareCalls("a")] },
    user(""), user("🦊".repeat(16385)), tool("\ud800"), user([{ type: "text", text: "x" }]),
    { messages: [{ role: "user", content: "x", tool_call_id: "abc" }] },
    ...["system", "assistant", "developer", "document"].map(role => ({ messages: [{ role, content: "x" }] })),
    ...["", null, "a b", "abc\n", "日", "x".repeat(257)].map(id => tool("x", id)),
  ];
  for (const args of invalid) {
    const result = await scan(client, args);
    assert.ok(result.isError);
    assert.equal(result.structuredContent, undefined);
  }
  assert.equal(calls, 0);
});

test("invalid tool histories never reach the API", async t => {
  let count = 0;
  const client = await setup(t, () => { count++; });
  const next = { role: "user", content: "next" };
  for (const messages of [
    [declareCalls("a"), resultFor("b")], [declareCalls("a"), { role: "tool", content: "missing ID" }],
    [declareCalls("a", "a"), resultFor("a")], [declareCalls("a"), resultFor("a"), resultFor("a")],
    [declareCalls("a", "b"), resultFor("a"), next], [declareCalls("a"), declareCalls("b"), resultFor("b")],
    [resultFor("a"), declareCalls("a"), resultFor("a")], [resultFor("a"), resultFor("a")],
    [declareCalls(), next], [declareCalls("bad id"), next],
  ]) {
    assert.equal((await scan(client, { messages })).isError, true);
  }
  assert.equal(count, 0);
});

test("wrong roles and missing, unexpected or mismatched tool IDs yield no verdict", async t => {
  const cases = [
    [tool("x", "a"), { target_role: "tool" }],
    [tool("x"), { target_role: "tool", tool_call_id: "a" }],
    [tool("x", "a"), { target_role: "tool", tool_call_id: "b", verdict: "unknown" }],
    [tool("x"), { target_kind: "document" }],
    [user("x"), { target_role: "tool" }],
    [{ document: "x" }, { target_kind: "document", tool_call_id: "a" }],
  ];
  let calls = 0;
  const client = await setup(t, () => Response.json({ ...sample, ...cases[calls++][1] }));
  for (const [args] of cases) {
    const result = await scan(client, args);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.match(result.content[0].text, /No usable verdict/);
  }
  assert.equal(calls, cases.length);
});

test("a user verdict must match the request and carry valid context", async t => {
  const overrides = [
    { meta: { runtime_revision: "fixture", target_kind: "external_content" } },
    { enforcement_context: "short" },
    { enforcement_context: "a".repeat(2049) },
    { enforcement_context: "🦊".repeat(8) },
    { correlation_id: "invalid" },
  ];
  let calls = 0;
  const client = await setup(t, () => Response.json({
    ...sample, ...context, target_role: "user", ...overrides[calls++],
  }));
  for (const _ of overrides) {
    const result = await scan(client, user("hello"));
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.match(result.content[0].text, /No usable verdict/);
  }
  assert.equal(calls, overrides.length);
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
    const result = await scan(client, { document: "private" });
    assert.ok(result.isError);
    assert.equal(result.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(result), /test-key|private/);
    assert.equal(sent, i + 1);
  }
});

test("stdio scan sends all three input types to one endpoint without echoing text", async t => {
  const client = clientForTest();
  // Replace fetch before the child loads the server. No traffic leaves the process.
  const stub = `
    globalThis.fetch = async (url, init) => {
      if (url !== "https://api.broompt.com/v1/scan" || init.headers.Authorization !== "Bearer fixture-only") {
        throw new Error("unexpected transport");
      }
      const { messages, document } = JSON.parse(init.body);
      const target = messages?.at(-1);
      if ((document ?? target?.content) !== "sample item") throw new Error("wrong item");
      return Response.json({
        request_id: "example_request_03", policy_revision: 1, enforcement: "monitor_only",
        labels: [], verdict: "clean", policy_response: { refusal_message: "private response" },
        ...(document ? { target_kind: "document" } : { target_role: target.role, tool_call_id: target.tool_call_id }),
        ...(target?.role === "user" && ${JSON.stringify(context)}),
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
  for (const input of [
    user("sample item"), tool("sample item"), { document: "sample item" },
    { messages: [{ role: "assistant", content: "earlier" }, ...user("sample item").messages] },
    { messages: [...user("earlier").messages, declareCalls("a"), ...tool("sample item", "a").messages] },
  ]) {
    const result = await scan(client, input);
    assert.equal(result.structuredContent?.verdict, "clean");
    assert.doesNotMatch(JSON.stringify(result), /sample item|earlier|private response|fixture-only|private-fixture/);
  }
});
