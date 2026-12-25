# Broompt MCP

Check a single prompt, retrieved passage or tool result from a coding assistant. This local Node.js server speaks MCP over stdio. It runs on demand. It cannot intercept other tools or guarantee that an assistant checks every message.

## Try it without a key

Use Node.js 22.12 or newer. If you downloaded the [source archive](https://github.com/Clairehou111/broompt-mcp/archive/refs/tags/v0.1.0.tar.gz), unpack it and skip the first two commands.

```sh
git clone --depth 1 --branch v0.1.0 https://github.com/Clairehou111/broompt-mcp.git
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
env_vars = ["FIREWALL_API_KEY"]
```

For [Claude Code](https://code.claude.com/docs/en/mcp), run this from the project that needs the tools.

```sh
claude mcp add --transport stdio --scope local broompt -- node "/absolute/path/server.mjs"
```

Start the client with the development key in its process environment only when you intend to send text. Keep the key out of chat, command arguments and checked-in configuration. The server can still serve the guide if no key is available.

Try asking “Use get_integration_guide to show me where a check belongs in my chat route. Keep my files local.”

| Tool | Argument | Network |
| --- | --- | --- |
| get_integration_guide | {} | None |
| scan_prompt | {"text":"When do you open?"} | One user scan |
| scan_document | {"text":"Returns take five days."} | One document scan |
| scan_tool_output | {"text":"Your parcel is ready."} | One standalone tool scan |

## Send one optional sample

Create a [development key](https://app.broompt.com/keys) with Balanced sensitivity and Monitor. With FIREWALL_API_KEY supplied by your secret manager, run `npm run trial -- --send-sample` to send the fixed question “When does the parcel desk open?” to Broompt. You can look up the request ID in Console. Exit code 2 means flagged or incomplete. Exit code 1 means the example could not obtain a verdict.

Only approve a scan after reviewing its text. The three scan tools send the supplied text to https://api.broompt.com/v1/scan. They read no local files and never follow links inside the text. Inputs over 16,384 Unicode code points fail locally. Use sample text and keep customer data, keys and private prompts out. Your MCP host may retain its own conversation or tool logs.

Each admitted scan uses one API unit, including an incomplete check. Broompt retains raw scan content for 30 calendar days. Inaccessible encrypted backups can persist for up to seven more days. See [data handling](https://broompt.com/security/).

A clean verdict grants no permissions. Flagged means a check matched. Unknown means incomplete, even if your app withholds the item. A tool error supplies no usable verdict. The server never retries. Check usage before resubmitting a timed-out request.

For mandatory checks, put the [SDK](https://docs.broompt.com/typescript) in the application path before generation or tool use. Enforce access control separately.

## Scope

The MIT license covers this directory’s adapter and examples only. The hosted service, SDK, models and other repositories are separate.
