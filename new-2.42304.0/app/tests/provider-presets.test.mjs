import test from "node:test";
import assert from "node:assert/strict";
import { PRESETS, isLocalEndpoint, modelsURL, presetById, presetDisplayName, presetRoute, testRequest } from "../electron/prefs/provider-presets.mjs";
import { OFFICIAL_BASE_URL, PROVIDER_PROTOCOLS, validateProvider } from "../electron/prefs/model-settings.mjs";

test("every preset is a valid custom provider (DeepSeek is the core's own official connection)", () => {
  const ids = new Set();
  for (const preset of PRESETS) {
    assert.ok(!ids.has(preset.id), preset.id); ids.add(preset.id);
    assert.ok(PROVIDER_PROTOCOLS.includes(preset.api), preset.id);
    assert.ok(preset.variants.length >= 1, preset.id);
    if (preset.builtIn) { assert.equal(preset.variants[0].baseURL, OFFICIAL_BASE_URL); continue; }
    for (const variant of preset.variants) {
      if (preset.id === "custom") { assert.equal(variant.baseURL, ""); continue; }
      // Loopback model servers are the one http preset: they run on this machine and take no key.
      assert.match(variant.baseURL, isLocalEndpoint(variant.baseURL) ? /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\// : /^https:\/\//, `${preset.id}/${variant.id}`);
      const models = preset.models.length ? preset.models : ["vendor/model"];
      const provider = validateProvider({ route: presetRoute(preset, variant), displayName: presetDisplayName(preset, variant), api: preset.api, baseURL: variant.baseURL, models });
      assert.equal(provider.route.length <= 32, true);
    }
  }
  assert.equal(presetById("deepseek").builtIn, true);
  assert.equal(presetRoute(presetById("deepseek"), presetById("deepseek").variants[0]), null);
});

test("routes and names tell regions apart", () => {
  const kimi = presetById("kimi");
  assert.equal(presetRoute(kimi, kimi.variants[0]), "kimi-cn");
  assert.equal(presetRoute(kimi, kimi.variants[1]), "kimi-intl");
  assert.equal(presetRoute(presetById("anthropic"), presetById("anthropic").variants[0]), "anthropic");
  assert.equal(presetDisplayName(kimi, kimi.variants[1]), "Kimi · International (moonshot.ai)");
});

test("free-tier vendors and loopback model servers are first-class presets", () => {
  assert.deepEqual(presetById("groq").variants.map(variant => variant.baseURL), ["https://api.groq.com/openai/v1"]);
  assert.deepEqual(presetById("groq").models, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  assert.deepEqual(presetById("cerebras").variants.map(variant => variant.baseURL), ["https://api.cerebras.ai/v1"]);
  assert.deepEqual(presetById("cerebras").models, ["gpt-oss-120b", "qwen-3.8-27b"]);
  assert.deepEqual(presetById("mistral").variants.map(variant => variant.baseURL), ["https://api.mistral.ai/v1"]);
  assert.deepEqual(presetById("mistral").models, ["mistral-large-latest", "mistral-small-latest", "codestral-latest"]);
  assert.equal(presetById("openrouter").note.includes(":free"), true);
  for (const id of ["ollama", "lmstudio"]) {
    assert.equal(isLocalEndpoint(presetById(id).variants[0].baseURL), true, id);
    assert.equal(presetById(id).variants[0].keyUrl, null, id);
    assert.deepEqual(presetById(id).models, [], `${id}: listed with Fetch models`);
  }
  assert.equal(PRESETS.some(preset => /github/i.test(preset.id)), false, "GitHub Models retired on 2026-07-30");
});

test("isLocalEndpoint recognises loopback hosts only", () => {
  for (const url of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://[::1]:1234/v1", "https://127.0.0.1"]) assert.equal(isLocalEndpoint(url), true, url);
  for (const url of ["https://api.groq.com/openai/v1", "http://192.168.1.20:11434/v1", "http://127.0.0.1.example.com/v1", "", null]) assert.equal(isLocalEndpoint(url), false, String(url));
});

test("the connection test authenticates the way the core's clients do", () => {
  assert.deepEqual(testRequest({ api: "anthropic-messages", baseURL: "https://api.moonshot.ai/anthropic/", model: "kimi-k3" }),
    { url: "https://api.moonshot.ai/anthropic/v1/messages", auth: "x-api-key", body: { model: "kimi-k3", max_tokens: 1, messages: [{ role: "user", content: "ping" }] } });
  assert.equal(testRequest({ api: "openai-completions", baseURL: "https://openrouter.ai/api/v1", model: "a/b" }).url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(testRequest({ api: "openai-responses", baseURL: "https://api.openai.com/v1", model: "m" }).url, "https://api.openai.com/v1/responses");
  assert.equal(modelsURL({ api: "anthropic-messages", baseURL: "https://api.anthropic.com" }), "https://api.anthropic.com/v1/models");
  assert.equal(modelsURL({ api: "openai-completions", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/" }), "https://generativelanguage.googleapis.com/v1beta/openai/models");
});
