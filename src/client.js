// Minimal Disify API client for the MCP server. It posts form-encoded requests,
// so addresses stay out of URLs and literal + characters survive.

export const VERSION = "0.1.1";
export const DEFAULT_BASE_URL = "https://disify.com/api";
export const DEFAULT_TIMEOUT_MS = 10000;
export const FEATURES = ["spf", "dkim", "dmarc", "domain_age", "inbox_provider", "deliverability"];

/** A check that did not produce a verdict. The message is safe to show to the model. */
export class CheckUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "CheckUnavailableError";
  }
}

/**
 * Accept the production URL or any HTTPS URL, and plain HTTP only on a loopback
 * host. The override exists for tests; it must never send a key in clear text.
 */
export function parseBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DISIFY_BASE_URL is not a valid URL");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("DISIFY_BASE_URL must use https, or http on a loopback host");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("DISIFY_BASE_URL must not contain credentials, a query or a fragment");
  }
  return url.href.replace(/\/$/, "");
}

/**
 * The connecting AI client's name for the User-Agent: ASCII letters, digits and
 * . _ - only, at most 40 characters, nothing when empty. The name is client
 * supplied, so it is cleaned before it leaves the machine.
 */
export function cleanClientName(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

function plainText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").slice(0, 200) : undefined;
}

function when(body, response) {
  const parts = [];
  const retry = Number(body?.retry_after ?? response.headers.get("retry-after"));
  if (Number.isFinite(retry) && retry > 0) parts.push(`retry after ${Math.ceil(retry)} seconds`);
  const reset = plainText(body?.reset_at);
  if (reset) parts.push(`quota resets at ${reset}`);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

async function failure(response) {
  // Error bodies can be JSON, HTML or empty.
  const body = await response.json().catch(() => null);
  const message = plainText(body && typeof body === "object" ? body.error ?? body.message : undefined);
  const detail = message ? `: ${message}` : "";
  const status = response.status;
  if (status === 429) {
    return new CheckUnavailableError(`Disify rate limit or quota reached${detail}${when(body, response)}. No verdict was produced; do not treat the input as safe.`);
  }
  if (status === 401) {
    return new CheckUnavailableError(`Disify rejected the API key (HTTP 401)${detail}. Fix DISIFY_API_KEY or remove it; retrying will not help.`);
  }
  if (status === 403) {
    return new CheckUnavailableError(`Disify denied access (HTTP 403)${detail}. This needs account or plan attention; retrying will not help.`);
  }
  if (status === 503) {
    return new CheckUnavailableError(`Disify is temporarily unavailable (HTTP 503)${detail}${when(body, response)}. No verdict was produced; do not treat the input as safe.`);
  }
  return new CheckUnavailableError(`Disify returned HTTP ${status}${detail}. No verdict was produced; do not treat the input as safe.`);
}

export class DisifyClient {
  /**
   * @param {{apiKey?: string, baseUrl?: string, timeoutMs?: number, fetch?: typeof fetch, clientName?: () => string | undefined}} options
   */
  constructor(options = {}) {
    this.apiKey = options.apiKey || undefined;
    this.baseUrl = options.baseUrl ? parseBaseUrl(options.baseUrl) : DEFAULT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.clientName = options.clientName ?? (() => undefined);
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  /** POST /email */
  email(email, options) {
    return this.#post("/email", { email }, options);
  }

  /** POST /domain */
  domain(domain, options) {
    return this.#post("/domain", { domain }, options);
  }

  /** disify-mcp/<version>, plus " (client: <name>)" once the AI client has introduced itself. */
  #userAgent() {
    const name = cleanClientName(this.clientName());
    return name ? `disify-mcp/${VERSION} (client: ${name})` : `disify-mcp/${VERSION}`;
  }

  async #post(path, fields, { features, blockPrivacyRelays } = {}) {
    const body = new URLSearchParams(fields);
    if (features?.length) body.set("features", features.join(","));
    if (blockPrivacyRelays !== undefined) body.set("block_privacy_relays", String(blockPrivacyRelays));

    const headers = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": this.#userAgent(),
    };
    if (this.apiKey) headers["X-Api-Key"] = this.apiKey;

    let response;
    try {
      // Redirects are refused so the API key is never forwarded to another host.
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new CheckUnavailableError(`Disify did not answer within ${this.timeoutMs / 1000} seconds. No verdict was produced; do not treat the input as safe.`);
      }
      throw new CheckUnavailableError("Could not reach Disify (network error or refused redirect). No verdict was produced; do not treat the input as safe.");
    }

    if (!response.ok) throw await failure(response);

    let result;
    try {
      result = await response.json();
    } catch {
      throw new CheckUnavailableError("Disify returned a response that is not valid JSON. No verdict was produced; do not treat the input as safe.");
    }
    return result;
  }
}
