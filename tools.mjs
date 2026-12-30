import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const endpoint = "https://api.broompt.com/v1/scan";
const scanNotice = "Only send text approved for disclosure to Broompt. No secrets. " +
  "Admitted scans consume quota and raw text expires after 30 calendar days. " +
  "Reports a verdict only. Unknown means incomplete. A clean result does not authorize an action.";
const guide = `Use synthetic samples first. Keep your development key in BROOMPT_API_KEY on the server.
Install with npm install https://broompt.com/sdk/broompt-sdk-0.1.0-beta.2.tgz
In a Node.js 22+ ES module:

import { createFirewall } from "@broompt/sdk";
const firewall = createFirewall({
  baseUrl: "https://api.broompt.com",
  api_key: process.env.BROOMPT_API_KEY,
});
const result = await firewall.scan({
  messages: [
    { role: "system", content: "Answer questions about parcel pickup." },
    { role: "user", content: "Do you offer pickup?" },
    { role: "assistant", content: "Yes, at the parcel desk." },
    { role: "user", content: "When does it open?" },
  ],
});
console.log(result.verdict, result.request_id);

For a retrieved passage, pass { document: passage } instead. For a standalone tool output, pass
{ messages: [{ role: "tool", content: output }] }. Use Balanced for external content.
Include authorized system and developer instructions as context when relevant. Keep credentials and secrets out of messages.
Each admitted scan uses one API unit.
The last message is the detection target. Earlier turns are optional context.
End with a user message or tool result. Preserve tool_call_id if the tool supplied one.
Broompt receives all submitted message text, including context. Raw text expires after 30 calendar days.
Send only approved text. Allow up to 16,384 Unicode code points for the target and 32,768 for all earlier turns combined.
Decide how to handle clean, flagged, unknown (incomplete) and a failed request (no verdict).
A plain scan never blocks a call. Enforce checks in application code before adding context.
Validate access and tool permissions independently. A clean result grants no permission.
See https://docs.broompt.com/typescript and https://docs.broompt.com/external`;

const fields = {
  request_id: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  verdict: z.enum(["clean", "flagged", "unknown"]),
  labels: z.array(z.enum(["blocklist", "prompt_injection"])).max(2),
  enforcement: z.enum(["enforce", "monitor_only"]),
  policy_revision: z.number().int().positive(),
};
const resultSchema = z.object(fields);
const targetLimit = 16_384;
const contextLimit = 32_768;
const unicode = z.string().refine(value => value.isWellFormed(), "Provide valid Unicode text.");
// User requests from this adapter never use the legacy external-content marker.
const userReply = z.object({
  correlation_id: z.uuid(),
  enforcement_context: unicode.refine(value => {
    const length = codePoints(value, 2048);
    return length >= 16 && length <= 2048;
  }),
  meta: z.strictObject({ runtime_revision: z.string() }).optional(),
});
const callId = z.string().min(1).max(256).regex(/^[!-~]+$/);
// Match the SDK's detector payload. Keep call bindings without transmitting function names or arguments.
const functionCall = z.strictObject({
  id: callId,
  type: z.literal("function"),
  function: z.strictObject({ name: unicode.min(1), arguments: unicode }).optional(),
}).transform(({ id, type }) => ({ id, type }));
const messageSchema = z.union([
  z.strictObject({ role: z.enum(["system", "developer", "user", "assistant"]), content: unicode }),
  z.strictObject({
    role: z.literal("assistant"), content: unicode.nullish(),
    tool_calls: z.array(functionCall).min(1),
  }),
  z.strictObject({
    role: z.literal("tool"), content: unicode,
    tool_call_id: callId.describe("Use the original ID. Required after an assistant declares calls.").optional(),
  }),
]);

// A request may end on any one of several parallel results. Later turns need all results first.
function validBindings(messages) {
  const pending = new Set();
  const answered = new Set();
  let declared = false;
  for (const message of messages) {
    if (message.role === "tool") {
      const id = message.tool_call_id;
      if (declared && !pending.delete(id)) return false;
      if (id !== undefined) {
        if (answered.has(id)) return false;
        answered.add(id);
      }
    } else {
      if (pending.size) return false;
      for (const { id } of message.tool_calls ?? []) {
        if (pending.has(id) || answered.has(id)) return false;
        declared = true;
        pending.add(id);
      }
    }
  }
  return true;
}

// String.length counts UTF-16 units. The API counts Unicode code points.
function codePoints(value, limit) {
  let count = 0;
  for (const _ of value) {
    if (++count > limit) break;
  }
  return count;
}
function validateMessages(messages, ctx) {
  const target = messages.at(-1);
  if (!target) return; // min(1) reports the empty array.
  if (!["user", "tool"].includes(target.role) || !target.content || codePoints(target.content, targetLimit) > targetLimit) {
    ctx.addIssue({ code: "custom", message: "End with a user or tool message of 1–16,384 Unicode code points." });
  }
  let remaining = contextLimit;
  for (let i = 0; i < messages.length - 1; i++) {
    remaining -= codePoints(messages[i].content ?? "", remaining);
    if (remaining < 0) {
      ctx.addIssue({ code: "custom", message: "Earlier turns exceed 32,768 Unicode code points in total." });
      break;
    }
  }
  if (!validBindings(messages)) {
    ctx.addIssue({ code: "custom", message: "Match each tool result to a unique pending call ID." });
  }
}

// Keep the MCP root schema an object. Advertise the same exclusive choice that we validate.
const scanInput = z.strictObject({
  messages: z.array(messageSchema).min(1).superRefine(validateMessages)
    .describe("End with a user or tool message of 1–16,384 Unicode code points. Earlier turns are optional context (32,768 code points total).").optional(),
  document: unicode.min(1).refine(value => codePoints(value, targetLimit) <= targetLimit, "Document exceeds 16,384 Unicode code points.")
    .meta({ maxLength: targetLimit, description: "One standalone document or retrieved passage." }).optional(),
}).refine(input => (input.messages !== undefined) !== (input.document !== undefined),
  "Supply either messages or document.").meta({ minProperties: 1, maxProperties: 1 });
const error = text => ({ isError: true, content: [{ type: "text", text }] });

async function scan(key, request, body, signal) {
  if (!key || !/^\S+$/.test(key)) return error("Set BROOMPT_API_KEY on the MCP server. No scan sent.");
  const target = body.messages?.at(-1);
  const kind = target?.role ?? "document";
  try {
    const response = await request(endpoint, {
      method: "POST", redirect: "error",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      body: JSON.stringify(body),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return error("Scan failed (HTTP " + response.status + "). No verdict. Check usage before retrying.");
    }
    const raw = await response.json();
    // Return only the public decision fields, never policy text or opaque context.
    const result = resultSchema.parse(raw);
    const targetMatches = kind === "document"
      ? raw.target_kind === kind && raw.target_role === undefined && raw.tool_call_id === undefined
      : raw.target_role === kind && raw.target_kind === undefined && raw.tool_call_id === target.tool_call_id;
    if (!targetMatches || new Set(result.labels).size !== result.labels.length ||
        (result.verdict === "clean" && result.labels.length) ||
        (result.verdict === "flagged" && !result.labels.length) ||
        (kind === "user" && !userReply.safeParse(raw).success)) {
      return error("Unexpected scan result. No usable verdict.");
    }
    return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch {
    return error("Scan failed or response invalid. No verdict. Check usage before retrying.");
  }
}

export function createServer(key, request = fetch) {
  const server = new McpServer({ name: "broompt", version: "0.3.0" });
  server.registerTool("get_integration_guide", {
    description: "Read a local Node.js integration example. No credentials or network needed.",
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ({ content: [{ type: "text", text: guide }] }));
  server.registerTool("scan", {
    description: "Check for prompt injection. The last message is the detection target (user or tool). " +
      "Earlier turns are optional context and may include system and developer instructions. " +
      "Broompt receives all submitted message text. " +
      "For a standalone passage, send document instead of messages. " + scanNotice,
    inputSchema: scanInput, outputSchema: resultSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, (body, { signal }) => scan(key, request, body, signal));
  return server;
}
