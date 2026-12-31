/** Turn-level routing for Agentic Studio's native browser and desktop controls. */
const BROWSER = [
  /\b(?:native\s+)?(?:preview\s+)?browser\b/i,
  /\bpreview\s+(?:pane|tab|browser|page|tools?)\b/i,
  /\b(?:open|visit|navigate|inspect|read|click|type)\b.{0,80}\b(?:website|web\s*page|url|github|browser|preview)\b/i,
  /\b(?:github|gitlab|google|linkedin|twitter|x\.com)\b/i,
  /\b(?:login|log\s*in|sign\s*in|mfa|captcha)\b.{0,80}\b(?:browser|website|github|page|preview)\b/i,
]
const COMPUTER = [
  /\b(?:native\s+)?computer\s+use\b/i,
  /\bwindows?\s+computer\s+use\b/i,
  /\b(?:desktop|screen)\s+(?:control|automation|interaction)\b/i,
  /\b(?:open|control|click|type|inspect)\b.{0,80}\b(?:notepad|calculator|file explorer|desktop app|application window)\b/i,
  /\b(?:app_screenshot|app_click|app_type|request_access|list_apps|list_windows)\b/i,
]
export const NATIVE_BLOCKED_TOOLS = Object.freeze(['execute', 'bash', 'shell', 'terminal', 'run_command', 'computer'])
const textOf = (input) => typeof input === 'string' ? input : Array.isArray(input) ? input.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n') : ''
export function detectInteractionMode(input) {
  const text = textOf(input).trim()
  if (!text) return null
  if (COMPUTER.some((pattern) => pattern.test(text))) return 'computer'
  if (BROWSER.some((pattern) => pattern.test(text))) return 'browser'
  return null
}
export function interactionInstruction(mode) {
  if (mode === 'browser') return 'ROUTING POLICY: This is a browser-control task. Use Agentic Studio native Preview tools directly (preview_start, navigate, read_page/get_page_text, screenshot, preview_takeover, and preview_verify). Action receipts are shown by the Agentic Studio UI; do not invent a receipt tool. Do not call execute, bash, shell, terminal, run_command, browser.* or webfetch. Observe, act once, re-observe, and verify. For login, MFA, CAPTCHA, consent, or sensitive input, call preview_takeover and wait for explicit user return; never request secrets in chat.'
  if (mode === 'computer') return "ROUTING POLICY: This is a Windows Computer Use task. Use Agentic Studio native Computer Use tools directly (list_apps, list_granted_applications, request_access, app_list_windows, app_screenshot, app_click, app_type, app_key, app_scroll, app_release, and release_full_control). Do not call execute, bash, shell, terminal, run_command, browser.* or webfetch. Observe, perform one action, refresh the observation, and verify. Stop for credentials, OTPs, security prompts, CAPTCHA, or consequential submission and hand control to the user; never request secrets in chat."
  return null
}
export function isBlockedInteractionTool(tool, mode) {
  return (mode === 'browser' || mode === 'computer') && NATIVE_BLOCKED_TOOLS.includes(String(tool || '').trim().toLowerCase())
}
export function interactionSelection(current, mode) {
  if (mode !== 'browser' && mode !== 'computer') return current ?? null
  return { disabled: [...new Set([...(current?.disabled ?? []), ...NATIVE_BLOCKED_TOOLS])], disabledServers: [...(current?.disabledServers ?? [])] }
}
