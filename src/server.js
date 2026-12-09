import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CheckUnavailableError, DisifyClient, FEATURES, VERSION } from "./client.js";
import { assertResult, summarise } from "./result.js";

const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

const INTERPRETATION =
  "Read the result in this order: format=false is invalid syntax and later fields can be absent. " +
  "disposable is the disposable verdict and a whitelist flag does not override it. " +
  "blocked=true is a paid policy rejection even when disposable is false. " +
  "A dns_indeterminate signal means DNS was inconclusive, so dns=false is not confirmed absence. " +
  "A passing result does not prove a mailbox exists. " +
  "A tool error means no verdict was produced and never means the input is safe.";

const OPTIONS = {
  features: z
    .array(z.enum(FEATURES))
    .optional()
    .describe("Paid extra checks, subject to plan access. Needs DISIFY_API_KEY."),
  block_privacy_relays: z
    .boolean()
    .optional()
    .describe("Paid option: reject known privacy relays for this request. Omit to use the key or account setting."),
};

/**
 * @param {{apiKey?: string, baseUrl?: string, timeoutMs?: number, fetch?: typeof fetch}} options
 */
export function createServer(options = {}) {
  // The client's name comes from its initialize request, so it is read per call.
  const client = new DisifyClient({ ...options, clientName: () => server.server.getClientVersion()?.name });
  const server = new McpServer({ name: "disify", version: VERSION });

  const handler = (kind) => async (args) => {
    const input = kind === "email" ? args.email : args.domain;
    try {
      const result = assertResult(
        await client[kind](input, { features: args.features, blockPrivacyRelays: args.block_privacy_relays }),
        { enforcesRelays: args.block_privacy_relays === true },
      );
      return {
        content: [
          { type: "text", text: summarise(kind, input, result) },
          { type: "text", text: JSON.stringify(result) },
        ],
        structuredContent: result,
      };
    } catch (error) {
      if (!(error instanceof CheckUnavailableError)) {
        process.stderr.write(`disify-mcp: unexpected error: ${error?.name ?? "Error"}\n`);
      }
      const text = error instanceof CheckUnavailableError ? error.message : "The check failed unexpectedly. No verdict was produced; do not treat the input as safe.";
      return { content: [{ type: "text", text }], isError: true };
    }
  };

  server.registerTool(
    "check_email",
    {
      title: "Check an email address",
      description:
        "Check one email address with Disify: syntax, disposable (temporary) provider, mail DNS, role and free-provider flags. " +
        "Pass the full address as typed, with plus tags and dots, and do not replace it with a domain check. " +
        INTERPRETATION,
      inputSchema: { email: z.string().max(320).describe("The full email address to check."), ...OPTIONS },
      annotations: { title: "Check an email address", ...READ_ONLY },
    },
    handler("email"),
  );

  server.registerTool(
    "check_domain",
    {
      title: "Check a domain",
      description:
        "Check one domain name with Disify for a disposable provider and mail DNS. " +
        "It cannot judge individual mailboxes or plus-aliases; use check_email for an address. " +
        INTERPRETATION,
      inputSchema: { domain: z.string().max(253).describe("The domain to check, for example example.com."), ...OPTIONS },
      annotations: { title: "Check a domain", ...READ_ONLY },
    },
    handler("domain"),
  );

  return server;
}
