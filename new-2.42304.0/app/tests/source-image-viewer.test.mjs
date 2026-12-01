// W14-code: the image viewer's zoom-morph and its 3.6556.2 overlay. The viewer portals into document.body on
// open, so it cannot be server-rendered; these pin the contract the renderer relies on (origin transform,
// open/close animation timings, reduced-motion gate) and the scrim the CSS carries for the inert utilities.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve(import.meta.dirname, '../src');
const viewer = fs.readFileSync(path.join(src, 'source-image-viewer.jsx'), 'utf8');
const css = fs.readFileSync(path.join(src, 'source-image-viewer.css'), 'utf8');
const rule = (selector) => css.slice(css.indexOf(selector + ' {'), css.indexOf('}', css.indexOf(selector + ' {')));

test('the popup keeps the 3.6556.2 scrim: 62.5% black, no brightness backdrop', () => {
  const popup = rule('.siv-popup');
  assert.match(popup, /background-color: rgb\(0 0 0 \/ \.625\)/);
  assert.doesNotMatch(popup, /backdrop-filter/);
  assert.match(popup, /position: fixed/);
  assert.match(css, /@media \(min-width: 48rem\) \{ \.siv-popup \{ padding: 2\.5rem; \} \}/);
});

test('the frame carries the morph origin the animations transform from', () => {
  assert.match(rule('.siv-image'), /transform-origin: 0 0/);
  assert.match(viewer, /function originTransform\(frame, origin\)/);
  // Only an origin still on screen morphs; a detached or off-viewport opener opens in place.
  assert.match(viewer, /if \(!origin\?\.isConnected\) return null;/);
  assert.match(viewer, /if \(from\.bottom <= 0 \|\| from\.top >= view\.innerHeight \|\| from\.right <= 0 \|\| from\.left >= view\.innerWidth\) return null;/);
  assert.match(viewer, /translate\(\$\{from\.left - to\.left\}px, \$\{from\.top - to\.top\}px\) scale\(\$\{from\.width \/ to\.width\}, \$\{from\.height \/ to\.height\}\)/);
});

test('open runs 350ms from the origin and close 250ms back to it, both on the shadow ease', () => {
  assert.match(viewer, /const SHADOW_EASE = "cubic-bezier\(\.32,\.72,0,1\)";/);
  assert.match(viewer, /duration: 350, easing: SHADOW_EASE \}\);/);
  assert.match(viewer, /duration: 250, easing: SHADOW_EASE, fill: "forwards" \}\);[\s\S]*?duration: 250, easing: SHADOW_EASE, fill: "forwards" \}\);/);
  // The timer closes a window that never advances the exit animation.
  assert.match(viewer, /doc\.defaultView\.setTimeout\(finish, 320\);/);
});

test('reduced motion (OS or the app switch) opens and closes without the morph', () => {
  assert.match(viewer, /const motionAllowed = \(doc\) => !\(doc\.defaultView\?\.matchMedia\?\.\("\(prefers-reduced-motion: reduce\)"\)\.matches\s*\|\| doc\.documentElement\.dataset\.localMotion === "reduce"\);/);
  assert.match(viewer, /const transform = doc && motionAllowed\(doc\) && frame\.current \? originTransform\(frame\.current, origin\(\)\) : null;\s*if \(!transform\) \{ onClose\?\.\(\); return; \}/);
  assert.match(viewer, /if \(!motionAllowed\(doc\) \|\| !origin\(\)\) return undefined;/);
});

test('the dialog is the modal-layer popup with the cds-core close X', () => {
  assert.match(viewer, /role="dialog" aria-modal="true" aria-labelledby=\{titleId\} tabIndex=\{-1\} data-cds="ImagePreviewModal"/);
  assert.match(viewer, /className="siv-popup" onClick=\{close\} onKeyDown=\{keyDown\}/);
  assert.match(viewer, /<CdsButton ref=\{closeButton\} variant="ghost" iconOnly icon="X" aria-label=\{t\("Close image preview"\)\} tooltip=\{false\}/);
  assert.match(viewer, /data-testid="close-file-preview"/);
  // The visually hidden title uses this tree's own class: it ships no global .sr-only utility.
  assert.match(viewer, /<h2 id=\{titleId\} className="siv-sr-only">/);
});
