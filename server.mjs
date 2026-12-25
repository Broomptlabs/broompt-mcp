import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./tools.mjs";

await createServer(process.env.FIREWALL_API_KEY).connect(new StdioServerTransport());
