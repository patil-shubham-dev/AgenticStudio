'use strict';

// Validates a live `tools/list` response from a Chrome-family extension. The
// bridge deliberately does not carry a hard-coded catalog: names and schemas
// come from the extension, unknown future tools are preserved, and the redacted
// fixture form strips descriptions/enums so page content and URLs cannot be
// committed as evidence.
const { isSafeToolName } = require('./compat.cjs');
const { isPlainObject } = require('./browsers.cjs');

const MAX_TOOLS = 512;
const MAX_PAGES = 16;
const MAX_DESCRIPTION = 32_768;
const MAX_SCHEMA_DEPTH = 12;
const MAX_SCHEMA_PROPERTIES = 256;
const MAX_SCHEMA_ALTERNATIVES = 32;

function cloneStructured(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    throw new Error(`Browser tool data is not JSON-serializable: ${error.message}`);
  }
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function normalizeTool(tool) {
  if (!isPlainObject(tool)) throw new Error('Browser tool must be an object.');
  if (!isSafeToolName(tool.name)) throw new Error(`Browser tool has an unsafe or missing name: ${String(tool.name)}`);
  if (tool.description !== undefined && (typeof tool.description !== 'string' || tool.description.length > MAX_DESCRIPTION)) {
    throw new Error(`Browser tool ${tool.name} has an invalid description.`);
  }
  if (tool.inputSchema !== undefined && tool.inputSchema !== null && !isPlainObject(tool.inputSchema)) {
    throw new Error(`Browser tool ${tool.name} has an invalid inputSchema.`);
  }
  const copy = cloneStructured({
    ...tool,
    description: tool.description ?? '',
    inputSchema: tool.inputSchema ?? null,
  });
  return deepFreeze(copy);
}

function validateToolCatalog(response) {
  const tools = Array.isArray(response) ? response : response?.tools;
  if (!Array.isArray(tools)) throw new Error('Browser extension returned no tools array.');
  if (tools.length > MAX_TOOLS) throw new Error(`Browser extension returned too many tools (${tools.length}, max ${MAX_TOOLS}).`);
  const normalized = tools.map(normalizeTool);
  const names = new Set();
  for (const tool of normalized) {
    if (names.has(tool.name)) throw new Error(`Browser tool is duplicated: ${tool.name}`);
    names.add(tool.name);
  }
  let nextCursor = null;
  if (!Array.isArray(response) && response.nextCursor !== undefined && response.nextCursor !== null) {
    if (typeof response.nextCursor !== 'string' || !response.nextCursor || response.nextCursor.length > 512) throw new Error('Browser tools/list nextCursor is invalid.');
    nextCursor = response.nextCursor;
  }
  return Object.freeze({ count: normalized.length, names: Object.freeze([...names]), tools: Object.freeze(normalized), nextCursor });
}

async function discoverBrowserToolCatalog({ request, maxPages = MAX_PAGES } = {}) {
  if (typeof request !== 'function') throw new TypeError('Browser catalog request must be a function.');
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES) throw new Error(`maxPages must be 1-${MAX_PAGES}.`);
  const tools = [];
  const names = new Set();
  const cursors = new Set();
  let cursor = null;
  let pages = 0;
  for (;;) {
    pages += 1;
    const response = await request({ method: 'tools/list', params: cursor === null ? {} : { cursor } });
    const page = validateToolCatalog(response);
    for (const tool of page.tools) {
      if (names.has(tool.name)) throw new Error(`Browser tool is duplicated across pages: ${tool.name}`);
      names.add(tool.name);
      tools.push(tool);
      if (tools.length > MAX_TOOLS) throw new Error(`Browser extension returned too many tools (max ${MAX_TOOLS}).`);
    }
    if (page.nextCursor === null) break;
    if (cursors.has(page.nextCursor)) throw new Error('Browser tools/list repeated a cursor.');
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
    if (pages >= maxPages) throw new Error(`Browser tools/list did not finish within ${maxPages} pages.`);
  }
  return Object.freeze({ count: tools.length, names: Object.freeze([...names]), tools: Object.freeze(tools), nextCursor: null, pages });
}

const SAFE_SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'items', 'additionalProperties', 'anyOf', 'oneOf', 'allOf', 'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']);

/** Keeps only structural JSON-Schema keys; descriptions, enums, defaults, formats and examples are dropped. */
function redactSchema(schema, depth = 0) {
  if (!isPlainObject(schema)) return null;
  if (depth > MAX_SCHEMA_DEPTH) return null;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!SAFE_SCHEMA_KEYS.has(key)) continue;
    if (key === 'type') {
      if (typeof value === 'string') out.type = value;
      else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) out.type = [...value];
      continue;
    }
    if (key === 'required') {
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) out.required = [...value].slice(0, MAX_SCHEMA_PROPERTIES);
      continue;
    }
    if (key === 'properties') {
      if (!isPlainObject(value)) continue;
      out.properties = {};
      for (const [name, child] of Object.entries(value).slice(0, MAX_SCHEMA_PROPERTIES)) out.properties[name] = redactSchema(child, depth + 1);
      continue;
    }
    if (key === 'items' || key === 'additionalProperties') {
      if (typeof value === 'boolean') out[key] = value;
      else out[key] = redactSchema(value, depth + 1);
      continue;
    }
    if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      if (Array.isArray(value)) out[key] = value.slice(0, MAX_SCHEMA_ALTERNATIVES).map((child) => redactSchema(child, depth + 1));
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

function redactToolCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.tools)) throw new Error('A validated browser catalog is required for redaction.');
  return Object.freeze({
    count: catalog.count,
    names: Object.freeze([...catalog.names]),
    tools: Object.freeze(catalog.tools.map((tool) => Object.freeze({
      name: tool.name,
      description: '',
      inputSchema: redactSchema(tool.inputSchema),
    }))),
  });
}

async function captureBrowserCatalogFixture({ request, source = 'live tools/list', now = () => new Date(), maxPages = MAX_PAGES } = {}) {
  const catalog = await discoverBrowserToolCatalog({ request, maxPages });
  const redacted = redactToolCatalog(catalog);
  const capturedAt = now();
  if (!(capturedAt instanceof Date) || Number.isNaN(capturedAt.getTime())) throw new Error('Catalog capture time is invalid.');
  return Object.freeze({
    version: 1,
    source,
    redacted: true,
    capturedAt: capturedAt.toISOString(),
    ...redacted,
  });
}

module.exports = {
  MAX_TOOLS,
  MAX_PAGES,
  normalizeTool,
  validateToolCatalog,
  discoverBrowserToolCatalog,
  redactSchema,
  redactToolCatalog,
  captureBrowserCatalogFixture,
};
