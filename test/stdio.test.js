import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function withMock(handler, run) {
  const requests = [];
  const mock = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, key: req.headers["x-api-key"], body });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${mock.address().port}/api`, requests);
  } finally {
    await new Promise((resolve) => mock.close(resolve));
  }
}

function connect(baseUrl, env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    env: { PATH: process.env.PATH, DISIFY_BASE_URL: baseUrl, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-test", version: "0.0.0" });
  return { client, transport, ready: client.connect(transport) };
}

test("the built server answers over stdio against a mock API", async () => {
  await withMock(
    (req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ format: true, disposable: req.url.endsWith("/email"), dns: true }));
    },
    async (baseUrl, requests) => {
      const { client, ready } = connect(baseUrl, { DISIFY_API_KEY: "stdio-key" });
      await ready;
      try {
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((t) => t.name).sort(), ["check_domain", "check_email"]);

        const email = await client.callTool({ name: "check_email", arguments: { email: "a+b@mailinator.example" } });
        assert.equal(email.isError, undefined);
        assert.equal(email.structuredContent.disposable, true);
        const domain = await client.callTool({ name: "check_domain", arguments: { domain: "gmail.example" } });
        assert.equal(domain.structuredContent.disposable, false);

        assert.deepEqual(requests.map((r) => [r.method, r.url, r.key]), [
          ["POST", "/api/email", "stdio-key"],
          ["POST", "/api/domain", "stdio-key"],
        ]);
        assert.equal(requests[0].body, "email=a%2Bb%40mailinator.example");
      } finally {
        await client.close();
      }
    },
  );
});

test("a 503 from the API reaches the client as a tool error over stdio", async () => {
  await withMock(
    (req, res) => {
      res.statusCode = 503;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "Service temporarily unavailable", retry_after: 60 }));
    },
    async (baseUrl, requests) => {
      const { client, ready } = connect(baseUrl);
      await ready;
      try {
        const result = await client.callTool({ name: "check_email", arguments: { email: "a@b.test" } });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /temporarily unavailable/);
        assert.equal(requests[0].key, undefined);
      } finally {
        await client.close();
      }
    },
  );
});

test("an unsafe base URL stops the server with a message on stderr", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    env: { PATH: process.env.PATH, DISIFY_BASE_URL: "http://example.test/api" },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => (stderr += chunk));
  const client = new Client({ name: "stdio-test", version: "0.0.0" });
  await assert.rejects(client.connect(transport));
  assert.match(stderr, /must use https/);
});
