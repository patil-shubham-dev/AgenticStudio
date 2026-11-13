// sanitize-check: verify event samples in poc-results.json carry no user-private
// content (titles, prompt text) before any commit. Prints each sample's sensitivity
// verdict + a trimmed preview (sample payloads belong to the PoC's own sessions or
// to the assistant's own generated text).
import { readFileSync } from "node:fs";
const samples = JSON.parse(readFileSync("poc-results.json", "utf8")).eventContract?.eventSamples ?? {};
const PRIV = /"title"\s*:\s*"(?!openclaude-poc)/;
for (const [k, v] of Object.entries(samples)) {
  const str = JSON.stringify(v);
  const flags = [];
  if (PRIV.test(str)) flags.push("TITLE");
  if (/payload"?\s*:/.test(str) && !/openclaude-poc|Reply with exactly|Count from 1 to 60/.test(str)) flags.push("PAYLOAD?");
  console.log(`${k} [${flags.length ? flags.join(",") : "clean"}]: ${str.slice(0, 200)}`);
}
