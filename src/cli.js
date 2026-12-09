#!/usr/bin/env node
// stdout carries the MCP protocol, so diagnostics go to stderr only.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

try {
  const server = createServer({
    apiKey: process.env.DISIFY_API_KEY,
    // Test override: HTTPS, or HTTP on a loopback host only.
    baseUrl: process.env.DISIFY_BASE_URL || undefined,
  });
  await server.connect(new StdioServerTransport());
  process.stderr.write("disify-mcp: ready on stdio\n");
} catch (error) {
  process.stderr.write(`disify-mcp: ${error instanceof Error ? error.message : "failed to start"}\n`);
  process.exit(1);
}
