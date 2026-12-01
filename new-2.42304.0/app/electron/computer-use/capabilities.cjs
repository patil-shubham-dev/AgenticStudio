'use strict';

// What the host may claim about computer use on this platform. Windows needs the native addon for capture, input and
// the UI Automation tree; with it loaded, the element-targeted actions (Invoke/Toggle/SelectionItem, Value, Scroll) and
// window identity mapping are available too, so there is no remaining "action gap" to report.
function computerUseCapabilities({ platform = process.platform, nativeAvailable = false } = {}) {
  if (platform !== 'win32') {
    return { platform, nativeAvailable, capture: nativeAvailable, input: nativeAvailable, accessibility: nativeAvailable,
      reason: nativeAvailable ? null : 'native_unavailable' };
  }
  return {
    platform, nativeAvailable, capture: nativeAvailable, input: nativeAvailable, accessibility: nativeAvailable,
    uiaActions: nativeAvailable, windowIdentity: nativeAvailable, wheel: nativeAvailable, drag: nativeAvailable,
    reason: nativeAvailable ? null : 'win32_native_driver_required',
    ...(nativeAvailable ? {} : { required: ['desktop-capture', 'SendInput', 'uia-tree', 'uia-actions'] }),
  };
}

module.exports = { computerUseCapabilities };
