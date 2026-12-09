// Turns an API result into a model-facing summary, following docs-v2/guide/agents.md.

import { CheckUnavailableError } from "./client.js";

const malformed = (what) =>
  new CheckUnavailableError(`Disify returned an unexpected response (${what}). No verdict was produced; do not treat the input as safe.`);

/**
 * Validate the decision fields of an API result. A missing or mistyped field in
 * a valid-format response is an unavailable check, never a negative verdict.
 */
export function assertResult(result, { enforcesRelays = false } = {}) {
  if (result === null || typeof result !== "object" || Array.isArray(result)) throw malformed("not a JSON object");
  if (typeof result.format !== "boolean") throw malformed("missing format");
  if (!result.format) return result;
  if (typeof result.disposable !== "boolean") throw malformed("missing disposable");
  if (typeof result.dns !== "boolean") throw malformed("missing dns");
  if ("blocked" in result && result.blocked !== null && typeof result.blocked !== "boolean") throw malformed("blocked has the wrong type");
  if (enforcesRelays && typeof result.blocked !== "boolean") {
    throw new CheckUnavailableError("The privacy relay decision (blocked) is unavailable for this check. Treat the check as unavailable, not as safe.");
  }
  return result;
}

/** One short paragraph per check. `kind` is "email" or "domain". */
export function summarise(kind, input, result) {
  if (!result.format) {
    return `Invalid format: "${input}" is not a valid ${kind === "email" ? "email address" : "domain"}. No other checks ran; ask for a corrected value.`;
  }
  const lines = [];
  if (result.disposable) {
    lines.push(`Disposable: yes. ${kind === "email" ? "The address" : "The domain"} belongs to a disposable provider.${result.whitelist ? " It is also whitelisted, but the whitelist does not override this verdict." : ""}`);
  } else {
    lines.push("Disposable: no.");
  }
  const signals = Array.isArray(result.signals) ? result.signals : [];
  if (signals.includes("dns_indeterminate")) {
    lines.push("DNS: inconclusive (dns_indeterminate). dns=false does not confirm that mail servers are absent; retry later if DNS matters.");
  } else {
    lines.push(result.dns ? "DNS: mail servers found." : "DNS: no usable mail DNS found.");
  }
  if (result.blocked === true) lines.push("Blocked: yes. The paid privacy relay policy rejects this address, whatever the disposable verdict.");
  if (result.blocked === false) lines.push("Blocked: no.");
  if (result.blocked === null) lines.push("Blocked: undecided (null). If you rely on relay rejection, treat this check as unavailable, not as safe.");
  if (typeof result.typo_suggestion === "string") lines.push(`Possible typo, did you mean ${result.typo_suggestion}?`);
  const pending = result.temporarily_unavailable_features;
  if (Array.isArray(pending) && pending.length) lines.push(`Temporarily unavailable, retry later: ${pending.join(", ")}.`);
  if (Array.isArray(result.requires_upgrade) && result.requires_upgrade.length) lines.push(`Needs a paid plan: ${result.requires_upgrade.join(", ")}.`);
  if (!result.disposable && result.dns) {
    lines.push(kind === "email"
      ? "This does not prove the mailbox exists, belongs to the user or can receive mail."
      : "A domain check does not evaluate individual mailboxes or plus-aliases.");
  }
  return lines.join("\n");
}
