'use strict';

// Parameter guards for the Win32 native driver, run in the Electron main process before a call crosses the addon
// boundary. The native side re-checks everything (it must: it is the trust boundary), but a malformed target should
// never reach UI Automation at all: an element index without its expected role, a stale summary id, a fractional
// point, or a wheel "delta" that is not a notch count is a caller bug, not a window to guess about.
const ACTIONS = new Set(['axClick', 'axType', 'axKey', 'axScroll']);

function coded(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isPoint = (value) => Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);

function checkElementTarget(method, params) {
  if (params.bundleId !== undefined && (typeof params.bundleId !== 'string' || !params.bundleId)) {
    throw coded('invalid_params', `${method}: bundleId must be a non-empty string.`);
  }
  const focused = params.focused === true;
  const byIndex = params.elementIndex !== undefined;
  const byPoint = params.winLocalPt !== undefined;
  if ([focused, byIndex, byPoint].filter(Boolean).length !== 1) {
    throw coded('invalid_params', `${method}: give exactly one of elementIndex, winLocalPt, or focused: true.`);
  }
  if (byIndex) {
    if (!Number.isInteger(params.elementIndex) || params.elementIndex < 0) {
      throw coded('invalid_params', `${method}: elementIndex must be a non-negative integer.`);
    }
    // The role is what keeps a stale index from acting on a different control after a re-render.
    if (typeof params.expectRole !== 'string' || !params.expectRole.trim()) {
      throw coded('invalid_params', `${method}: elementIndex requires expectRole from the element summary.`);
    }
  }
  if (params.summaryId !== undefined && (!Number.isInteger(params.summaryId) || params.summaryId < 0)) {
    throw coded('invalid_params', `${method}: summaryId must be a non-negative integer.`);
  }
  if (byPoint && !isPoint(params.winLocalPt)) {
    throw coded('invalid_params', `${method}: winLocalPt must be [x, y].`);
  }
  if (params.windowId !== undefined && (!Number.isInteger(params.windowId) || params.windowId <= 0)) {
    throw coded('invalid_params', `${method}: windowId must be a positive integer.`);
  }
  return params;
}

/**
 * Validate and copy the parameters of one Win32 native call. Unknown methods pass through: this is a guard for the
 * calls the driver implements, not a closed method list (native answers `unsupported` for the rest).
 */
function checkWindowsCall(method, params = {}) {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw coded('invalid_params', 'Native call parameters must be an object.');
  }
  const copy = { ...params };
  if (ACTIONS.has(method)) {
    checkElementTarget(method, copy);
    if (method === 'axType') {
      if (typeof copy.text !== 'string' || !copy.text) throw coded('invalid_params', 'axType: text must be a non-empty string.');
      if (copy.mode !== undefined && copy.mode !== 'insert' && copy.mode !== 'replace') {
        throw coded('invalid_params', 'axType: mode must be "insert" or "replace".');
      }
    }
    if (method === 'axKey' && (typeof copy.combo !== 'string' || !copy.combo.trim())) {
      throw coded('invalid_params', 'axKey: combo must be a non-empty string.');
    }
    if (method === 'axScroll' && copy.dy !== undefined && !isFiniteNumber(copy.dy)) {
      throw coded('invalid_params', 'axScroll: dy must be a finite number.');
    }
    if (method === 'axClick' && copy.count !== undefined && ![1, 2, 3].includes(copy.count)) {
      throw coded('invalid_params', 'axClick: count must be 1, 2, or 3.');
    }
  }
  if (method === 'rawClick') {
    if (copy.screenPt !== undefined && !isPoint(copy.screenPt)) throw coded('invalid_params', 'rawClick: screenPt must be [x, y].');
    if (copy.screenPt === undefined && !isPoint(copy.winLocalPt)) throw coded('invalid_params', 'rawClick: give screenPt or winLocalPt.');
    if (copy.count !== undefined && ![1, 2, 3].includes(copy.count)) throw coded('invalid_params', 'rawClick: count must be 1, 2, or 3.');
    if (copy.button !== undefined && !['left', 'right', 'middle'].includes(copy.button)) {
      throw coded('invalid_params', 'rawClick: button must be left, right, or middle.');
    }
  }
  if (method === 'rawWheel') {
    if (!isFiniteNumber(copy.delta) || copy.delta === 0) throw coded('invalid_params', 'rawWheel: delta must be a non-zero number of notches.');
    if (copy.horizontal !== undefined && typeof copy.horizontal !== 'boolean') throw coded('invalid_params', 'rawWheel: horizontal must be a boolean.');
    if (copy.times !== undefined && (!Number.isInteger(copy.times) || copy.times < 1 || copy.times > 20)) {
      throw coded('invalid_params', 'rawWheel: times must be an integer in [1, 20].');
    }
  }
  if (method === 'drag') {
    if (!Array.isArray(copy.points) || copy.points.length < 2 || copy.points.length > 22) {
      throw coded('invalid_params', 'drag: points must contain 2-22 vertices.');
    }
    for (const vertex of copy.points) {
      if (!vertex || typeof vertex !== 'object' || !isPoint(vertex.screenPt)) {
        throw coded('invalid_params', 'drag: every vertex needs screenPt [x, y].');
      }
    }
    if (copy.button !== undefined && !['left', 'right', 'middle'].includes(copy.button)) {
      throw coded('invalid_params', 'drag: button must be left, right, or middle.');
    }
  }
  if ((method === 'captureWindow' || method === 'captureScreen') && copy.scale !== undefined) {
    if (!isFiniteNumber(copy.scale) || !(copy.scale >= 0.1 && copy.scale <= 1)) {
      throw coded('invalid_params', `${method}: scale must be a number in [0.1, 1].`);
    }
  }
  if (method === 'listWindows' && copy.bundleId !== undefined && (typeof copy.bundleId !== 'string' || !copy.bundleId)) {
    throw coded('invalid_params', 'listWindows: bundleId must be a non-empty string when given.');
  }
  return copy;
}

module.exports = { checkWindowsCall, checkElementTarget };
