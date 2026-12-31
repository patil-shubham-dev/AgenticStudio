"use strict";

// App-specific Windows interaction profiles.
// Pure, deterministic lookup over process names and window titles with explicit
// safety classifications. Secure surfaces (UAC, credential prompts, password
// managers) fail closed: blocked for agent entry or handed to the user.

const PROFILE_VERSION = 1;
const MAX_TEXT = 240;

const RISK_BY_ACTION = Object.freeze({
  readOnly: /^(read|inspect|screenshot|list|observe|snapshot|get|verify|wait|find|probe)/,
  low: /^(hover|scroll|move|wheel|focus|tab)/,
  medium: /^(navigate|type|type_text|press|click|open|select|drag|fill|launch|menu|set_value|paste)/,
  high: /^(send|submit|publish|delete|remove|purchase|buy|pay|upload|download|save|permission|share|invite|install|uninstall|execute|run|eval|close|quit|format)/,
});

const DEFAULT_PROFILE = Object.freeze({
  id: "generic-windows-app",
  title: "Generic Windows application",
  category: "generic",
  processNames: Object.freeze([]),
  titlePatterns: Object.freeze([]),
  targeting: "uia-first",
  waitForWindowMs: 4000,
  settleMs: 350,
  sensitive: false,
  blocked: false,
  blockedActions: Object.freeze([]),
  approvalActions: Object.freeze(["send", "submit", "delete", "purchase", "install", "uninstall", "format"]),
  hints: Object.freeze([
    "Re-observe after every window transition before acting.",
    "Prefer UI Automation element targets over raw coordinates.",
  ]),
});

const PROFILES = Object.freeze([
  {
    id: "windows-security",
    title: "Windows Security / UAC prompt",
    category: "secure-prompt",
    processNames: ["consent.exe", "CredentialUIBroker.exe", "LogonUI.exe", "SecurityHealthHost.exe"],
    titlePatterns: [/user account control/i, /windows security/i, /credential prompt/i],
    targeting: "blocked",
    waitForWindowMs: 0,
    settleMs: 0,
    sensitive: true,
    blocked: true,
    blockedActions: ["*"],
    approvalActions: [],
    hints: ["Secure operating-system prompts are never automated. Ask the user to complete the prompt."],
  },
  {
    id: "password-manager",
    title: "Password manager",
    category: "sensitive",
    processNames: ["1Password.exe", "Bitwarden.exe", "KeePassXC.exe", "KeePass.exe", "LastPass.exe"],
    titlePatterns: [/1password/i, /bitwarden/i, /keepass/i, /password manager/i],
    targeting: "user-takeover",
    waitForWindowMs: 3000,
    settleMs: 250,
    sensitive: true,
    blocked: false,
    blockedActions: ["*read"],
    approvalActions: ["*"],
    hints: ["The user enters vault credentials and secrets. The agent may only wait for the user to finish."],
  },
  {
    id: "excel",
    title: "Microsoft Excel",
    category: "office",
    processNames: ["EXCEL.EXE"],
    titlePatterns: [/excel/i],
    targeting: "uia-first",
    waitForWindowMs: 6000,
    settleMs: 450,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "send", "submit", "publish", "run", "execute", "install", "save-as", "upload"],
    hints: [
      "Prefer cell/range UI Automation targets and keyboard shortcuts over coordinate clicks.",
      "Macro prompts, protected-view banners and external-link dialogs need user takeover.",
      "Re-read the sheet range after each edit to verify the value.",
    ],
  },
  {
    id: "word",
    title: "Microsoft Word",
    category: "office",
    processNames: ["WINWORD.EXE"],
    titlePatterns: [/word/i],
    targeting: "uia-first",
    waitForWindowMs: 6000,
    settleMs: 400,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "send", "submit", "publish", "upload"],
    hints: ["Use document text targets/outline navigation; verify insertion point before typing.", "Sign-in and protected-view prompts belong to the user."],
  },
  {
    id: "outlook",
    title: "Microsoft Outlook",
    category: "communication",
    processNames: ["OUTLOOK.EXE"],
    titlePatterns: [/outlook/i],
    targeting: "uia-first",
    waitForWindowMs: 8000,
    settleMs: 500,
    sensitive: false,
    blocked: false,
    blockedActions: ["delete-folder"],
    approvalActions: ["send", "submit", "delete", "publish", "forward", "upload"],
    hints: ["Sending mail always requires explicit approval immediately before Send.", "Expand folders and inspect the message list before opening."],
  },
  {
    id: "powerpoint",
    title: "Microsoft PowerPoint",
    category: "office",
    processNames: ["POWERPNT.EXE"],
    titlePatterns: [/powerpoint/i],
    targeting: "uia-first",
    waitForWindowMs: 6000,
    settleMs: 450,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "send", "submit", "publish", "upload"],
    hints: ["Select slides by UI Automation name; verify the active slide after transitions."],
  },
  {
    id: "vscode",
    title: "Visual Studio Code",
    category: "development",
    processNames: ["Code.exe", "Code - Insiders.exe", "VSCodium.exe"],
    titlePatterns: [/visual studio code/i, /vscodium/i],
    targeting: "keyboard-mixed",
    waitForWindowMs: 5000,
    settleMs: 300,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "run", "execute", "install", "publish", "push", "upload"],
    hints: [
      "Prefer the command palette and quick open over coordinate clicks.",
      "Trust dialogs and terminal prompts are sensitive: show the user the exact command.",
    ],
  },
  {
    id: "windows-terminal",
    title: "Windows Terminal",
    category: "terminal",
    processNames: ["WindowsTerminal.exe", "wt.exe", "powershell.exe", "pwsh.exe", "cmd.exe"],
    titlePatterns: [/windows terminal/i, /powershell/i, /command prompt/i],
    targeting: "keyboard-mixed",
    waitForWindowMs: 4000,
    settleMs: 250,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["run", "execute", "delete", "install", "uninstall", "format", "send", "submit"],
    hints: ["Read the terminal buffer before typing.", "Commands with destructive flags always require fresh approval."],
  },
  {
    id: "file-explorer",
    title: "File Explorer",
    category: "files",
    processNames: ["explorer.exe"],
    titlePatterns: [/file explorer/i, /^.* - File Explorer$/i],
    targeting: "uia-first",
    waitForWindowMs: 3000,
    settleMs: 300,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "rename", "move", "copy", "extract", "run", "execute"],
    hints: ["Address bar navigation plus item names is more reliable than coordinates.", "Confirm target path in the address bar before file operations."],
  },
  {
    id: "browser-chrome",
    title: "Google Chrome",
    category: "browser",
    processNames: ["chrome.exe"],
    titlePatterns: [/google chrome/i, / - Google Chrome$/i],
    targeting: "uia-first",
    waitForWindowMs: 4000,
    settleMs: 300,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["submit", "send", "delete", "purchase", "download", "upload", "install"],
    hints: ["Prefer browser-native Preview tools when the task is web-based.", "Password and payment pages require user takeover."],
  },
  {
    id: "browser-edge",
    title: "Microsoft Edge",
    category: "browser",
    processNames: ["msedge.exe"],
    titlePatterns: [/microsoft.*edge/i, / - Microsoft.*Edge$/i],
    targeting: "uia-first",
    waitForWindowMs: 4000,
    settleMs: 300,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["submit", "send", "delete", "purchase", "download", "upload", "install"],
    hints: ["Prefer browser-native Preview tools when the task is web-based.", "Password and payment pages require user takeover."],
  },
  {
    id: "notepad",
    title: "Notepad",
    category: "text",
    processNames: ["notepad.exe"],
    titlePatterns: [/notepad/i],
    targeting: "keyboard-mixed",
    waitForWindowMs: 2500,
    settleMs: 200,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["delete", "save-as", "upload", "send"],
    hints: ["Type into the editor control and verify the document title for unsaved markers."],
  },
  {
    id: "teams",
    title: "Microsoft Teams",
    category: "communication",
    processNames: ["ms-teams.exe", "Teams.exe", "MSTeams.exe"],
    titlePatterns: [/microsoft teams/i, /teams/i],
    targeting: "uia-first",
    waitForWindowMs: 7000,
    settleMs: 450,
    sensitive: false,
    blocked: false,
    blockedActions: [],
    approvalActions: ["send", "submit", "delete", "share", "upload", "call", "meet"],
    hints: ["Sending a message or starting a call requires explicit approval."],
  },
].map((profile) => Object.freeze({
  ...profile,
  processNames: Object.freeze(profile.processNames.map((name) => name.toLowerCase())),
  titlePatterns: Object.freeze(profile.titlePatterns.map((re) => new RegExp(re.source, re.flags))),
  blockedActions: Object.freeze([...profile.blockedActions]),
  approvalActions: Object.freeze([...profile.approvalActions]),
  hints: Object.freeze([...profile.hints]),
})));

function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function normalizeProcessName(value) {
  const base = cleanText(value, 240).replace(/^.*[\\/]/, "").toLowerCase();
  if (!base) return "";
  return base.endsWith(".exe") ? base : `${base}.exe`;
}

function normalizeActionType(value) {
  return cleanText(value, 64).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_");
}

function riskForAction(type) {
  const action = normalizeActionType(type);
  if (!action) return "high";
  if (RISK_BY_ACTION.readOnly.test(action)) return "readOnly";
  if (RISK_BY_ACTION.low.test(action)) return "low";
  if (RISK_BY_ACTION.high.test(action)) return "high";
  if (RISK_BY_ACTION.medium.test(action)) return "medium";
  return "high";
}

function actionMatchesRule(type, rule) {
  const action = normalizeActionType(type);
  const raw = cleanText(rule, 64).toLowerCase();
  if (!raw) return false;
  if (raw === "*") return true;
  if (raw.startsWith("*")) return action.startsWith(raw.slice(1)) || action.endsWith(raw.slice(1));
  if (raw.endsWith("*")) return action.startsWith(raw.slice(0, -1));
  return action === raw;
}

function matchWindowsAppProfile(input = {}) {
  const raw = typeof input === "string" ? { processName: input } : (input && typeof input === "object" ? input : {});
  const processName = normalizeProcessName(raw.processName ?? raw.executable ?? raw.appId ?? raw.app ?? "");
  const title = cleanText(raw.title ?? raw.windowTitle ?? "", MAX_TEXT);
  let best = null;
  let bestScore = 0;
  let matchedBy = null;
  for (const profile of PROFILES) {
    let score = 0;
    let by = null;
    if (processName && profile.processNames.includes(processName)) {
      score += 100;
      by = "process";
    }
    if (title) {
      for (const pattern of profile.titlePatterns) {
        if (pattern.test(title)) {
          score += by === "process" ? 20 : 50;
          by = by ? "process+title" : "title";
          break;
        }
      }
    }
    if (score > bestScore) {
      best = profile;
      bestScore = score;
      matchedBy = by;
    }
  }
  if (!best) {
    return { matched: false, profile: DEFAULT_PROFILE, matchedBy: null, processName, title, risk: null };
  }
  return {
    matched: true,
    profile: best,
    matchedBy,
    processName,
    title,
    risk: riskForAction(raw.action || raw.type || "click"),
  };
}

function publicProfile(profile) {
  return {
    id: profile.id,
    title: profile.title,
    category: profile.category,
    processNames: [...profile.processNames],
    titlePatterns: profile.titlePatterns.map((re) => re.source),
    targeting: profile.targeting,
    waitForWindowMs: profile.waitForWindowMs,
    settleMs: profile.settleMs,
    sensitive: profile.sensitive,
    blocked: profile.blocked,
    blockedActions: [...profile.blockedActions],
    approvalActions: [...profile.approvalActions],
    hints: [...profile.hints],
  };
}

function listWindowsAppProfiles() {
  return [publicProfile(DEFAULT_PROFILE), ...PROFILES.map(publicProfile)];
}

function evaluateWindowsProfile(input = {}) {
  const match = matchWindowsAppProfile(input);
  const profile = match.profile;
  const action = normalizeActionType(input.action ?? input.type ?? "click");
  const risk = riskForAction(action);
  if (profile.blocked) {
    return {
      profileId: profile.id,
      matched: match.matched,
      decision: "blocked",
      code: "secure_prompt_blocked",
      reason: "This Windows secure prompt is never automated. Ask the user to complete it.",
      risk,
      requiresApproval: false,
      requiresTakeover: true,
      extension: null,
    };
  }
  if (profile.sensitive) {
    return {
      profileId: profile.id,
      matched: match.matched,
      decision: "takeover",
      code: "sensitive_app_takeover",
      reason: "This application holds secrets or credentials; the user must enter them.",
      risk,
      requiresApproval: false,
      requiresTakeover: true,
      extension: null,
    };
  }
  if (profile.blockedActions.some((rule) => actionMatchesRule(action, rule))) {
    return {
      profileId: profile.id,
      matched: match.matched,
      decision: "deny",
      code: "profile_action_blocked",
      reason: `Action ${action} is blocked for ${profile.title}.`,
      risk,
      requiresApproval: false,
      requiresTakeover: false,
      extension: null,
    };
  }
  const needsApproval = risk === "high" ||
    profile.approvalActions.some((rule) => actionMatchesRule(action, rule)) ||
    (risk === "medium" && input.approvalLevel === "strict");
  return {
    profileId: profile.id,
    matched: match.matched,
    decision: needsApproval ? "approval" : "allow",
    code: needsApproval ? "profile_approval_required" : "profile_allowed",
    reason: needsApproval
      ? `${profile.title} requires approval for ${action}.`
      : `${profile.title} allows ${action} under its interaction profile.`,
    risk,
    requiresApproval: needsApproval,
    requiresTakeover: false,
    extension: {
      targeting: profile.targeting,
      waitForWindowMs: profile.waitForWindowMs,
      settleMs: profile.settleMs,
      hints: [...profile.hints],
    },
  };
}

module.exports = {
  PROFILE_VERSION,
  DEFAULT_PROFILE,
  PROFILES,
  normalizeProcessName,
  riskForAction,
  matchWindowsAppProfile,
  listWindowsAppProfiles,
  evaluateWindowsProfile,
};
