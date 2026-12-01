// Agentic Studio Bridge — service worker.
// Holds the native messaging port to com.openclaude.chrome_bridge (app/electron/browser/native-host.cjs) and answers
// the app's execute_tool requests. Messages are { method, params, tool_use_id } (see app/electron/browser/protocol.cjs).
// An open native port keeps this worker alive; when it drops, the worker reconnects with backoff.
// Tools: navigate, read_page, find, form_input, computer, javascript_tool, browser_batch, tabs_create, tabs_context
// (tabs.js picks the tab and runs content.js in it; refs.js keeps the refs' copy). tools/list answers with the same
// catalog the app validates (catalog.cjs); it is declared here, next to the implementations, so names cannot drift.
import { ToolError } from "./errors.js";
import { navigate, resolveTab, inPage, setCurrentTab, settleAfterAction, tabsCreate, tabsContext, assertTabSite } from "./tabs.js";
import { withRefs, record, checkRef } from "./refs.js";
import { runReadOnly } from "./script.js";

const HOST_NAME = "com.openclaude.chrome_bridge";
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 60_000;

let port = null;
let retryMs = RETRY_MIN_MS;
let retryTimer = null;

function intArg(value, name, { min, max, fallback }) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new ToolError("bad_request", `${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

/** A content.js operation that hands out refs, under the ref counter's lock. replace: read_page voids the tab's old refs. */
async function withPageRefs(tab, op, args, { replace }) {
  return withRefs(async (startAt) => {
    const out = await inPage(tab, op, { ...args, startAt });
    if (out.error) throw new ToolError(out.error.code ?? "page_error", out.error.message ?? "The page couldn't do that.");
    record(tab.id, out.refs, out.nextRef, { replace });
    setCurrentTab(tab.id);
    return { tabId: tab.id, ...out.result };
  });
}

/** A content.js operation that hands out no refs; the ref it names must be from this tab's latest read_page/find. */
async function inPageTool(tab, op, args) {
  const out = await inPage(tab, op, args);
  if (out.error) throw new ToolError(out.error.code ?? "page_error", out.error.message ?? "The page couldn't do that.");
  setCurrentTab(tab.id);
  return { tabId: tab.id, ...out.result };
}

const MAX_BATCH = 50;
const COMPUTER_ACTIONS = new Set(["left_click", "right_click", "double_click", "type", "key", "scroll", "hover"]);

// The extension's own tools/list catalog: the same names, arguments, and limits the implementations below enforce.
// Static descriptions only — never page content, URLs, or tokens.
const TAB_ID = { type: "integer", minimum: 0, description: "The target tab; omitted, the current tab (tabs.js)." };
// The tools browser_batch may run (not itself, not ping). assertCatalogMatchesTools() below fails startup if this,
// the catalog, and `tools` drift apart.
const BATCHABLE_TOOL_NAMES = Object.freeze(["navigate", "tabs_create", "tabs_context", "read_page", "find", "form_input", "computer", "javascript_tool"]);
const TOOL_CATALOG = Object.freeze([
  {
    name: "ping",
    description: "Check that the Chrome bridge extension is alive. Returns the extension id, version, and time.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "navigate",
    description: "Open a URL in a tab and wait for it to load.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "The http(s) URL to open." }, tabId: TAB_ID },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "tabs_create",
    description: "Open a new tab, optionally at a URL.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "The http(s) URL to open." }, active: { type: "boolean" } },
      additionalProperties: false,
    },
  },
  {
    name: "tabs_context",
    description: "List this window's tabs: ids, URLs, titles, and which tab is current.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_page",
    description: "Read the page's accessibility tree. Interactive elements get refs for form_input and computer.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: TAB_ID,
        filter: { type: "string", enum: ["all", "interactive"] },
        depth: { type: "integer", minimum: 1, maximum: 100 },
        ref_id: { type: "string", description: "Read only this ref's subtree." },
        max_chars: { type: "integer", minimum: 1000, maximum: 500000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "find",
    description: "Find elements by text or role on the page. Matches get refs.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text or role to look for." },
        tabId: TAB_ID,
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "form_input",
    description: "Set a form field's value by ref from the latest read_page or find.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "A ref from this tab's latest read_page or find." },
        value: { type: ["string", "boolean", "number"] },
        tabId: TAB_ID,
      },
      required: ["ref", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "computer",
    description: "Click, type, key, hover, or scroll on the page, by ref or viewport coordinate.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...COMPUTER_ACTIONS] },
        ref: { type: "string", description: "A ref from this tab's latest read_page or find." },
        coordinate: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        text: { type: "string", description: "Text to type, or the key for action key." },
        modifiers: { type: "array", items: { type: "string" } },
        scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
        scroll_amount: { type: "integer", minimum: 1, maximum: 20, default: 3 },
        tabId: TAB_ID,
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "javascript_tool",
    description: "Run read-only JavaScript in the page's own context and return its value.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        tabId: TAB_ID,
        timeout_ms: { type: "integer", minimum: 100, maximum: 60000, default: 10000 },
      },
      required: ["code"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_batch",
    description: `Run up to ${MAX_BATCH} tool steps in one round trip; stops at the first failure.`,
    inputSchema: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          minItems: 1,
          maxItems: MAX_BATCH,
          items: {
            type: "object",
            properties: {
              name: { type: "string", enum: BATCHABLE_TOOL_NAMES, description: "A tool that may run in a batch." },
              input: { type: "object" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
      },
      required: ["actions"],
      additionalProperties: false,
    },
  },
]);

// Tools the app can run here, by name: async (args, ctx) → result (JSON); ctx.allowedHosts limits the sites they act on
// (sites.js), ctx.signal is aborted when the app cancels the call. A thrown error with .code becomes {error: {code, message, …data}}.
const tools = {
  async ping() {
    return { pong: true, extensionId: chrome.runtime.id, version: chrome.runtime.getManifest().version, at: Date.now() };
  },

  // navigate(url, tabId?) → { tabId, url, title, status }
  navigate: (args, ctx) => navigate(args, ctx),

  // tabs_create(url?, active?) → { tabId, url, title, status, active }
  tabs_create: (args, ctx) => tabsCreate(args, ctx),

  // tabs_context() → { currentTabId, windows: [{ windowId, tabs: [{tabId, url, title, active, current, openedByBridge, status}] }] }
  tabs_context: () => tabsContext(),

  // read_page(tabId?, filter?, depth?, ref_id?, max_chars?) → { tabId, title, url, tree, refCount, truncated }
  async read_page(args, ctx) {
    const tab = await resolveTab(args.tabId);
    await assertTabSite(tab, ctx);
    const filter = args.filter ?? "all";
    if (filter !== "all" && filter !== "interactive") throw new ToolError("bad_request", 'filter is "all" or "interactive".');
    const depth = intArg(args.depth, "depth", { min: 1, max: 100, fallback: 15 });
    const maxChars = intArg(args.max_chars, "max_chars", { min: 1000, max: 500_000, fallback: 50_000 });
    const refId = args.ref_id ?? null;
    if (refId !== null) checkRef(tab.id, refId);
    return withPageRefs(tab, "read_page", { filter, depth, maxChars, refId }, { replace: true });
  },

  // find(query, tabId?) → { tabId, query, matches: [{ref, role, name, interactive, text}], total }
  async find(args, ctx) {
    if (typeof args.query !== "string" || !args.query.trim()) throw new ToolError("bad_request", "query is required.");
    const tab = await resolveTab(args.tabId);
    await assertTabSite(tab, ctx);
    const limit = intArg(args.limit, "limit", { min: 1, max: 100, fallback: 20 });
    return withPageRefs(tab, "find", { query: args.query, limit }, { replace: false });
  },

  // form_input(ref, value, tabId?) → { tabId, ref, role, name, value | checked, events }
  async form_input(args, ctx) {
    const tab = await resolveTab(args.tabId);
    await assertTabSite(tab, ctx);
    checkRef(tab.id, args.ref);
    if (args.value === undefined || args.value === null) throw new ToolError("bad_request", "value is required.");
    return inPageTool(tab, "form_input", { ref: args.ref, value: args.value });
  },

  // computer(action, ref?, coordinate?, text?, modifiers?, scroll_direction?, scroll_amount?, tabId?)
  // A ref is used when given (coordinate is then ignored); a coordinate only when there's no ref.
  async computer(args, ctx) {
    if (!COMPUTER_ACTIONS.has(args.action)) throw new ToolError("bad_request", `action is one of ${[...COMPUTER_ACTIONS].join(", ")}.`);
    const tab = await resolveTab(args.tabId);
    await assertTabSite(tab, ctx);
    const ref = args.ref ?? null;
    if (ref !== null) checkRef(tab.id, ref);
    const coordinate = ref === null ? args.coordinate ?? null : null;
    if (coordinate !== null && !(Array.isArray(coordinate) && coordinate.length === 2 && coordinate.every(Number.isFinite))) throw new ToolError("bad_request", "coordinate is [x, y] in the page's viewport pixels.");
    const amount = intArg(args.scroll_amount, "scroll_amount", { min: 1, max: 20, fallback: 3 });
    const before = tab.url, startedAt = Date.now();
    const result = await inPageTool(tab, "computer", { action: args.action, ref, coordinate, text: args.text, modifiers: args.modifiers, scroll_direction: args.scroll_direction, scroll_amount: amount });
    if (ref !== null && args.coordinate !== undefined) result.note = "coordinate ignored: the ref was used.";
    // A click or key may have started a navigation: wait for it, so the next read_page sees the new page.
    if (args.action !== "scroll" && args.action !== "hover") {
      const navigated = await settleAfterAction(tab.id, before, startedAt);
      if (navigated) result.navigated = navigated;
    }
    return result;
  },

  // javascript_tool(code, tabId?) → { tabId, type, value }: read-only, in the page's own context (script.js).
  async javascript_tool(args, ctx) {
    const tab = await resolveTab(args.tabId);
    await assertTabSite(tab, ctx);
    const timeoutMs = intArg(args.timeout_ms, "timeout_ms", { min: 100, max: 60_000, fallback: 10_000 });
    const result = await runReadOnly(tab, args.code, { timeoutMs });
    setCurrentTab(tab.id);
    return { tabId: tab.id, ...result };
  },

  // browser_batch(actions: [{name, input}]) runs the steps here, one after another, in a single round trip with the app.
  // It stops at the first failure. → { steps: [{name, ok, result | error}], completed, failed? }
  async browser_batch(args, ctx) {
    const actions = args.actions;
    if (!Array.isArray(actions) || !actions.length) throw new ToolError("bad_request", "actions is a list of {name, input} steps.");
    if (actions.length > MAX_BATCH) throw new ToolError("bad_request", `At most ${MAX_BATCH} steps in one batch.`);
    actions.forEach((step, index) => {
      if (!step || typeof step.name !== "string") throw new ToolError("bad_request", `Step ${index + 1} needs a name.`);
      if (step.name === "browser_batch" || step.name === "ping" || !Object.hasOwn(tools, step.name)) throw new ToolError("bad_request", `Step ${index + 1}: ${step.name} can't be run in a batch.`);
    });
    const steps = [];
    for (const [index, step] of actions.entries()) {
      try {
        if (ctx?.signal?.aborted) throw new ToolError("stopped", "The app stopped this call before this step.");
        steps.push({ name: step.name, ok: true, result: await tools[step.name](step.input ?? {}, ctx) });
      } catch (error) {
        const failure = { code: error?.code ?? "tool_error", message: error?.message ?? String(error), ...(error?.data ?? {}) };
        steps.push({ name: step.name, ok: false, error: failure });
        return { steps, completed: index, failed: { step: index + 1, ...failure } };
      }
    }
    return { steps, completed: steps.length };
  },
};

function send(message) {
  if (!port) return false;
  try { port.postMessage(message); return true; } catch (error) { console.warn("[bridge] send failed:", error?.message); return false; }
}

const running = new Map(); // tool_use_id → AbortController: the app's cancel_tool aborts it (a batch runs no further steps)

async function executeTool(message) {
  const { name, args, allowedHosts } = message.params ?? {};
  const tool = Object.hasOwn(tools, name) ? tools[name] : null;
  let params;
  if (!tool) params = { error: { code: "unknown_tool", message: `The extension has no tool named ${name}.` } };
  else {
    const controller = new AbortController();
    running.set(message.tool_use_id, controller);
    try { params = { result: await tool(args ?? {}, { allowedHosts, signal: controller.signal }) }; }
    catch (error) { params = { error: { code: error?.code ?? "tool_error", message: error?.message ?? String(error), ...(error?.data ?? {}) } }; }
    finally { if (running.get(message.tool_use_id) === controller) running.delete(message.tool_use_id); }
  }
  send({ method: "tool_response", params, tool_use_id: message.tool_use_id });
}

/** tools/list → this extension's own catalog. The app validates it (catalog.cjs) and never invents names. */
function listTools(message) {
  if (typeof message.tool_use_id !== "string" || !message.tool_use_id) return;
  send({ method: "tool_response", params: { result: { tools: TOOL_CATALOG } }, tool_use_id: message.tool_use_id });
}

/** Fails the worker's startup if tools/list and the implementations below ever disagree, rather than serving a stale catalog. */
function assertCatalogMatchesTools() {
  const declared = TOOL_CATALOG.map((tool) => tool.name).sort();
  const implemented = Object.keys(tools).sort();
  if (declared.join(",") !== implemented.join(",")) throw new Error(`tools/list is out of date: declares ${declared}, implements ${implemented}`);
  const batchable = TOOL_CATALOG.find((tool) => tool.name === "browser_batch").inputSchema.properties.actions.items.properties.name.enum;
  const expected = implemented.filter((name) => name !== "browser_batch" && name !== "ping");
  if ([...batchable].sort().join(",") !== expected.join(",")) throw new Error("browser_batch's tool list is out of date.");
}

function onHostMessage(message) {
  retryMs = RETRY_MIN_MS;
  if (!message || typeof message !== "object") return;
  console.debug("[bridge] host→ext", message.method, message.params?.name ?? "", message.tool_use_id ?? "");
  if (message.method === "tools/list") { listTools(message); return; }
  if (message.method === "execute_tool") { executeTool(message); return; }
  if (message.method === "cancel_tool") { running.get(message.tool_use_id)?.abort(); return; }
  // tool_response: the app's answer to a permission_request (from P2 on).
}

function scheduleReconnect() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; connect(); }, retryMs);
  retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
}

function connect() {
  if (port) return;
  try { port = chrome.runtime.connectNative(HOST_NAME); }
  catch (error) { console.warn("[bridge] connectNative failed:", error?.message); port = null; scheduleReconnect(); return; }
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    console.warn("[bridge] host disconnected:", chrome.runtime.lastError?.message ?? "closed");
    port = null;
    scheduleReconnect();
  });
  send({ method: "notification", params: { type: "hello", extensionId: chrome.runtime.id, version: chrome.runtime.getManifest().version, userAgent: navigator.userAgent }, tool_use_id: null });
}

assertCatalogMatchesTools();
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
