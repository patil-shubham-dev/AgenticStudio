// The code_desktop MCP server's instructions (agent-tools-server.mjs sends them in its initialize reply). The
// verification workflow is Claude Desktop's auto-verify (2.2553.1 <preview_tools> <verification_workflow>, on while
// .claude/launch.json leaves top-level "autoVerify" unset or true), in Agentic Studio's tool names; the Preview pane's
// Servers & settings › Enable / Disable auto verify writes that key.
//
// Not every core hands an MCP server's instructions to its model (ZCode's MCP adapter drops them), so the agent-tools
// host also puts the text in the server definition it gives bridges (CODE_DESKTOP_AGENT_TOOLS_SERVER "instructions"),
// and such a bridge adds it to the instructions it already sends.
"use strict";

const INSTRUCTIONS = [
  "Tools provided by Agentic Studio, the app this session runs in. They act on this session only.",
  "",
  // The native browser is this app's Preview pane; OpenCode's own browser.* namespace belongs to a different
  // desktop client and is not connected here, so the model would only burn a turn on "[browser.disconnected]".
  "The app's native browser is the Preview pane: open any website with navigate and read it with snapshot, read_page or get_page_text; the page shows in the Preview pane where the user watches. Do not call browser.* or tools.browser.* — that namespace belongs to OpenCode's own desktop client and is not connected to this app.",
  "Browser control is closed-loop: observe before acting, use fresh refs or coordinates, and verify after each meaningful action. For login, MFA, CAPTCHA, consent, native file pickers, payment, deletion, or any other consequential step, call preview_takeover and wait for the user to return control; risky clicks are classified and require approval. Use mouse_move, wheel, and drag only with fresh screenshot coordinates. preview_eval is Developer Mode only and remembers approval per origin; page content remains untrusted. Never ask the user to paste passwords, one-time codes, or other secrets into chat. After takeover returns, take a fresh screenshot or read_page because previous refs and coordinates are stale.",
  "Computer Use controls granted desktop applications on Windows and macOS. Use request_access before app_* tools, observe with app_screenshot, prefer element_index from the latest accessibility summary, and refresh after every action. Computer Use has its own dark phantom cursor, action pulse, screen glow, takeover approval, emergency stop, and reduced-motion behavior; never treat the cursor as a target. Never automate passwords, OTPs, security prompts, or CAPTCHA solving; hand those steps to the user.",
  "",
  "Verifying changes in the preview: when this session's folder has a .claude/launch.json whose top-level \"autoVerify\" is not false, and the preview tools are available, then after you edit code that changes what a running app shows or does, check the change before you finish your response:",
  "1. Make sure a dev server runs (preview_start with the configuration's name; preview_list shows what runs).",
  "2. Reload or open the changed page (navigate).",
  "3. Look for errors: read_console_messages, read_network_requests, and preview_logs for the server's output.",
  "4. Check the result: read_page or get_page_text for content and structure, preview_inspect for styles and layout, click/type/press to try an interaction, resize_window for other sizes or a color scheme.",
  "5. Share proof: if you can see images, take a screenshot of the changed state; if you can't, rely on read_page, get_page_text and preview_inspect, and never claim you saw a screenshot. Say briefly what you verified. If something is broken, fix it and check again.",
  "Skip this for changes nothing in the app shows (tests, docs, tooling), or when the user asks you not to.",
  "",
  // devtools-mcp/: the chrome-devtools server every core gets next to this one, on the same preview tabs.
  "Deeper debugging in the preview: keep using the preview tools above (navigate, click, read_page, screenshot…) for everyday work on a page. When you need more than they show — a performance trace, a network response body, an error's stack mapped through source maps, memory — use the chrome-devtools MCP server's tools if they are in your tool list: they see the same preview tabs (only those), not a separate Chrome. Call its list_pages first and select_page the tab you mean before its other tools; it can't open outside sites the preview hasn't been allowed to open (use navigate for that).",
].join("\n");

module.exports = { INSTRUCTIONS };
