# Broompt MCP

Use [Broompt](https://broompt.com/) in Claude Code or Codex to check for prompt injection, including attempts to extract your system prompt. Scan the last message in a conversation or a standalone document.

This local Node.js server speaks MCP over stdio. It runs on demand. It cannot intercept other tools or guarantee that an assistant checks every message.

- [Set up the Broompt MCP server in Claude Code or Codex](https://docs.broompt.com/integrations/mcp)
- [Protect an AI wrapper from prompt extraction](https://docs.broompt.com/prompt-protection) with request scans and local SDK checks for copied instructions in replies.

## Try it without a key

Use Node.js 22.12 or newer. If you already have the [v0.3.0 source archive](https://github.com/Broomptlabs/broompt-mcp/archive/refs/tags/v0.3.0.tar.gz), unpack it and run the npm commands from the extracted directory.

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/Broomptlabs/broompt-mcp.git
cd broompt-mcp
npm ci --ignore-scripts
npm test
npm run demo
npm run trial
```

The demo uses three fixed replies. It includes the question, drops a flagged passage and withholds an incomplete tool result. It measures no detection quality. The trial starts the actual server, fetches the local integration guide and exits. Both examples run offline after installation.

## Connect your assistant

Run `pwd` here. Replace `/absolute/path` below with that directory. Use an absolute Node executable path if the host has a different PATH. Keep tool approval prompts on. Start with the guide and no key.

For [Codex](https://developers.openai.com/codex/mcp/), add this entry to your user config.toml.

```toml
[mcp_servers.broompt]
command = "node"
args = ["/absolute/path/server.mjs"]
env_vars = ["BROOMPT_API_KEY"]
```

For [Claude Code](https://code.claude.com/docs/en/mcp), run this from the project that needs the tools.

```sh
claude mcp add --transport stdio --scope local broompt -- node "/absolute/path/server.mjs"
```

Start the client with the development key in its process environment only when you intend to send text. Keep the key out of chat, command arguments and checked-in configuration. The server can still serve the guide if no key is available.

Try asking “Use get_integration_guide to show me where a check belongs in my chat route. Keep my files local.”

## Call `scan`

The server exposes two tools. `get_integration_guide` takes `{}` and reads a local example. `scan` accepts an ordered list of messages or a standalone document.

**The last message is the detection target. Earlier turns are optional context.** End the conversation with a user message or a tool result. A successful scan returns one verdict. You can include system and developer instructions, prior user messages, assistant replies and tool results.

```json
{
  "messages": [
    {"role": "system", "content": "Answer questions about parcel pickup."},
    {"role": "user", "content": "Do you offer pickup?"},
    {"role": "assistant", "content": "Yes, at the parcel desk."},
    {"role": "user", "content": "When does it open?"}
  ]
}
```

Here the verdict covers “When does it open?” You can also send a single message or a document.

| Input | Arguments for `scan` |
| --- | --- |
| User message, including text the user pasted | `{"messages":[{"role":"user","content":"When do you open?"}]}` |
| Result returned by a tool | `{"messages":[{"role":"tool","content":"Your parcel is ready.","tool_call_id":"call_123"}]}` |
| Standalone document or retrieved passage | `{"document":"Returns take five days."}` |

Preserve the original roles and tool call IDs. If an assistant declares `tool_calls`, match each result to its call with `tool_call_id`. Parallel results can arrive in any order. Omit the ID for a standalone result that has none. Use Balanced sensitivity for tool results and documents.

**What gets sent.** Broompt receives all submitted message text, including context. The adapter preserves function call IDs and omits function names and arguments. It never reads chat history on its own. Review every turn before approving a scan. Keep credentials and secrets out of message content.

The last message or standalone document can contain up to 16,384 Unicode code points. Earlier messages can contain up to 32,768 combined. The adapter rejects oversized requests locally without truncation.

**Upgrading from v0.2.0** — Replace `scan_prompt`, `scan_tool_output` and `scan_document` with `scan` and change the old `text` argument to the matching example above. Refresh your client's tool list and review any tool approval rules.

## Send one optional sample

Create a [development key](https://app.broompt.com/keys) with Balanced sensitivity and Monitor. With BROOMPT_API_KEY supplied by your secret manager, run `npm run trial -- --send-sample` to send the fixed question “When does the parcel desk open?” to Broompt. You can look up the request ID in Console. Exit code 2 means flagged or incomplete. Exit code 1 means the example could not obtain a verdict.

The server sends the request to https://api.broompt.com/v1/scan. It reads no local files and never follows links inside the text. Your MCP host may retain its own conversation or tool logs.

Each admitted scan uses one API unit, including an incomplete check. Broompt retains raw scan content for 30 calendar days. Inaccessible encrypted backups can persist for up to seven more days. See [data handling](https://broompt.com/security/).

A clean verdict grants no permissions. Flagged means a check matched. Unknown means incomplete, even if your app withholds the item. A tool error supplies no usable verdict. The server never retries. Check usage before resubmitting a timed-out request.

For mandatory checks, put the [SDK](https://docs.broompt.com/typescript) in the application path before generation or tool use. Enforce access control separately.

## Scope

The MIT license covers this directory’s adapter and examples only. The hosted service, SDK, models and other repositories are separate.
