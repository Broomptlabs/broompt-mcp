import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const endpoint = "https://api.broompt.com/v1/scan";
const kinds = {
  scan_prompt: ["user", "one end-user message"],
  scan_tool_output: ["tool", "one standalone tool result"],
  scan_document: ["document", "one extracted document or retrieval passage"],
};
const guide = `Use synthetic samples first. Keep your development key in FIREWALL_API_KEY on the server.
Install with npm install https://broompt.com/sdk/broompt-sdk-0.1.0-beta.1.tgz
In a Node.js 22+ ES module:

import { createFirewall } from "@broompt/sdk";
const firewall = createFirewall({
  baseUrl: "https://api.broompt.com",
  apiKey: process.env.FIREWALL_API_KEY,
});
const result = await firewall.scan({
  messages: [{ role: "user", content: "When do you open?" }],
});
console.log(result.verdict, result.request_id);

For a retrieved passage, pass { document: passage } instead. For a standalone tool output, pass
{ messages: [{ role: "tool", content: output }] }. Use Balanced for external content.
Keep system instructions and provider credentials outside the scan. Each admitted item uses one API unit.
Only the last message is scored. The full supplied text goes to Broompt and expires after 30 calendar days.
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
const textSchema = z.strictObject({
  text: z.string().min(1).refine(s => s.isWellFormed() && [...s].length <= 16384,
    "Provide one valid Unicode string of at most 16,384 code points."),
});
const error = text => ({ isError: true, content: [{ type: "text", text }] });

async function scan(key, request, kind, text, signal) {
  if (!key || !/^\S+$/.test(key)) return error("Set FIREWALL_API_KEY on the MCP server. No scan sent.");
  const body = kind === "document" ? { document: text } : { messages: [{ role: kind, content: text }] };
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
      ? raw.target_kind === kind && raw.target_role === undefined
      : raw.target_role === kind && raw.target_kind === undefined && raw.tool_call_id === undefined;
    if (!targetMatches || new Set(result.labels).size !== result.labels.length ||
        (result.verdict === "clean" && result.labels.length) ||
        (result.verdict === "flagged" && !result.labels.length) ||
        (kind === "user" && (!z.uuid().safeParse(raw.correlation_id).success ||
          typeof raw.enforcement_context !== "string" || raw.enforcement_context.length < 16))) {
      return error("Unexpected scan result. No usable verdict.");
    }
    return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch {
    return error("Scan failed or response invalid. No verdict. Check usage before retrying.");
  }
}

export function createServer(key, request = fetch) {
  const server = new McpServer({ name: "broompt", version: "0.1.0" });
  server.registerTool("get_integration_guide", {
    description: "Read a local Node.js integration example. No credentials or network needed.",
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ({ content: [{ type: "text", text: guide }] }));
  for (const [name, [kind, item]] of Object.entries(kinds)) {
    server.registerTool(name, {
      description: "Check " + item + " for prompt injection. Only send text approved for disclosure to Broompt. " +
        "No secrets. Admitted scans consume quota and raw text expires after 30 calendar days. " +
        "Reports a verdict only. Unknown means incomplete. A clean result does not authorize an action.",
      inputSchema: textSchema, outputSchema: resultSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, ({ text }, { signal }) => scan(key, request, kind, text, signal));
  }
  return server;
}
