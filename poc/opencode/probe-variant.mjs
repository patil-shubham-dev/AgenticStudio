/**
 * Variant hypothesis test: the current conversation runs glm-5.3-flash-free
 * variant "max" and generates fine, while every NEW request (default variant)
 * 429s. Test whether variant "max" is a different, open quota pool.
 * Calls are tiny; capped attempts; no sessions created here.
 */
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const unwrap = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && "data" in r && r.data !== undefined && !("id" in r) ? r.data : r;

const reg = JSON.parse(readFileSync(path.join(os.homedir(), ".local", "state", "opencode", "service.json"), "utf8"));
const client = OpenCode.make({
  baseUrl: reg.url,
  headers: Service.headers({ url: reg.url, auth: reg.password === undefined ? undefined : { type: "basic", username: "opencode", password: reg.password } }),
});

// usage limits + glm variants from catalog
try {
  const lim = unwrap(await client.usage.limits());
  console.log(`[0] usage.limits: ${JSON.stringify(lim).slice(0, 300)}`);
} catch (e) {
  console.log(`[0] usage.limits failed: ${String(e.message).slice(0, 120)}`);
}
const models = unwrap(await client.model.list());
const modelArr = Array.isArray(models) ? models : (models?.items ?? Object.values(models ?? {}));
const glm = modelArr.find((m) => m.modelID === "glm-5.3-flash-free");
const variants = glm?.variants ? (Array.isArray(glm.variants) ? glm.variants.map((v) => v?.id ?? v) : Object.keys(glm.variants)) : [];
console.log(`[1] glm variants in catalog: ${JSON.stringify(variants)}`);

const t0 = performance.now();
try {
  const g = await client.generate.text({
    prompt: "Reply with exactly: OK",
    model: { providerID: "opencode", id: "glm-5.3-flash-free", variant: "max" },
  });
  const ms = Math.round(performance.now() - t0);
  console.log(`[2] VARIANT MAX: OPEN in ${ms}ms — text="${g?.data?.text ?? g?.text ?? JSON.stringify(g).slice(0, 120)}"`);
  writeFileSync("variant-check.json", JSON.stringify({ open: true, shape: "inline-variant", latencyMs: ms, text: g?.data?.text ?? g?.text ?? null }, null, 2));
} catch (e) {
  const isValidation = /Invalid|Missing|declared/i.test(String(e.message));
  console.log(`[2] variant-inline ${isValidation ? "SCHEMA REJECT" : "429"}: ${String(e.message).slice(0, 160)} (status=${e.status ?? "?"} retry=${e.retryAfterMs ?? "?"})`);
  if (isValidation) {
    // try top-level variant shape
    try {
      const t1 = performance.now();
      const g = await client.generate.text({
        prompt: "Reply with exactly: OK",
        model: { providerID: "opencode", id: "glm-5.3-flash-free" },
        variant: "max",
      });
      console.log(`[2b] top-level variant: OPEN in ${Math.round(performance.now() - t1)}ms — text="${g?.data?.text ?? g?.text ?? "?"}"`);
      writeFileSync("variant-check.json", JSON.stringify({ open: true, shape: "top-level-variant", text: g?.data?.text ?? g?.text ?? null }, null, 2));
    } catch (e2) {
      console.log(`[2b] top-level variant: ${/Invalid|Missing|declared/i.test(String(e2.message)) ? "SCHEMA REJECT" : "429"}: ${String(e2.message).slice(0, 140)}`);
      writeFileSync("variant-check.json", JSON.stringify({ open: false, status: e2.status ?? null, retryAfterMs: e2.retryAfterMs ?? null }, null, 2));
    }
  } else {
    writeFileSync("variant-check.json", JSON.stringify({ open: false, status: e.status ?? null, retryAfterMs: e.retryAfterMs ?? null }, null, 2));
  }
}
