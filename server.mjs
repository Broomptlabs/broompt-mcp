import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./tools.mjs";

await createServer(process.env.BROOMPT_API_KEY).connect(new StdioServerTransport());
