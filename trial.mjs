import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const send = process.argv.length === 3 && process.argv[2] === "--send-sample";
const client = new Client({ name: "broompt-trial", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
  env: { BROOMPT_API_KEY: send ? process.env.BROOMPT_API_KEY ?? "" : "" },
});
try {
  await client.connect(transport);
  const tool = send
    ? { name: "scan", arguments: { messages: [{ role: "user", content: "When does the parcel desk open?" }] } }
    : { name: "get_integration_guide", arguments: {} };
  const result = await client.callTool(tool);
  if (result.isError) {
    console.error(result.content[0].text);
    process.exitCode = 1;
  } else if (send) {
    const { verdict, request_id } = result.structuredContent;
    console.log(verdict, request_id);
    if (verdict !== "clean") process.exitCode = 2;
  } else {
    console.log(result.content[0].text);
  }
} finally {
  await client.close();
}
