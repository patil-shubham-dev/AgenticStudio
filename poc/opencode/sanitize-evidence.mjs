// sanitize-evidence: redact text-bearing fields from event samples that belong to
// sessions NOT created by the PoC (other conversations' streaming content). Keeps
// the structural shape (schema evidence) while removing content. Prints a summary.
import { readFileSync, writeFileSync } from "node:fs";
const FILE = "poc-results.json";
const results = JSON.parse(readFileSync(FILE, "utf8"));
const samples = results.eventContract?.eventSamples ?? {};
let redacted = 0;
for (const [k, raw] of Object.entries(samples)) {
  if (typeof raw !== "string") continue;
  // redact any delta/payload text content in samples (PoC sessions had no deltas —
  // every delta here came from other live sessions on the shared service)
  const cleaned = raw
    .replace(/"delta":"(?:[^"\\]|\\.)*"/g, () => { redacted++; return '"delta":"[redacted]"'; })
    .replace(/"text":"(?:[^"\\]|\\.)*"/g, () => { redacted++; return '"text":"[redacted]"'; });
  samples[k] = cleaned;
}
results.eventContract.eventSamples = samples;
results.sanitized = { at: new Date().toISOString(), redactedFields: redacted, note: "delta/text content redacted from event samples; structural shape preserved" };
writeFileSync(FILE, JSON.stringify(results, null, 2));
console.log(`redacted ${redacted} text field(s); wrote ${FILE}`);
