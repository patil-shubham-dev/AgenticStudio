import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { pathKey, samePath, findKnownPath, containsParentSegment, resolveWorkspace } = require("../electron/workspace-paths.cjs");

const WIN = { platform: "win32" };
const POSIX = { platform: "posix" };
// A resolver over a simulated file system: no real folder is touched, so Windows/UNC rules run on any host.
const simulated = (realpath = (value) => value) => ({
  realpath,
  stat: () => ({ isDirectory: () => true }),
  access: () => {},
});

test("pathKey folds case only on Windows and refuses empty, relative and drive-relative input", () => {
  assert.equal(pathKey("C:\\Users\\SHUBHAM\\Desktop\\Test", WIN), "c:\\users\\shubham\\desktop\\test");
  assert.equal(pathKey("C:/Users/SHUBHAM/Desktop/Test/", WIN), "c:\\users\\shubham\\desktop\\test", "either separator, trailing one ignored");
  assert.equal(pathKey("C:\\Test", POSIX), null, "a Windows path is not absolute on POSIX");
  assert.equal(pathKey("/tmp/Test", POSIX), "/tmp/Test", "POSIX keeps its casing");
  assert.equal(pathKey("relative\\folder", WIN), null);
  assert.equal(pathKey("C:relative", WIN), null, "drive-relative is not absolute");
  assert.equal(pathKey("", WIN), null);
  assert.equal(pathKey(null), null);
  assert.equal(samePath("C:\\Users\\Me\\Test", "c:/users/me/test/", WIN), true);
  assert.equal(samePath("/tmp/Test", "/tmp/test", POSIX), false);
  assert.equal(samePath("/tmp/Test", "/tmp/Test", POSIX), true);
  assert.equal(findKnownPath(["C:\\Users\\Me\\Test"], "c:\\users\\me\\test", WIN), "C:\\Users\\Me\\Test", "the stored spelling wins");
  assert.equal(findKnownPath(["C:\\Users\\Me\\Test"], "C:\\Users\\Me\\Other", WIN), null);
  assert.equal(findKnownPath(["relative"], "relative", WIN), null, "known values must be absolute too");
  assert.equal(containsParentSegment("C:\\a\\..\\b"), true);
  assert.equal(containsParentSegment("C:/a/../b"), true);
  assert.equal(containsParentSegment("C:\\a\\..b"), false);
});

test("a case variant is accepted on Windows and rejected on POSIX", () => {
  assert.equal(resolveWorkspace("c:\\Users\\Me\\Test", ["C:\\Users\\Me\\Test"], { ...WIN, ...simulated() }),
    "c:\\Users\\Me\\Test");
  assert.throws(() => resolveWorkspace("/tmp/test", ["/tmp/Test"], { ...POSIX, ...simulated() }),
    /^Error: Unknown workspace directory\.$/);
});

test("a real Windows folder accepts a case variant, a trailing separator and an inner ..", (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only case folding");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-paths-"));
  try {
    const known = path.join(root, "CaseTest");
    fs.mkdirSync(path.join(known, "sub"), { recursive: true });
    const real = fs.realpathSync(known);
    assert.equal(samePath(known.toLowerCase() + path.sep, known), true);
    assert.equal(samePath(resolveWorkspace(known.toLowerCase() + path.sep, [known]), real), true);
    // raw + ".." (path.join would normalize it away before realpath ever sees it)
    const inner = known + path.sep + "sub" + path.sep + "..";
    assert.equal(containsParentSegment(inner), true);
    assert.equal(samePath(resolveWorkspace(inner, [known]), real), true, "'..' resolving inside a known root");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a junction or symlink before '..' cannot leave a known root", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-paths-"));
  try {
    const known = path.join(root, "Known");
    const outside = path.join(root, "Outside");
    fs.mkdirSync(known);
    fs.mkdirSync(outside);
    const sub = path.join(known, "sub");
    fs.mkdirSync(sub);
    const link = path.join(known, "link");
    try {
      fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "UNKNOWN"].includes(error?.code)) {
        // The containment check is only meaningful with a link; skipping is honest, passing silently is not.
        t.skip(`junction/symlink creation not permitted on this machine (${error.code})`);
        return;
      }
      throw error;
    }
    const requested = link + path.sep + "..";
    // The trap: the lexical spelling names the known root, so only a physical resolution can tell the difference.
    assert.equal(path.resolve(requested), path.resolve(known));
    if (process.platform === "win32") {
      // Win32 collapses "." / ".." in a path string before it follows a junction (both realpath variants agree),
      // so this spelling opens Known. The physical-resolution outcome is asserted with the injection below.
      assert.equal(samePath(fs.realpathSync(requested), known), true);
      assert.equal(samePath(resolveWorkspace(requested, [known]), known), true);
    } else {
      // POSIX follows the link first: link/.. is the parent of the link target, outside the known root.
      assert.equal(fs.realpathSync(requested), fs.realpathSync(root));
      assert.throws(() => resolveWorkspace(requested, [known]), /^Error: Unknown workspace directory\.$/);
    }
    // Simulate the POSIX resolution on any host: realpath says this spelling lands outside the known root.
    const physicallyOutside = {
      platform: process.platform,
      realpath: (value) => (value === requested ? path.resolve(root) : value),
      stat: () => ({ isDirectory: () => true }),
      access: () => {},
    };
    assert.throws(() => resolveWorkspace(requested, [known], physicallyOutside), /^Error: Unknown workspace directory\.$/);
    // A loose ".." with no link still matches: the check is about the resolved folder, not the spelling.
    assert.equal(resolveWorkspace(sub + path.sep + "..", [known]), fs.realpathSync(known));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unknown, empty, relative, drive-relative and missing paths are rejected with the workspace messages", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-paths-"));
  try {
    const known = path.join(root, "Known");
    const unknown = path.join(root, "Unknown");
    fs.mkdirSync(known);
    fs.mkdirSync(unknown);
    assert.throws(() => resolveWorkspace(unknown, [known]), /^Error: Unknown workspace directory\.$/);
    assert.throws(() => resolveWorkspace("relative/folder", [known]), /^Error: Unknown workspace directory\.$/);
    assert.throws(() => resolveWorkspace("C:relative", [known]), /^Error: Unknown workspace directory\.$/);
    assert.throws(() => resolveWorkspace("", [known]), /^Error: Unknown workspace directory\.$/);
    assert.throws(() => resolveWorkspace(undefined, [known]), /^Error: Unknown workspace directory\.$/);
    const gone = path.join(root, "Gone");
    assert.throws(() => resolveWorkspace(gone, [known]), (error) => {
      assert.equal(error.message, `The workspace folder is unavailable: ${gone} (ENOENT). Choose a folder to continue.`);
      return true;
    }, "a missing known or unknown folder keeps the unavailable reason");
    // A known folder that is gone is reported as such, not as unknown: the window shows that reason.
    assert.throws(() => resolveWorkspace(gone, [gone]), (error) => {
      assert.equal(error.message, `The workspace folder is unavailable: ${gone} (ENOENT). Choose a folder to continue.`);
      return true;
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a known UNC path matches case-insensitively without contacting a share", () => {
  const known = "\\\\Server\\Share\\Repo";
  assert.equal(pathKey(known, WIN), "\\\\server\\share\\repo");
  assert.equal(resolveWorkspace("\\\\server\\share\\repo", [known], { ...WIN, ...simulated() }), "\\\\server\\share\\repo");
  assert.throws(() => resolveWorkspace("\\\\server\\share\\other", [known], { ...WIN, ...simulated() }),
    /^Error: Unknown workspace directory\.$/);
});

test("main.cjs folder IPC stores the known spelling for a case variant", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only case folding");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-paths-"));
  try {
    const known = path.join(root, "Known");
    fs.mkdirSync(known);
    const source = fs.readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
    const start = source.indexOf('case "folder": {');
    const end = source.indexOf("// File › Open File", start);
    assert.ok(start > 0 && end > start, "the folder case is still in main.cjs");
    // Run the real case body with its surroundings stubbed: the mutation under test is main's own.
    const runCase = new Function(
      "p", "config", "approvedWorkspaceRoots", "recentFolderPaths", "observedThreadCwds", "fileSearch",
      "fs", "path", "i18n", "dialog", "save", "win", "workspaceQueryRoot", "findKnownPath",
      `let workspaceError = null;
       return (async () => { switch ("folder") { ${source.slice(start, end)} } return null; })();`,
    );
    const config = { cwd: path.join(root, "Other"), threadMetadata: {} };
    const approvedWorkspaceRoots = new Set();
    const recentFolderPaths = new Set([known]);
    const observedThreadCwds = new Set();
    let saved = 0;
    const result = await runCase({ path: known.toLowerCase() }, config, approvedWorkspaceRoots, recentFolderPaths,
      observedThreadCwds, { cancelAll: async () => {} }, fs, path, { t: (text) => text }, {}, () => { saved += 1; },
      null, () => { throw new Error("not a workstation query"); }, findKnownPath);
    assert.equal(result, known, "the IPC answers with main's spelling");
    assert.equal(config.cwd, known, "config.cwd stores the known spelling, not the variant");
    assert.deepEqual([...approvedWorkspaceRoots], [known]);
    assert.equal(saved, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
