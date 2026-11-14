// The interactive widgets' model context (R4i-mcp MC1). A widget (an MCP App card) can share its state with the model
// when the user sends a message; the next message names those widgets in a <widget_context_hint> (B5tintml Wx, the
// host's hintWidgetContext), and the model reads what a widget shared with this tool.
//
// Officially the tool lives in the ccd_session server (mcp__ccd_session__read_widget_context). OpenClaude Desktop
// serves its own tools through the one code_desktop server, so the model calls mcp__code_desktop__read_widget_context
// — the name the hint names too.
//
// ctx.widgetContext.read(toolName) is the host's readWidgetContext (electron/mcp-apps-host.cjs): the state the widget
// shared when the user last sent a message, in the MCP tools/call result shape.
export const group = "widget";

const object = (properties = {}, required = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });

export const tools = [
  {
    name: "read_widget_context",
    title: "Read a widget's context",
    description: "Read what an interactive widget in this conversation shared with you when the user last sent a message. Call it with the widget's tool name, as the message's widget_context_hint names it. A widget only shares something when it has something to share, so an empty answer means the widget never shared its state with you — not that it failed.",
    inputSchema: object({
      tool_name: { type: "string", description: "The widget's tool name, for example mcp__visualize__show_widget." },
    }, ["tool_name"]),
    handler: async (args = {}, ctx) => {
      const service = ctx?.widgetContext;
      if (!service || typeof service.read !== "function") throw new Error("Widget context isn't available in this session.");
      return service.read(typeof args.tool_name === "string" ? args.tool_name : "");
    },
  },
];
