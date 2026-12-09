import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DisifyClient, VERSION, cleanClientName, parseBaseUrl } from "../src/client.js";
import { createServer } from "../src/server.js";

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

async function connect(respond, options = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  const server = createServer({ fetch, ...options });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls };
}

async function connectAs(clientInfo) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return json({ format: true, disposable: false, dns: true });
  };
  const server = createServer({ fetch });
  const client = new Client(clientInfo);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls };
}

const call = (client, name, args) => client.callTool({ name, arguments: args });
const text = (result) => result.content.map((c) => c.text).join("\n");

test("lists two read-only open-world tools", async () => {
  const { client } = await connect(() => json({}));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["check_domain", "check_email"]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.openWorldHint, true);
    assert.match(tool.description, /disposable is the disposable verdict/);
  }
});

test("check_email posts a form with the literal plus and no key when none is set", async () => {
  const { client, calls } = await connect(() => json({ format: true, disposable: false, dns: true, role: false }));
  const result = await call(client, "check_email", { email: "user+tag@gmail.com" });

  assert.notEqual(result.isError, true);
  assert.deepEqual(result.structuredContent, { format: true, disposable: false, dns: true, role: false });
  assert.match(result.content[0].text, /Disposable: no/);
  assert.match(result.content[0].text, /does not prove the mailbox exists/);
  const [{ url, init }] = calls;
  assert.equal(url, "https://disify.com/api/email");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.body.get("email"), "user+tag@gmail.com");
  assert.equal(init.body.toString(), "email=user%2Btag%40gmail.com");
  assert.equal("X-Api-Key" in init.headers, false);
  assert.match(init.headers["User-Agent"], /^disify-mcp\//);
});

test("the API key is sent as X-Api-Key only when configured", async () => {
  const { client, calls } = await connect(() => json({ format: true, disposable: false, dns: true }), { apiKey: "secret-key" });
  const result = await call(client, "check_domain", { domain: "example.com" });
  assert.equal(calls[0].url, "https://disify.com/api/domain");
  assert.equal(calls[0].init.headers["X-Api-Key"], "secret-key");
  assert.equal(calls[0].init.body.get("domain"), "example.com");
  assert.doesNotMatch(JSON.stringify(result), /secret-key/);
});

test("premium options are forwarded", async () => {
  const { client, calls } = await connect(() => json({ format: true, disposable: false, dns: true, blocked: false }));
  await call(client, "check_email", { email: "a@b.test", features: ["spf", "dmarc"], block_privacy_relays: false });
  assert.equal(calls[0].init.body.get("features"), "spf,dmarc");
  assert.equal(calls[0].init.body.get("block_privacy_relays"), "false");
});

test("a disposable address stays disposable when whitelisted", async () => {
  const { client } = await connect(() => json({ format: true, disposable: true, dns: true, whitelist: true }));
  const result = await call(client, "check_email", { email: "x@mailinator.example" });
  assert.notEqual(result.isError, true);
  assert.match(result.content[0].text, /Disposable: yes/);
  assert.match(result.content[0].text, /whitelist does not override/);
});

test("invalid format is a result, not an error", async () => {
  const { client } = await connect(() => json({ format: false }));
  const result = await call(client, "check_email", { email: "nope" });
  assert.notEqual(result.isError, true);
  assert.match(result.content[0].text, /Invalid format/);
});

test("dns_indeterminate and blocked are explained", async () => {
  const { client } = await connect(() =>
    json({ format: true, disposable: false, dns: false, signals: ["dns_indeterminate"], blocked: true }));
  const result = await call(client, "check_email", { email: "a@b.test" });
  assert.match(result.content[0].text, /inconclusive/);
  assert.match(result.content[0].text, /Blocked: yes/);
});

test("a requested relay policy with an undecided result is an error", async () => {
  const { client } = await connect(() => json({ format: true, disposable: false, dns: true, blocked: null }));
  const result = await call(client, "check_email", { email: "a@b.test", block_privacy_relays: true });
  assert.equal(result.isError, true);
  assert.match(text(result), /unavailable/);
});

const failures = [
  ["429 per minute", () => json({ error: "Rate limit exceeded", retry_after: 60 }, 429), /rate limit.*retry after 60 seconds/i],
  ["429 header only", () => json({ error: "Rate limit exceeded" }, 429, { "retry-after": "30" }), /retry after 30 seconds/],
  ["429 quota", () => json({ error: "Free daily validation quota exceeded", reset_at: "2030-01-01T00:00:00Z" }, 429), /resets at 2030-01-01T00:00:00Z/],
  ["401", () => json({ error: "Invalid API key" }, 401), /rejected the API key/],
  ["403", () => json({ error: "Access denied" }, 403), /denied access/],
  ["503", () => json({ error: "Service temporarily unavailable", retry_after: 60 }, 503), /temporarily unavailable.*retry after 60/],
  ["500 with HTML", () => new Response("<html>oops</html>", { status: 500 }), /HTTP 500/],
  ["invalid JSON", () => new Response("not json", { status: 200 }), /not valid JSON/],
  ["JSON array", () => json([]), /not a JSON object/],
  ["missing disposable", () => json({ format: true, dns: true }), /missing disposable/],
  ["missing format", () => json({ disposable: false }), /missing format/],
  ["wrong blocked type", () => json({ format: true, disposable: false, dns: true, blocked: "no" }), /blocked has the wrong type/],
  ["network error", () => { throw new TypeError("fetch failed"); }, /Could not reach Disify/],
  ["timeout", () => { throw new DOMException("timed out", "TimeoutError"); }, /did not answer within/],
];

for (const [name, respond, expected] of failures) {
  test(`${name} comes back as a tool error without a verdict`, async () => {
    const { client } = await connect(respond, { apiKey: "secret-key" });
    for (const [tool, args] of [["check_email", { email: "a@b.test" }], ["check_domain", { domain: "b.test" }]]) {
      const result = await call(client, tool, args);
      assert.equal(result.isError, true, `${tool}: ${name}`);
      assert.match(text(result), expected);
      assert.equal(result.structuredContent, undefined);
      assert.doesNotMatch(text(result), /secret-key/);
    }
  });
}

test("a real timeout aborts the request", async () => {
  const client = new DisifyClient({
    timeoutMs: 20,
    fetch: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))),
  });
  await assert.rejects(client.domain("b.test"), /did not answer within 0.02 seconds/);
});

test("the base URL override accepts HTTPS and loopback HTTP only", () => {
  assert.equal(parseBaseUrl("https://example.test/api/"), "https://example.test/api");
  assert.equal(parseBaseUrl("http://127.0.0.1:8080/api"), "http://127.0.0.1:8080/api");
  assert.equal(parseBaseUrl("http://localhost:1/api"), "http://localhost:1/api");
  for (const bad of ["http://example.test/api", "ftp://localhost/api", "https://user:pw@example.test/", "https://example.test/?a=1", "nonsense"]) {
    assert.throws(() => parseBaseUrl(bad), bad);
  }
});

test("the User-Agent carries the client's name after initialize", async () => {
  const { client, calls } = await connectAs({ name: "claude-code", version: "9.9.9" });
  await call(client, "check_domain", { domain: "example.com" });
  assert.equal(calls[0].init.headers["User-Agent"], `disify-mcp/${VERSION} (client: claude-code)`);
});

test("a hostile client name is cleaned and capped before it reaches the User-Agent", async () => {
  const hostile = `Evil Client) \u00e9\u4e2d\r\nX-Injected: 1 ${"a".repeat(80)}`;
  const { client, calls } = await connectAs({ name: hostile, version: "1" });
  await call(client, "check_domain", { domain: "example.com" });
  const ua = calls[0].init.headers["User-Agent"];
  const match = ua.match(/^disify-mcp\/[0-9.]+ \(client: ([A-Za-z0-9._-]{1,40})\)$/);
  assert.ok(match, ua);
  assert.ok(match[1].startsWith("Evil-Client-"), ua);
});

test("a client name with nothing usable leaves the User-Agent bare", async () => {
  const { client, calls } = await connectAs({ name: " \u4e2d\u6587 ", version: "1" });
  await call(client, "check_domain", { domain: "example.com" });
  assert.equal(calls[0].init.headers["User-Agent"], `disify-mcp/${VERSION}`);
});

test("without client info the User-Agent has no client part", async () => {
  const client = new DisifyClient({ fetch: async (url, init) => ((client.seen = init), json({ format: true, disposable: false, dns: true })) });
  await client.domain("example.com");
  assert.equal(client.seen.headers["User-Agent"], `disify-mcp/${VERSION}`);
  assert.equal(cleanClientName(undefined), "");
  assert.equal(cleanClientName("a".repeat(60)).length, 40);
});
