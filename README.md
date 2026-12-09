# @disify/mcp

The official [Disify](https://disify.com) MCP server. It lets an AI agent check email addresses and domains for disposable (temporary) providers, mail DNS and role or free-provider flags, through the Disify API. It runs locally over stdio.

Full guide: <https://docs.disify.com/guide/mcp.html>

Source: <https://github.com/citronkaste/disify-mcp>

## Tools

| Tool | Input | API call |
| --- | --- | --- |
| `check_email` | `email`; optional `features`, `block_privacy_relays` (paid) | `POST https://disify.com/api/email` |
| `check_domain` | `domain`; optional `features`, `block_privacy_relays` (paid) | `POST https://disify.com/api/domain` |

Both tools are read-only. Each returns the API's JSON as structured content and a short text summary. When no verdict can be produced (rate limit or quota, an invalid key, `503`, a timeout, a malformed response) the tool returns an error and never a clean result.

## Install

Node.js 18 or later. The API key is optional; without it the anonymous [rate limits](https://docs.disify.com/guide/rate-limits.html) apply.

Claude Desktop, Cursor and other clients that read a JSON config:

```json
{
  "mcpServers": {
    "disify": {
      "command": "npx",
      "args": ["-y", "@disify/mcp"],
      "env": { "DISIFY_API_KEY": "your-key-or-leave-this-out" }
    }
  }
}
```

Claude Code:

```bash
claude mcp add disify -- npx -y @disify/mcp
claude mcp add disify --env DISIFY_API_KEY=your-key -- npx -y @disify/mcp
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `DISIFY_API_KEY` | Optional. Sent as `X-Api-Key` to Disify only; never logged or returned. |
| `DISIFY_BASE_URL` | For testing only. Replaces `https://disify.com/api`. It must be HTTPS, or HTTP on `localhost`, `127.0.0.1` or `[::1]`. |

Diagnostics go to stderr; stdout carries the protocol.

The server sends `User-Agent: disify-mcp/<version> (client: <name>)` to the Disify API, where `<name>` is the name the AI client gives when it connects (for example `claude-code`), cleaned to letters, digits, `.`, `_` and `-`. It is only the application's name: no version, user or conversation data.

## Reading a result

`disposable` is the verdict, and a whitelist does not override it. `blocked: true` is a paid policy rejection. `dns_indeterminate` means DNS was inconclusive. A passing result does not prove that a mailbox exists. See [Integrate with an AI agent](https://docs.disify.com/guide/agents.html).

## Licence

MIT
