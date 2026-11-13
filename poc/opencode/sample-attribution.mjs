// sample-attribution: for each event sample, print ONLY structural attribution —
// event type, data.sessionID (or inbox/ref ids), location.directory, and whether
// a data.delta/payload text field exists (yes/no + length). NEVER prints delta text.
import { readFileSync } from "node:fs";
const samples = JSON.parse(readFileSync("poc-results.json", "utf8")).eventContract?.eventSamples ?? {};
for (const [k, raw] of Object.entries(samples)) {
  const str = typeof raw === "string" ? raw : JSON.stringify(raw);
  const sid = (str.match(/"sessionID":"([^"]+)"/) || [])[1] ?? (str.match(/"id":"(ses_[^"]+)"/) || [])[1] ?? "(none)";
  const dir = (str.match(/"directory":"([^"]+)"/) || [])[1] ?? "(none)";
  const dm = str.match(/"delta":"((?:[^"\\]|\\.)*)"/);
  const deltaLen = dm ? dm[1].length : -1;
  console.log(`${k} sid=${sid} dir=${dir} deltaLen=${deltaLen}`);
}
