// The cds-core facade (src/cds-core.mjs over src/generated/cds-core/, the upstream 4.16336.0 slice copied as its
// committed artifact — its reference snapshot and provenance pins no longer exist, so regeneration is impossible on
// either tree): the manifest's public names are what the facade re-exports, the adapter answers the host boundaries
// from the one GrowthBook table (this fork's rulings) and electron/i18n, and the CDS roots render through the host
// React. Host wiring (which app modules import which name) is the consumers' own tests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as cds from "../src/cds-core.mjs";
import * as adapter from "../src/cds-core-adapter.mjs";
import { growthBookFlagKey } from "../src/host-growthbook.mjs";
import { installHostWindowState } from "../src/host-window-state.mjs";
import { installHostSessionPresets } from "../src/host-session-presets.mjs";

const app = path.resolve(import.meta.dirname, "..");
const el = React.createElement;

test("the cds-core facade re-exports the manifest's public names, and the core symbols exist at runtime", async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(app, "src/generated/cds-core/manifest.json"), "utf8"));
  const facade = await fs.readFile(path.join(app, "src/cds-core.mjs"), "utf8");
  const names = [...facade.matchAll(/export\s*\{([\s\S]*?)\}\s*from/g)]
    .flatMap((block) => block[1].split(","))
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const at = entry.lastIndexOf(" as ");
      return at >= 0 ? entry.slice(at + 4).trim() : entry;
    });
  assert.ok(names.length > 3000, `the facade re-exports the whole graph (${names.length} names)`);
  const missing = names.filter((name) => !Object.hasOwn(manifest.publicNames, name));
  assert.deepEqual(missing, [], "every facade name is a manifest public name");
  for (const name of ["CdsButton", "CdsIcon", "CdsRoot", "CdsSpinner", "CdsDropdown", "CdsTooltip", "CdsDialog", "SessionsRowLayout", "SessionsMoreButton"]) {
    assert.ok(cds[name] !== undefined, `${name} is exported at runtime`);
  }
});

test("the adapter answers the host boundaries: the one GrowthBook table, window state, the unshipped chunk, the asset URL and i18n", async () => {
  // The table is this fork's ruling set, keyed by the official `__gb__<id>` ids. The key fn passes an id through and
  // hashes a name to its id stably; a name that is not in the table answers null (the official no-client read —
  // `=== !0` callers take the off branch).
  assert.equal(growthBookFlagKey("__gb__2846116625"), "__gb__2846116625");
  assert.match(growthBookFlagKey("some feature name"), /^__gb__/);
  assert.equal(growthBookFlagKey(growthBookFlagKey("some feature name")), growthBookFlagKey("some feature name"));
  assert.equal(adapter.hostGrowthBookFeature("__gb__2846116625"), true);
  assert.equal(adapter.hostGrowthBookFeature("__gb__3525173228"), true);
  // An unlisted name: the adapter reader answers null (no client), the table reader answers false.
  assert.equal(adapter.hostGrowthBookFeature("never_listed"), null);
  assert.equal(adapter.hostGrowthBookIsOn("never_listed"), false);
  assert.equal(adapter.hostGrowthBookIsOn("__gb__3525173228"), true);
  assert.equal(adapter.hostGrowthBookValue("__gb__3525173228", "fallback"), true);
  assert.equal(adapter.hostGrowthBookValue("never_listed", "fallback"), "fallback");
  assert.equal(adapter.hostGrowthBookExperimentValue("x", false), undefined);
  // The session environments chunk is not shipped: the official chunk-load failure, whose catch takes the gaveUp branch.
  await assert.rejects(adapter.hostLoadEnvironmentDialogChunk(), { name: "ChunkLoadError" });
  // Window state and the current account answer throw until the host installs them — no invented answers.
  assert.throws(() => adapter.hostWindowState.getFullscreen);
  assert.throws(() => adapter.hostUseCurrentAccount());
  installHostWindowState({ getFullscreen: () => 1 });
  assert.equal(adapter.hostWindowState.getFullscreen(), 1);
  installHostSessionPresets({ useCurrentAccount: () => ({ display_name: "You" }) });
  assert.equal(adapter.hostUseCurrentAccount().display_name, "You");
  // The official preload helper's assetsURL (`a=function(e){return"/"+e}`) bound to the host answer: without a
  // document (SSR) the official value; the superseded 3.6556.2 sheets map to their replacement.
  assert.equal(adapter.viteAssetUrl("assets/v1/x.css"), "/assets/v1/x.css");
  assert.equal(adapter.viteAssetUrl("assets/v1/shared-frame-CegduNQ2.css"), "/assets/v1/shared-frame-BRemtw6F.css");
  // The host i18n boundary: the English defaultMessage is the electron/i18n key, ICU-formatted by the official react-intl.
  const intl = adapter.createHostIntl("en-US");
  assert.equal(intl.formatMessage({ id: "test.m", defaultMessage: "Archived" }), "Archived");
});

test("SSR: the CDS roots render static markup through the host React", () => {
  const markup = renderToStaticMarkup(el(cds.CdsRoot, { children: el(cds.CdsButton, { children: "Try again" }) }));
  assert.match(markup, /Try again/);
});
