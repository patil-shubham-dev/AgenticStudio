// Item 4 file-editing polish: every text body of a local session reads in the CodeMirror editor, read-only when the
// session cannot write it (cd2efac6e Lu, cbd02b8f2 Wa); a non-UTF-8 body never auto-saves (qu/Su); a save refused for a
// Git-hook tool key explains itself (r4pa-c08); a failed auto-save after the viewer detached toasts by kind (Hy).
// The components are .jsx (no JSX test loader in this tree), so their wiring is pinned from the source text like
// file-editor-find.test.mjs does; the store and main-process halves are exercised directly in their own tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const src = (name) => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');

test('a file this session cannot write opens in the read-only editor, with no auto-save and no Tab hint', async () => {
  const viewer = await src('source-file-viewer.jsx');
  assert.match(viewer, /import \{ hasReplacementLoss \} from "\.\/generated\/code-current\/file-text-decoding\.mjs";/);
  // lu = !Y.editHash && X: every text body is the editor; without an edit baseline it is the read-only store.
  assert.match(viewer, /const readOnly = useMemo\(\(\) => !file\.editHash && sessionId \? readOnlyFileEditor\(\{ key: scopeKey, path: file\.path, sessionId \}\) : null,/);
  assert.match(viewer, /export function readOnlyFileEditor\(\{ key, path, sessionId \}\) \{/);
  assert.match(viewer, /key, path, sessionId, readOnly: true, readHash: null, saveFile: null, autoSave: false, attached: false, dirty: false,/);
  assert.match(viewer, /sync\(text\) \{ if \(typeof text === "string" && text !== state\.text\) state = \{ \.\.\.state, text, baseText: text \}; \},/);
  // Wa (cbd02b8f2): a read-only editor drops Tab indentation; qu: an invalid-UTF-8 body keeps Save manual.
  assert.match(viewer, /const editorSettings = editor\?\.readOnly \? \{ \.\.\.settings, autoSave: false, tabIndents: false \}\n\s*: invalidUtf8 && settings\.autoSave !== false \? \{ \.\.\.settings, autoSave: false \} : settings;/);
  assert.match(viewer, /editor=\{editor\} settings=\{editorSettings\}/);
  const editor = await src('source-file-editor.jsx');
  assert.match(editor, /const readOnlyMode = on => on \? \[EditorState\.readOnly\.of\(true\), drawSelection\(\{ cursorBlinkRate: 0 \}\)\] : drawSelection\(\);/);
  assert.match(editor, /readOnlyMode\(editor\.readOnly === true\)/);
  assert.match(editor, /\{ key: 'Mod-s', run: cm => \{ if \(cm\.state\.readOnly\) return false; void editor\.save\(\); return true; \} \}/);
  // Wa's hint element says whether it shows (the original's data-shown), for the pane's CSS and the tests.
  assert.match(editor, /data-shown=\{showTabHint\}/);
});

test('an invalid-UTF-8 body warns that a save keeps the replacement characters', async () => {
  const viewer = await src('source-file-viewer.jsx');
  // Su = vd(Y.contents, Y.fileSize), computed from the read text, not from the draft.
  assert.match(viewer, /const invalidUtf8 = typeof file\.text === "string" && hasReplacementLoss\(file\.text, file\.size\);/);
  // xb: role=status, hidden while the save error bar is up (U && Ii !== null).
  assert.match(viewer, /\{invalidUtf8 && editor && !preview && !reason && typeof file\.text === "string" && !\(dirty && editState\?\.error\) &&\n\s*<div role="status" className="sfv-invalid-utf8">/);
  assert.match(viewer, /This file isn’t valid UTF-8, so it’s saved only when you press Save\. A save writes each \{replacement\} to the file, and the original characters are lost\./);
  assert.match(viewer, /This file isn’t valid UTF-8\. A save writes each \{replacement\} to the file, and the original characters are lost\./);
  const css = await src('source-file-viewer.css');
  assert.match(css, /\.sfv-invalid-utf8 \{/);
});

test('a save refused for a Git-hook tool key explains itself and offers Save', async () => {
  const viewer = await src('source-file-viewer.jsx');
  assert.match(viewer, /editState\.error\.status === 'denied' && editState\.error\.deniedReason === 'hook_manager_package_key'/);
  assert.match(viewer, /This edit changes Git-hook tool settings in package\.json \(lint-staged, husky, commitlint, …\), which can’t be saved from this panel\./);
  // While auto-save runs (qu = Ku && !Su) the bar also offers the xxs secondary Save.
  assert.match(viewer, /\{editorSettings\.autoSave !== false && !invalidUtf8 && editState\.error\.deniedReason === 'hook_manager_package_key' &&\n\s*<SourceSettingsButton size="xxs" variant="secondary" busy=\{editState\.saving\} onClick=\{\(\) => void editor\.save\(\{ override: true \}\)\}>\{t\('Save'\)\}<\/SourceSettingsButton>\}/);
});

test('the detached-save toast names the file by basename and maps each failure kind', async () => {
  const guard = await src('source-file-edit-guard.jsx');
  assert.match(guard, /import \{ fileEditGuards, onDetachedSaveFailure \} from '\.\/file-edit-store\.mjs';/);
  assert.match(guard, /export function detachedSaveFailureMessage\(kind, name\) \{/);
  for (const needle of [
    "kind === 'conflict' ? t('Your changes to {name} weren’t saved because the file changed on disk.",
    "kind === 'missing' ? t('Your changes to {name} weren’t saved because the file was deleted on disk.'",
    "kind === 'denied' ? t('Your changes to {name} weren’t saved because this session can’t write to that file.",
    "kind === 'hook_denied' ? t('Your changes to {name} weren’t saved because they change Git-hook tool settings",
    "t('Your changes to {name} couldn’t be saved. Reopen the file and try again.', { name })",
  ]) assert.ok(guard.includes(needle), needle);
  // Windows paths: pathBasename, not upstream's split('/'), which keeps the whole path here.
  assert.match(guard, /toasts\?\.add\(detachedSaveFailureMessage\(kind, pathBasename\(editor\.path\)\), \{ variant: 'danger' \}\);/);
  assert.match(guard, /useEffect\(\(\) => onDetachedSaveFailure\(\(\{ editor, kind \}\) => \{/);
  // The discard-confirmation dialog still runs through the same store.
  assert.match(guard, /const intent = useSyncExternalStore\(fileEditGuards\.subscribe, fileEditGuards\.getSnapshot, fileEditGuards\.getSnapshot\);/);
});
