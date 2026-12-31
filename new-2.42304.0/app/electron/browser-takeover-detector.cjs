"use strict";

// Automatic login / MFA / CAPTCHA / consent / permission takeover detection.
//
// `takeoverSnapshotScript()` is a self-contained in-page collector (run in the preview's isolated world) that
// gathers only structural metadata: field types/names/labels, visible dialog text and buttons, headings, and the
// focused control's form metadata. It never reads input values, cookies, or storage.
//
// `classifyTakeoverSnapshot(snapshot)` is a pure classifier over that metadata. It is deliberately conservative:
// ordinary search/contact/newsletter forms must not trigger a takeover; only real auth/consent/permission signals do.

const AUTH_URL_SEGMENT = /^(login|signin|sign-in|signon|sign-on|logout|signout|mfa|2fa|verify|verification|challenge|oauth\d*|authorize|authorization|consent|sso|saml|auth(?:entication)?)(?:[-_.].*)?$/i;

const OTP_FIELD_HINT = /one[-_ ]?time|\botp\b|totp|verification[-_ ]?code|security[-_ ]?code|2fa|mfa|authenticator|passcode|auth[-_ ]?code/i;
const CONSENT_TEXT = /\b(cookies?|cookie\s+(?:policy|settings|preferences|notice)|privacy\s+(?:policy|notice|preferences|settings|consent)|consent|gdpr|ccpa|we use cookies|accept all|reject all|manage\s+(?:cookies|preferences|consent)|personalize\s+(?:ads|content)|tracking technologies)\b/i;
const PERMISSION_TEXT = /\b(permission|grant\s+access|allow\s+access|access\s+(?:to\s+)?(?:your\s+)?(?:camera|microphone|location|notifications?|contacts?|files?|photos?|clipboard|screen)|enable\s+notifications?|authorize|authorization|security\s+prompt|confirm\s+your\s+identity|verify\s+your\s+identity|unlock|session\s+expired|sign\s+in\s+again|re-?authenticate|approve\s+(?:access|sign-in|login))\b/i;
const LOGIN_PROMPT = /\b(sign\s+in|log\s+in|login|sign\s+on|session\s+expired|welcome\s+back|continue\s+to|re-?authenticate)\b/i;
const MFA_PROMPT = /\b(two[- ]factor|two[- ]step|multi[- ]factor|verification\s+code|one[- ]time\s+(?:code|password)|enter\s+the\s+code|authenticator\s+app|security\s+code|confirm\s+it'?s\s+you|verify\s+your\s+(?:identity|phone|email|account))\b/i;
const CAPTCHA_PROMPT = /\b(captcha|i'?m\s+not\s+a\s+robot|verify\s+you\s+are\s+human|human\s+verification|security\s+check|are\s+you\s+a\s+robot)\b/i;
const CREDENTIAL_FIELD_HINT = /email|e-mail|username|user\s*name|login|phone|mobile/i;
const SUBMIT_BUTTON_HINT = /\b(sign\s+in|log\s+in|login|continue|next|submit|verify|confirm|send\s+code)\b/i;

function clean(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

/** Classify an auth-wall URL path (e.g. /login, /mfa, /oauth/authorize, /challenge) or null. */
function authWallFromUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || "")); } catch { return null; }
  if (!/^https?:$/.test(parsed.protocol)) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  for (const segment of segments) {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep raw */ }
    if (AUTH_URL_SEGMENT.test(decoded)) return { segment: decoded.toLowerCase(), pathname: parsed.pathname.slice(0, 120) };
  }
  return null;
}

function textOfDialog(dialog) {
  if (!dialog || typeof dialog !== "object") return "";
  const buttons = Array.isArray(dialog.buttons) ? dialog.buttons.map(clean).filter(Boolean).join(" ") : "";
  return clean([dialog.label, dialog.text, buttons].filter(Boolean).join(" "));
}

/**
 * Pure classifier: { needed, kind, reason, confidence, signals }.
 * kind: login | mfa | captcha | consent | permission | auth_wall (or null when not needed).
 */
function classifyTakeoverSnapshot(snapshot) {
  const s = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : {};
  const signals = [];
  const add = (signal) => { if (!signals.includes(signal)) signals.push(signal); };
  const result = (kind, reason, confidence, extraSignals = []) => {
    for (const signal of extraSignals) add(signal);
    return { needed: true, kind, reason, confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100, signals };
  };
  const none = () => ({ needed: false, kind: null, reason: "", confidence: 0, signals });

  const url = clean(s.url);
  const authUrl = authWallFromUrl(url);
  if (authUrl) add("auth_url");

  const passwordFields = Array.isArray(s.passwordFields) ? s.passwordFields.filter((field) => field && typeof field === "object") : [];
  if (passwordFields.length) add("password_field");
  const otpFields = Array.isArray(s.otpFields) ? s.otpFields.filter((field) => field && typeof field === "object") : [];
  if (otpFields.length) add("otp_field");
  const textFields = Array.isArray(s.textFields) ? s.textFields.filter((field) => field && typeof field === "object") : [];

  const captcha = s.captcha && typeof s.captcha === "object" ? s.captcha : {};
  const captchaMatches = Array.isArray(captcha.matches) ? captcha.matches.filter(Boolean) : [];
  const captchaWidget = captcha.found === true || captchaMatches.length > 0 || captcha.text === true;
  if (captchaWidget) add("captcha_widget");

  const dialogs = Array.isArray(s.dialogs) ? s.dialogs.filter((dialog) => dialog && typeof dialog === "object") : [];
  const headings = Array.isArray(s.headings) ? s.headings.map(clean).filter(Boolean) : [];
  const buttons = Array.isArray(s.buttons) ? s.buttons.map(clean).filter(Boolean) : [];
  const bodyText = clean(s.text).slice(0, 4000);
  const dialogText = dialogs.map(textOfDialog).join(" | ");
  const headingText = headings.join(" | ");
  const buttonText = buttons.join(" | ");
  const promptText = [headingText, buttonText].join(" | ");
  const allDialogText = dialogs.map((dialog) => [dialog.label, dialog.text, ...(Array.isArray(dialog.buttons) ? dialog.buttons : [])].join(" ")).join(" | ");

  const dialogHas = (pattern) => dialogs.some((dialog) => pattern.test(textOfDialog(dialog)));
  const promptHas = (pattern) => pattern.test(promptText);

  // CAPTCHA: widget present, or an explicit CAPTCHA prompt in a dialog/heading/button.
  if (captchaWidget || dialogHas(CAPTCHA_PROMPT) || promptHas(CAPTCHA_PROMPT)) {
    if (!captchaWidget) add("captcha_prompt");
    return result("captcha", captchaWidget ? "A CAPTCHA challenge widget is visible on the page." : "A CAPTCHA or human-verification prompt is visible.", captchaWidget ? 0.97 : 0.86);
  }

  // MFA: one-time-code field, or an explicit two-factor / verification-code prompt.
  if (otpFields.length) {
    return result("mfa", "A one-time code / multi-factor authentication field is visible.", 0.96);
  }
  if (dialogHas(MFA_PROMPT) || promptHas(MFA_PROMPT)) {
    add("mfa_prompt");
    return result("mfa", "A multi-factor authentication prompt is visible.", 0.9);
  }

  // Login: visible password field is the strongest signal.
  if (passwordFields.length) {
    return result("login", "A password field is visible on the page.", 0.97);
  }

  // Consent: cookie/privacy/consent modal or banner.
  const consentDialog = dialogs.some((dialog) => CONSENT_TEXT.test(textOfDialog(dialog)));
  const consentBanner = !dialogs.length && CONSENT_TEXT.test(bodyText) && buttons.some((label) => /\b(accept|agree|reject|decline|manage|allow all)\b/i.test(label));
  if (consentDialog || consentBanner) {
    add("consent_dialog");
    return result("consent", "A cookie, privacy, or consent dialog is visible.", consentDialog ? 0.92 : 0.78);
  }

  // Authentication wall URL (only when no more specific login/MFA/CAPTCHA signal won above).
  if (authUrl) {
    if (dialogHas(LOGIN_PROMPT) || promptHas(LOGIN_PROMPT) || LOGIN_PROMPT.test(bodyText)) add("login_prompt");
    return result("auth_wall", `The page URL is an authentication wall (${authUrl.pathname}).`, signals.includes("login_prompt") ? 0.85 : 0.72);
  }

  // Login prompt dialog or login form (email/username + sign-in heading/button) without a password field yet.
  const loginDialog = dialogHas(LOGIN_PROMPT);
  const loginForm = promptHas(LOGIN_PROMPT) && textFields.some((field) => CREDENTIAL_FIELD_HINT.test([field.name, field.id, field.autocomplete, field.label, field.placeholder, field.type].join(" "))) && buttons.some((label) => SUBMIT_BUTTON_HINT.test(label));
  if (loginDialog || loginForm) {
    add("login_prompt");
    return result("login", "A sign-in prompt is visible on the page.", loginDialog ? 0.88 : 0.8);
  }

  // Permission / security prompt dialog (after login/auth checks so a "session expired / sign in
  // again" modal is classified as login rather than a generic permission prompt).
  if (dialogHas(PERMISSION_TEXT)) {
    add("permission_dialog");
    return result("permission", "A permission or security prompt dialog is visible.", 0.88);
  }

  return none();
}

/**
 * In-page snapshot script (isolated world). Collects structural metadata only; never reads input values,
 * cookies, or storage, and never throws.
 */
function takeoverSnapshotScript() {
  return `(() => {
  try {
    const clean = (value) => String(value == null ? "" : value).replace(/\\s+/g, " ").trim();
    const visible = (el) => {
      if (!el || !el.isConnected) return false;
      if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
      let style;
      try { style = getComputedStyle(el); } catch { return false; }
      if (!style || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      if (style.opacity !== "" && Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };
    const rootOf = (el) => (el && typeof el.getRootNode === "function" ? el.getRootNode() : null);
    const byId = (el, id) => {
      const root = rootOf(el);
      if (root && typeof root.getElementById === "function") return root.getElementById(id);
      return document.getElementById(id);
    };
    const labelOf = (el) => {
      let text = el.getAttribute("aria-label") || "";
      if (!clean(text)) {
        const labelledBy = el.getAttribute("aria-labelledby");
        if (labelledBy) text = labelledBy.split(/\\s+/).map((id) => { const node = byId(el, id); return node ? (node.innerText || node.textContent || "") : ""; }).join(" ");
      }
      if (!clean(text) && el.labels && el.labels.length) text = [...el.labels].map((label) => label.innerText || label.textContent || "").join(" ");
      if (!clean(text)) text = el.getAttribute("placeholder") || el.getAttribute("title") || "";
      return clean(text).slice(0, 120);
    };
    const fieldMeta = (el) => ({
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute("type") || (el.tagName === "INPUT" ? "text" : "")).toLowerCase().slice(0, 40),
      name: clean(el.getAttribute("name")).slice(0, 80),
      id: clean(el.getAttribute("id")).slice(0, 80),
      autocomplete: clean(el.getAttribute("autocomplete")).toLowerCase().slice(0, 80),
      placeholder: clean(el.getAttribute("placeholder")).slice(0, 80),
      label: labelOf(el),
    });
    const all = [];
    const visit = (root) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      let nodes;
      try { nodes = root.querySelectorAll("*"); } catch { return; }
      for (const el of nodes) {
        all.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(document);
    const passwordFields = [], otpFields = [], textFields = [];
    const otpPattern = ${OTP_FIELD_HINT.toString()};
    for (const el of all) {
      if (el.tagName !== "INPUT" || !visible(el)) continue;
      const meta = fieldMeta(el);
      if (meta.type === "password" || /current-password|new-password/.test(meta.autocomplete)) {
        if (passwordFields.length < 12) passwordFields.push(meta);
        continue;
      }
      const hay = [meta.name, meta.id, meta.autocomplete, meta.placeholder, meta.label].join(" ");
      if (meta.autocomplete === "one-time-code" || otpPattern.test(hay)) {
        if (otpFields.length < 12) otpFields.push(meta);
        continue;
      }
      if (["text", "email", "tel", "number", "search", ""].includes(meta.type) && (meta.name || meta.id || meta.label || meta.placeholder)) {
        if (textFields.length < 20) textFields.push(meta);
      }
    }
    const captchaMatches = [];
    for (const el of all) {
      if (captchaMatches.length >= 8 || !visible(el)) continue;
      const tag = el.tagName;
      const src = clean(el.getAttribute("src")).toLowerCase();
      const title = clean(el.getAttribute("title")).toLowerCase();
      const meta = (clean(el.getAttribute("class")) + " " + clean(el.getAttribute("id")) + " " + clean(el.getAttribute("name"))).toLowerCase();
      let hint = null;
      if (tag === "IFRAME" && /recaptcha|hcaptcha|turnstile|captcha/.test(src + " " + title)) hint = "captcha_iframe";
      else if (el.hasAttribute("data-sitekey")) hint = "captcha_sitekey";
      else if (/g-recaptcha|h-captcha|cf-turnstile|captcha/.test(meta)) hint = "captcha_widget";
      if (hint) captchaMatches.push({ hint, tag: tag.toLowerCase(), id: clean(el.getAttribute("id")).slice(0, 80), title: clean(el.getAttribute("title")).slice(0, 80) });
    }
    const bodyText = clean(document.body ? (document.body.innerText || "") : "").slice(0, 4000);
    const captchaText = /(?:i'?m not a robot|verify you are human|complete the security check|solve the captcha|are you a robot|human verification)/i.test(bodyText);
    const captcha = { found: captchaMatches.length > 0 || captchaText, matches: captchaMatches, text: captchaText };

    const dialogs = [];
    const seenDialogs = new Set();
    const addDialog = (el) => {
      if (!el || seenDialogs.has(el) || dialogs.length >= 16 || !visible(el)) return;
      seenDialogs.add(el);
      const buttons = [];
      let controls = [];
      try { controls = [...el.querySelectorAll('button, [role="button"], a[href], input[type="submit"], input[type="button"]')]; } catch { controls = []; }
      for (const control of controls) {
        if (buttons.length >= 20 || !visible(control)) continue;
        const type = (control.getAttribute("type") || "").toLowerCase();
        const label = control.tagName === "INPUT" && /^(submit|button)$/.test(type)
          ? clean(control.getAttribute("aria-label") || control.getAttribute("title"))
          : clean(control.innerText || control.textContent || control.getAttribute("aria-label") || control.getAttribute("title"));
        if (label) buttons.push(label.slice(0, 100));
      }
      dialogs.push({
        role: clean(el.getAttribute("role")).slice(0, 40),
        modal: el.getAttribute("aria-modal") === "true" || el.tagName === "DIALOG",
        label: clean(el.getAttribute("aria-label")).slice(0, 120),
        text: clean(el.innerText || el.textContent || "").slice(0, 600),
        buttons,
      });
    };
    for (const el of all) {
      if (dialogs.length >= 16) break;
      if (!visible(el) || typeof el.matches !== "function") continue;
      let isDialog = false;
      try { isDialog = el.matches('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]'); } catch { isDialog = false; }
      if (isDialog) addDialog(el);
    }
    for (const el of all) {
      if (dialogs.length >= 16) break;
      if (!visible(el)) continue;
      const meta = (clean(el.getAttribute("class")) + " " + clean(el.getAttribute("id"))).toLowerCase();
      if (!/cookie|consent|privacy|gdpr|onetrust|cookiebot/.test(meta)) continue;
      let style;
      try { style = getComputedStyle(el); } catch { continue; }
      const rect = el.getBoundingClientRect();
      if (rect.width * rect.height < 2000) continue;
      if (style.position !== "fixed" && style.position !== "sticky" && el.getAttribute("role") !== "dialog") continue;
      addDialog(el);
    }
    for (const el of all) {
      if (dialogs.length >= 16) break;
      if (!visible(el)) continue;
      const meta = (clean(el.getAttribute("class")) + " " + clean(el.getAttribute("id"))).toLowerCase();
      if (!/modal|dialog|popup|banner/.test(meta)) continue;
      let style;
      try { style = getComputedStyle(el); } catch { continue; }
      if (!(style.position === "fixed" || style.position === "absolute" || style.position === "sticky" || el.getAttribute("role") === "dialog")) continue;
      const text = clean(el.innerText || el.textContent || "");
      if (text.length < 8 || text.length > 2000) continue;
      if (!/cookie|privacy|consent|permission|allow|authorize|sign in|log in|verify|security|two-factor|authentication/i.test(text)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width * rect.height < 2000) continue;
      addDialog(el);
    }

    const headings = [], buttons = [];
    for (const el of all) {
      if (!visible(el)) continue;
      if (headings.length < 30 && /^H[1-3]$/.test(el.tagName)) {
        const text = clean(el.innerText || el.textContent).slice(0, 160);
        if (text) headings.push(text);
      }
      if (buttons.length < 60) {
        const type = (el.getAttribute("type") || "").toLowerCase();
        const isButton = el.tagName === "BUTTON" || el.getAttribute("role") === "button" || (el.tagName === "INPUT" && /^(submit|button)$/.test(type));
        if (isButton) {
          const text = el.tagName === "INPUT" ? clean(el.getAttribute("aria-label") || el.getAttribute("title")).slice(0, 120) : clean(el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("title")).slice(0, 120);
          if (text) buttons.push(text);
        }
      }
    }

    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    let focused = null;
    if (active && active !== document.body && active !== document.documentElement) {
      const tag = active.tagName.toLowerCase();
      const type = (active.getAttribute("type") || "").toLowerCase().slice(0, 40);
      const form = active.form || (typeof active.closest === "function" ? active.closest("form") : null);
      let dialog = null;
      try { dialog = typeof active.closest === "function" ? active.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog') : null; } catch { dialog = null; }
      const ownLabel = labelOf(active) || (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ? "" : clean(active.innerText || active.textContent || "").slice(0, 120));
      focused = {
        tag,
        type,
        name: clean(active.getAttribute("name")).slice(0, 80),
        id: clean(active.getAttribute("id")).slice(0, 80),
        autocomplete: clean(active.getAttribute("autocomplete")).toLowerCase().slice(0, 80),
        placeholder: clean(active.getAttribute("placeholder")).slice(0, 80),
        label: ownLabel.slice(0, 120),
        formAction: form ? clean(form.getAttribute("action")).slice(0, 200) : "",
        formMethod: form ? clean(form.getAttribute("method") || "get").toLowerCase().slice(0, 20) : "",
        formText: form ? clean(form.innerText || "").slice(0, 300) : "",
        inDialog: !!dialog,
        dialogRole: dialog ? clean(dialog.getAttribute("role")).slice(0, 40) : "",
        dialogLabel: dialog ? clean(dialog.getAttribute("aria-label")).slice(0, 120) : "",
        dialogText: dialog ? clean(dialog.innerText || "").slice(0, 300) : "",
      };
    }
    return { url: String(location.href || ""), title: String(document.title || "").slice(0, 200), passwordFields, otpFields, textFields, captcha, dialogs, headings, buttons, text: bodyText, focused };
  } catch (error) {
    return { error: String(error && error.message || error) };
  }
})()`;
}

module.exports = { classifyTakeoverSnapshot, takeoverSnapshotScript, authWallFromUrl, AUTH_URL_SEGMENT };
