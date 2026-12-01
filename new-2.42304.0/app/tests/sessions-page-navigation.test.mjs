import test from "node:test";
import assert from "node:assert/strict";
import {
  sessionsPagePathname, sessionsPageSearch, sessionsPageSurfaceFromHref, mirrorSessionsPageHistoryKey,
} from "../src/sessions-page-navigation.mjs";

test("the Sessions route carries its surface in the search, and reads it back", () => {
  assert.equal(sessionsPagePathname, "/sessions");
  assert.equal(sessionsPageSearch("archived"), "surface=archived");
  assert.equal(sessionsPageSearch("code"), "");
  assert.equal(sessionsPageSurfaceFromHref("/sessions?surface=archived"), "archived");
  assert.equal(sessionsPageSurfaceFromHref("/sessions"), "code");
  assert.equal(sessionsPageSurfaceFromHref("/sessions?surface=other"), "code");
  assert.equal(sessionsPageSurfaceFromHref(""), "code");
});

test("the shown Sessions entry mirrors its history key, and drops it again", () => {
  const calls = [];
  const win = {
    history: {
      state: { other: 1 },
      replaceState: (state, url) => { calls.push({ state, url }); win.history.state = state; },
    },
  };
  mirrorSessionsPageHistoryKey("k1", win);
  assert.deepEqual(calls[0].state, { other: 1, __TSR_key: "k1" });
  // The same key again changes nothing.
  mirrorSessionsPageHistoryKey("k1", win);
  assert.equal(calls.length, 1);
  // A different key replaces it.
  mirrorSessionsPageHistoryKey("k2", win);
  assert.equal(calls[1].state.__TSR_key, "k2");
  // No key removes the mirror, so no other entry's search comes back.
  mirrorSessionsPageHistoryKey(null, win);
  assert.deepEqual(calls[2].state, { other: 1 });
  assert.equal("__TSR_key" in calls[2].state, false);
  // No history at all is no crash.
  mirrorSessionsPageHistoryKey("k3", {});
  mirrorSessionsPageHistoryKey("k3", { history: {} });
});
