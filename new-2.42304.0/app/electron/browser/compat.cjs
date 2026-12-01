'use strict';

// Compatibility boundary for Claude-in-Chrome-like hosts. The clone keeps its
// existing framed transport; this module normalizes equivalent envelopes and
// is also the single place that decides whether a decoded message is safe to
// route. Logs use describeMessage(), which never includes params: page text,
// cookies, URLs with credentials, and tokens must not reach host.log.
const { isPlainObject } = require('./browsers.cjs');

const METHODS = new Set(['execute_tool', 'get_status', 'permission_request', 'tool_response', 'notification', 'cancel_tool', 'tools/list']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_TOOL_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
const TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const TOOL_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/;
const NOTIFICATION_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const MAX_NODES = 20_000;

function isSafeToolName(name) {
  return typeof name === 'string' && TOOL_NAME_PATTERN.test(name) && !DANGEROUS_TOOL_NAMES.has(name);
}

/**
 * Rejects prototype-pollution keys and pathologically large decoded trees.
 * JSON.parse cannot create cycles, so an explicit stack with a node budget is
 * enough and keeps this check linear.
 */
function assertSafeTree(value) {
  const stack = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length) {
    const { value: current, depth } = stack.pop();
    if (++nodes > MAX_NODES) throw new Error('Browser bridge message is too complex.');
    if (depth > 16) throw new Error('Browser bridge message is nested too deeply.');
    if (Array.isArray(current)) {
      if (current.length > MAX_NODES) throw new Error('Browser bridge message is too complex.');
      for (const item of current) stack.push({ value: item, depth: depth + 1 });
      continue;
    }
    if (isPlainObject(current)) {
      for (const key of Object.keys(current)) {
        if (DANGEROUS_KEYS.has(key)) throw new Error(`Browser bridge message contains a forbidden key: ${key}`);
        stack.push({ value: current[key], depth: depth + 1 });
      }
    }
  }
}

function assertSafeParams(params) {
  if (!isPlainObject(params)) throw new Error('Browser bridge params must be an object.');
  assertSafeTree(params);
  return params;
}

function assertToolId(id) {
  if (typeof id !== 'string' || !TOOL_ID_PATTERN.test(id)) throw new Error('Browser bridge message has an invalid tool_use_id.');
  return id;
}

function normalizeError(error) {
  if (!isPlainObject(error)) return null;
  const { code, message: text, ...data } = error;
  return {
    ...(typeof code === 'string' && NOTIFICATION_PATTERN.test(code) ? { code } : { code: 'tool_error' }),
    ...(typeof text === 'string' ? { message: text } : {}),
    ...(Object.keys(data).length ? { data } : {}),
  };
}

/**
 * Returns a normalized message, or null when it is not one this bridge routes.
 * Throws for a routed message whose shape is unsafe; callers treat that as a
 * bad frame and close the connection.
 */
function normalizeMessage(message) {
  if (!isPlainObject(message)) return null;
  const method = typeof message.method === 'string' ? message.method : typeof message.type === 'string' ? message.type : null;
  if (!method || !METHODS.has(method)) return null;
  assertSafeTree(message);
  const rawId = message.tool_use_id ?? message.toolUseId ?? message.id ?? null;
  const id = rawId === null ? null : assertToolId(rawId);
  const params = { ...assertSafeParams(message.params === undefined ? {} : message.params) };
  if (method === 'execute_tool') {
    if (!isSafeToolName(params.name)) throw new Error('execute_tool needs a safe params.name.');
    if (params.args === undefined && params.arguments !== undefined) params.args = params.arguments;
    if (params.args !== undefined && !isPlainObject(params.args)) throw new Error('execute_tool params.args must be an object.');
  }
  if (method === 'tool_response') {
    if (id === null) throw new Error('tool_response needs a tool_use_id.');
    if (params.result === undefined && message.result !== undefined) params.result = message.result;
    if (params.error === undefined && message.error !== undefined) params.error = message.error;
    if (params.error !== undefined) {
      const normalized = normalizeError(params.error);
      if (!normalized) throw new Error('tool_response params.error must be an object.');
      params.error = normalized;
    }
  }
  if (method === 'cancel_tool' && id === null) throw new Error('cancel_tool needs a tool_use_id.');
  if (method === 'notification' && params.type !== undefined && (typeof params.type !== 'string' || !NOTIFICATION_PATTERN.test(params.type))) {
    throw new Error('notification params.type is invalid.');
  }
  if (method === 'permission_request' && params.type !== undefined && (typeof params.type !== 'string' || !NOTIFICATION_PATTERN.test(params.type))) {
    throw new Error('permission_request params.type is invalid.');
  }
  return { method, params, ...(id !== null ? { tool_use_id: id } : {}) };
}

function compatibilityResponse(message) {
  const normalized = normalizeMessage(message);
  if (!normalized) throw new Error('Unsupported browser bridge message.');
  return normalized;
}

function safeLabel(value, pattern) {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

/**
 * A log line that is safe to persist: the method, a validated tool or
 * notification name, a validated id, and an error code. Never params values.
 */
function describeMessage(message) {
  const method = safeLabel(message?.method, NOTIFICATION_PATTERN) ?? '?';
  const params = isPlainObject(message?.params) ? message.params : {};
  const tool = method === 'execute_tool' ? safeLabel(params.name, TOOL_NAME_PATTERN) : null;
  const detail = method === 'tool_response'
    ? (isPlainObject(params.error) ? `error ${safeLabel(params.error.code, NOTIFICATION_PATTERN) ?? 'tool_error'}` : 'ok')
    : method === 'notification' ? safeLabel(params.type, NOTIFICATION_PATTERN) : null;
  const id = safeLabel(message?.tool_use_id, TOOL_ID_PATTERN);
  return [method, tool, detail, id ? `[${id}]` : null].filter(Boolean).join(' ');
}

module.exports = {
  METHODS,
  DANGEROUS_KEYS,
  DANGEROUS_TOOL_NAMES,
  isSafeToolName,
  assertSafeTree,
  assertSafeParams,
  normalizeMessage,
  compatibilityResponse,
  describeMessage,
};
