// Preview's visible agent pointer. It lives in the page's isolated world because
// the Preview itself is a native WebContentsView above the React pane.
const point = (value) => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
const token = (value, fallback = "") => String(value || fallback).replace(/[^a-z0-9_-]/gi, "").slice(0, 24);

const CURSOR_ID = "__agentic_studio_preview_cursor__";
const CURSOR_CSS = `
#${CURSOR_ID}{--aspc-tone:#d97757;position:fixed;z-index:2147483647;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;transform:translate3d(0,0,0);transition:transform .26s cubic-bezier(.22,1,.36,1),opacity .16s ease;will-change:transform,opacity}
#${CURSOR_ID}[data-glide="false"]{transition:opacity .16s ease}
#${CURSOR_ID}[data-visible="true"]{opacity:1}
#${CURSOR_ID}[data-state="complete"]{--aspc-tone:#4f9d69}
#${CURSOR_ID}[data-state="failed"]{--aspc-tone:#e5534b}
#${CURSOR_ID} .aspc-ring{position:absolute;left:-9px;top:-9px;width:18px;height:18px;border:2px solid var(--aspc-tone);border-radius:50%;box-sizing:border-box;box-shadow:0 0 0 1px rgba(0,0,0,.28),0 0 12px color-mix(in srgb,var(--aspc-tone) 55%,transparent);transition:border-color .2s ease,box-shadow .2s ease}
#${CURSOR_ID}[data-state="working"] .aspc-ring{box-shadow:0 0 0 4px color-mix(in srgb,var(--aspc-tone) 16%,transparent),0 0 24px 7px color-mix(in srgb,var(--aspc-tone) 48%,transparent);animation:aspc-breathe 1.15s ease-in-out infinite}
#${CURSOR_ID}[data-pulse="true"]:not([data-state="working"]) .aspc-ring{animation:aspc-pulse .55s ease-out 1}
#${CURSOR_ID}[data-state="working"][data-pulse="true"] .aspc-ring{animation:aspc-pulse .55s ease-out 1,aspc-breathe 1.15s ease-in-out .55s infinite}
#${CURSOR_ID} .aspc-ripple{position:absolute;left:-9px;top:-9px;width:18px;height:18px;border:2px solid var(--aspc-tone);border-radius:50%;box-sizing:border-box;opacity:0;pointer-events:none}
#${CURSOR_ID}[data-pulse="true"] .aspc-ripple-a{animation:aspc-ripple .62s ease-out 1}
#${CURSOR_ID}[data-pulse="true"] .aspc-ripple-b{animation:aspc-ripple .74s ease-out .08s 1}
#${CURSOR_ID} .aspc-spark{position:absolute;width:4px;height:4px;border-radius:50%;background:var(--aspc-tone);box-shadow:0 0 8px var(--aspc-tone);opacity:0;pointer-events:none}
#${CURSOR_ID} .aspc-spark-a{left:-16px;top:-10px}
#${CURSOR_ID} .aspc-spark-b{left:12px;top:-14px}
#${CURSOR_ID}[data-state="working"] .aspc-spark-a{animation:aspc-spark .9s ease-out infinite}
#${CURSOR_ID}[data-state="working"] .aspc-spark-b{animation:aspc-spark .9s ease-out .35s infinite}
#${CURSOR_ID} .aspc-arrow{position:absolute;left:4px;top:4px;transform-origin:4px 4px;transition:transform .18s ease;filter:drop-shadow(0 0 4px color-mix(in srgb,var(--aspc-tone) 70%,transparent)) drop-shadow(0 1px 2px rgba(0,0,0,.55))}
#${CURSOR_ID}[data-pulse="true"] .aspc-arrow{transform:scale(.92)}
#${CURSOR_ID} svg{display:block;width:18px;height:26px}
#${CURSOR_ID} path{fill:#16181d;stroke:#fff;stroke-width:1.5;stroke-linejoin:round}
#${CURSOR_ID} .aspc-chip{position:absolute;left:25px;top:19px;display:inline-flex;align-items:center;gap:5px;max-width:220px;padding:4px 8px 4px 6px;border:1px solid color-mix(in srgb,var(--aspc-tone) 55%,transparent);border-radius:999px;background:rgba(28,26,24,.94);color:#fff;font:600 11px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.01em;white-space:nowrap;box-shadow:0 4px 16px rgba(0,0,0,.34),0 0 14px color-mix(in srgb,var(--aspc-tone) 28%,transparent);backdrop-filter:blur(8px)}
#${CURSOR_ID} .aspc-chip-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--aspc-tone);box-shadow:0 0 0 2px color-mix(in srgb,var(--aspc-tone) 24%,transparent),0 0 8px var(--aspc-tone)}
#${CURSOR_ID}[data-state="working"] .aspc-chip-dot{animation:aspc-dot 1.1s ease-in-out infinite}
#${CURSOR_ID} .aspc-label{overflow:hidden;text-overflow:ellipsis;max-width:160px}
#${CURSOR_ID} .aspc-keys{display:none;align-items:center;gap:2px;margin-left:1px}
#${CURSOR_ID}[data-kind="type"] .aspc-keys,#${CURSOR_ID}[data-kind="press"] .aspc-keys,#${CURSOR_ID}[data-kind="fill"] .aspc-keys{display:inline-flex}
#${CURSOR_ID} .aspc-keys i{display:block;width:4px;height:7px;border-radius:1.5px;background:color-mix(in srgb,var(--aspc-tone) 82%,#fff);opacity:.45}
#${CURSOR_ID}[data-state="working"][data-kind="type"] .aspc-keys i,#${CURSOR_ID}[data-state="working"][data-kind="press"] .aspc-keys i,#${CURSOR_ID}[data-state="working"][data-kind="fill"] .aspc-keys i{animation:aspc-key .9s ease-in-out infinite}
#${CURSOR_ID} .aspc-keys i:nth-child(2){animation-delay:.12s}
#${CURSOR_ID} .aspc-keys i:nth-child(3){animation-delay:.24s}
#${CURSOR_ID} .aspc-scroll{display:none;flex-direction:column;gap:1px;margin-left:1px}
#${CURSOR_ID}[data-kind="scroll"] .aspc-scroll,#${CURSOR_ID}[data-kind="wheel"] .aspc-scroll{display:inline-flex}
#${CURSOR_ID} .aspc-scroll i{display:block;width:5px;height:5px;border-right:1.5px solid color-mix(in srgb,var(--aspc-tone) 82%,#fff);border-bottom:1.5px solid color-mix(in srgb,var(--aspc-tone) 82%,#fff);transform:rotate(45deg);opacity:.35}
#${CURSOR_ID}[data-state="working"][data-kind="scroll"] .aspc-scroll i,#${CURSOR_ID}[data-state="working"][data-kind="wheel"] .aspc-scroll i{animation:aspc-scroll 1.05s ease-in-out infinite}
#${CURSOR_ID} .aspc-scroll i:nth-child(2){animation-delay:.14s}
#${CURSOR_ID} .aspc-scroll i:nth-child(3){animation-delay:.28s}
#${CURSOR_ID}[data-state="working"][data-kind="drag"] .aspc-ring{border-style:dashed;animation:aspc-spin 1.8s linear infinite}
#${CURSOR_ID}-glow{position:fixed;z-index:2147483646;inset:0;border:4px solid #d97757;box-shadow:inset 0 0 0 1px rgba(255,255,255,.14),inset 0 0 44px rgba(217,119,87,.3);pointer-events:none;opacity:0;transition:opacity .18s ease,border-color .2s ease,box-shadow .2s ease}
#${CURSOR_ID}-glow[data-visible="true"],#${CURSOR_ID}-glow[data-active="true"]{opacity:1}
#${CURSOR_ID}-glow[data-state="working"]{animation:aspc-glow 1.4s ease-in-out infinite}
#${CURSOR_ID}-glow[data-state="complete"]{border-color:#4f9d69;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12),inset 0 0 30px rgba(79,157,105,.22)}
#${CURSOR_ID}-glow[data-state="failed"]{border-color:#e5534b;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12),inset 0 0 34px rgba(229,83,75,.26)}
@keyframes aspc-pulse{0%{transform:scale(.35);opacity:1}100%{transform:scale(1.9);opacity:0}}
@keyframes aspc-breathe{50%{transform:scale(1.13)}}
@keyframes aspc-ripple{0%{transform:scale(.4);opacity:.75}100%{transform:scale(2.8);opacity:0}}
@keyframes aspc-glow{50%{box-shadow:inset 0 0 0 1px rgba(255,255,255,.18),inset 0 0 64px rgba(217,119,87,.42)}}
@keyframes aspc-dot{50%{transform:scale(1.25);opacity:.75}}
@keyframes aspc-key{0%,100%{opacity:.35;transform:translateY(1px)}50%{opacity:1;transform:translateY(-1px)}}
@keyframes aspc-scroll{0%,100%{opacity:.25;transform:translateY(-1px) rotate(45deg)}50%{opacity:1;transform:translateY(2px) rotate(45deg)}}
@keyframes aspc-spin{to{transform:rotate(360deg)}}
@keyframes aspc-spark{0%{transform:translate(0,0) scale(.6);opacity:.8}100%{transform:translate(6px,-8px) scale(0);opacity:0}}
@media(prefers-reduced-motion:reduce){#${CURSOR_ID},#${CURSOR_ID} .aspc-ring,#${CURSOR_ID} .aspc-ripple,#${CURSOR_ID} .aspc-spark,#${CURSOR_ID} .aspc-chip-dot,#${CURSOR_ID} .aspc-keys i,#${CURSOR_ID} .aspc-scroll i,#${CURSOR_ID} .aspc-arrow,#${CURSOR_ID}-glow{animation:none !important;transition:none !important}}
@media(forced-colors:active){#${CURSOR_ID} path{fill:CanvasText;stroke:Canvas}#${CURSOR_ID} .aspc-ring,#${CURSOR_ID} .aspc-ripple,#${CURSOR_ID}-glow{border-color:Highlight}#${CURSOR_ID} .aspc-chip{background:Canvas;color:CanvasText;border-color:Highlight}#${CURSOR_ID} .aspc-chip-dot{background:Highlight}#${CURSOR_ID} .aspc-keys i{background:Highlight}#${CURSOR_ID} .aspc-scroll i{border-color:Highlight}}
`;

function previewAgentCursorScript(activity = {}) {
  const x = point(activity.x);
  const y = point(activity.y);
  const action = String(activity.action || "Working in Preview").slice(0, 48);
  const active = activity.active === true;
  const pulse = activity.pulse === true;
  const failed = activity.failed === true;
  const kind = token(activity.kind, "action");
  const state = active ? "working" : failed ? "failed" : "complete";
  return `(() => {
    const id = ${JSON.stringify(CURSOR_ID)};
    const state = ${JSON.stringify(state)};
    const active = ${active ? "true" : "false"};
    const pulse = ${pulse ? "true" : "false"};
    const failed = ${failed ? "true" : "false"};
    const kind = ${JSON.stringify(kind)};
    const x = ${JSON.stringify(x)};
    const y = ${JSON.stringify(y)};
    let root = document.getElementById(id);
    if (!root) {
      root = document.createElement("div");
      root.id = id;
      root.setAttribute("aria-hidden", "true");
      root.dataset.glide = "false";
      root.innerHTML = '<div class="aspc-ripple aspc-ripple-a"></div><div class="aspc-ripple aspc-ripple-b"></div><div class="aspc-ring"></div><div class="aspc-spark aspc-spark-a"></div><div class="aspc-spark aspc-spark-b"></div><div class="aspc-arrow"><svg viewBox="0 0 18 26"><path d="M1 1 L1 20 L5.6 15.6 L9 23.5 L12.2 22.1 L8.9 14.4 L15 14.4 Z"/></svg></div><div class="aspc-chip"><span class="aspc-chip-dot"></span><span class="aspc-label"></span><span class="aspc-keys"><i></i><i></i><i></i></span><span class="aspc-scroll"><i></i><i></i><i></i></span></div>';
      // Constructed stylesheets are not subject to the page's style-src CSP, so
      // the cursor and edge glow stay visible on strict-CSP pages too. Fall back
      // to a <style> element only if constructable stylesheets are unavailable.
      const css = ${JSON.stringify(CURSOR_CSS)};
      try {
        const key = id + "-sheet";
        let sheet = window[key];
        if (!(sheet instanceof CSSStyleSheet)) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          window[key] = sheet;
        }
        if (!document.adoptedStyleSheets.includes(sheet)) {
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        }
      } catch (error) {
        const style = document.createElement("style");
        style.id = id + "-style";
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
      }
      document.documentElement.appendChild(root);
    }
    let glow = document.getElementById(id + "-glow");
    if (!glow) {
      glow = document.createElement("div");
      glow.id = id + "-glow";
      glow.setAttribute("aria-hidden", "true");
      document.documentElement.appendChild(glow);
    }
    if (x !== null && y !== null) {
      if (root.dataset.positioned === "true") root.dataset.glide = "true";
      root.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      root.dataset.positioned = "true";
    }
    root.dataset.visible = "true";
    root.dataset.active = active ? "true" : "false";
    root.dataset.state = state;
    root.dataset.pulse = "false";
    root.dataset.failed = failed ? "true" : "false";
    root.dataset.kind = kind;
    if (pulse) {
      // Force a style flush so repeated clicks restart the ripple and pulse.
      void root.offsetWidth;
      root.dataset.pulse = "true";
    }
    const label = root.querySelector(".aspc-label");
    if (label) label.textContent = ${JSON.stringify(action)};
    glow.dataset.visible = "true";
    glow.dataset.active = active ? "true" : "false";
    glow.dataset.state = state;
    glow.dataset.failed = failed ? "true" : "false";
    glow.dataset.kind = kind;
    clearTimeout(root.__aspcHideTimer);
    if (!active) {
      // Keep the completed pointer visible long enough for a person watching the
      // Preview to follow the action, then remove both overlays cleanly.
      root.__aspcHideTimer = window.setTimeout(() => {
        const currentGlow = document.getElementById(id + "-glow");
        if (root && root.dataset.active !== "true" && root.dataset.visible === "true") {
          root.dataset.visible = "false";
          if (currentGlow && currentGlow.dataset.active !== "true") currentGlow.dataset.visible = "false";
        }
      }, 2200);
    }
  })()`;
}

module.exports = { previewAgentCursorScript };
