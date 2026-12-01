// First-run OpenCode status: the program Settings › Cores found, the live
// catalog's credential states (never calling an unclassified model free), the
// free-vs-key explanation, and the Test connection outcome. Plus the wiring
// that puts the panel in the Sign in step and the button on reconnect.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { catalogNote, coreSetupState, credentialCounts, testConnectionOutcome } from "../src/core-setup-model.mjs";

const core = { id: "opencode", name: "OpenCode", implies: { plainChat: true } };
const row = { id: "opencode", installed: true, path: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe", version: "opencode v2.2.6", source: "system" };
const model = (credential, extra = {}) => ({ model: `p/${credential}`, displayName: `${credential} model`, credential, ...extra });

test("credential counts keep free, configured, key-needed and unavailable apart; unclassified is never free", () => {
  const counts = credentialCounts([
    model("free", { isDefault: true }),
    model("free"),
    model("configured"),
    model("requiresKey"),
    model("unavailable"),
    { model: "p/unknown" },
    null,
  ]);
  assert.deepEqual(counts, {
    total: 6, free: 2, configured: 1, requiresKey: 1, unavailable: 1, unclassified: 1, usable: 3, defaultModel: "free model",
  });
  assert.deepEqual(credentialCounts("not a list"), {
    total: 0, free: 0, configured: 0, requiresKey: 0, unavailable: 0, unclassified: 0, usable: 0, defaultModel: null,
  });
});

test("ready: the found program and its path, the model count, and free models named as free", () => {
  const setup = coreSetupState({ core, coreRow: row, connected: true, models: [model("free", { isDefault: true }), model("requiresKey")] });
  assert.equal(setup.state, "ready");
  assert.equal(setup.title, "OpenCode is ready");
  assert.deepEqual(setup.facts.map((fact) => [fact.label, fact.value]), [
    ["Program", "OpenCode 2.2.6"],
    ["Location", row.path],
    ["Models", "2 found"],
  ]);
  assert.match(setup.note, /1 model works without an API key \(free tier\)/);
  assert.match(setup.note, /1 model needs an API key/);
  assert.equal(setup.showTest, true);
});

test("connected with only key-needed models: needs-key, and the note says no model can run yet", () => {
  const setup = coreSetupState({ core, coreRow: row, connected: true, models: [model("requiresKey"), model("unavailable")] });
  assert.equal(setup.state, "needs-key");
  assert.match(setup.note, /^No model can run yet\./);
  assert.match(setup.note, /1 model needs an API key/);
  assert.match(setup.note, /1 free model is unavailable/);
});

test("connected with no catalog: no-models and the refresh action, never a free claim", () => {
  const setup = coreSetupState({ core, coreRow: row, connected: true, models: [] });
  assert.equal(setup.state, "no-models");
  assert.match(setup.title, /no models loaded/i);
  assert.match(setup.note, /refresh the model list in Settings › Cores/);
});

test("disconnected: a missing program says so, and the next action is install then test", () => {
  const setup = coreSetupState({ core, coreRow: null, connected: false, error: "OpenCode isn't installed. Install it from Settings › Cores." });
  assert.equal(setup.state, "disconnected");
  assert.equal(setup.facts[0].value, "OpenCode was not found");
  assert.match(setup.note, /isn't installed|isn’t installed/i);
  assert.match(setup.note, /Test the connection again, or install OpenCode/);
  assert.equal(setup.showTest, true);
});

test("checking: no test button until the core row answers", () => {
  const setup = coreSetupState({ core, coreRow: undefined, connected: false, checking: true });
  assert.equal(setup.state, "checking");
  assert.equal(setup.showTest, false);
  assert.deepEqual(setup.facts, []);
});

test("the catalog note never calls an unclassified model free", () => {
  assert.match(catalogNote({ total: 3, free: 0, configured: 0, requiresKey: 0, unavailable: 0, usable: 0 }), /could not be classified/);
});

test("Test connection outcome: connected with free models, connected with none, and a failed reconnect", () => {
  assert.deepEqual(testConnectionOutcome({ core, connected: true, models: [model("free"), model("free")] }),
    { ok: true, message: "Connected. 2 models found, 2 free." });
  assert.equal(testConnectionOutcome({ core, connected: true, models: [] }).message, "Connected, but no models were returned. Add an API key or refresh the model list.");
  const failed = testConnectionOutcome({ core, connected: false, error: "Error invoking remote method 'reconnect': Error: OpenCode isn't installed." });
  assert.equal(failed.ok, false);
  assert.match(failed.message, /OpenCode isn't installed/);
  assert.match(failed.message, /Couldn’t connect/);
});

test("the Sign in step renders the panel for a plain-chat core and the button reconnects", () => {
  const source = fs.readFileSync(new URL("../src/source-onboarding.jsx", import.meta.url), "utf8");
  assert.match(source, /core\?\.implies\?\.plainChat === true/);
  assert.match(source, /coreSetupState\(\{ core, coreRow, models, connected, error: connectionError, checking: coreRow === undefined \}\)/);
  assert.match(source, /desktopCall\("cores", \{ op: "list" \}\)/);
  assert.match(source, /const result = await onTestConnection\?\.\(\)/);
  assert.match(source, /data-testid="core-test-connection"/);
  assert.match(source, /<SignInCard signIn=\{signIn\} desktopCall=\{desktopCall\}/);
  const main = fs.readFileSync(new URL("../src/main.jsx", import.meta.url), "utf8");
  assert.match(main, /models: boot\?\.models \?\? \[\], error: boot\?\.error \?\? "", onTestConnection: reconnect/);
});
