// Manual Windows smoke probe. Run with Electron, not node, because the addon imports Electron's Node-API exports.
// It only reads: probe, window list, one scaled capture and a stale-summary refusal. No input is injected.
const { app } = require('electron');

app.whenReady().then(() => {
  const file = require('node:path').resolve(__dirname, '../native/computer-use/build/win32-x64/computer_use.node');
  const addon = require(file);
  const call = (method, params = {}) => JSON.parse(addon.call(method, JSON.stringify(params)));
  const probe = call('probe');
  if (probe.ok !== true || probe.result?.screenCapture !== true) throw new Error(`Unexpected native probe: ${JSON.stringify(probe)}`);
  const windows = call('listWindows');
  if (windows.ok !== true || !Array.isArray(windows.result?.windows)) throw new Error(`Unexpected window list: ${JSON.stringify(windows)}`);
  const target = windows.result.windows.find((window) => window.bundle_id && window.bounds.width > 100 && window.bounds.height > 100)
    ?? windows.result.windows[0];
  if (!target) throw new Error('No top-level window was reported.');
  const windowCapture = call('captureWindow', { bundleId: target.bundle_id, windowId: target.window_id, scale: 0.5 });
  if (windowCapture.ok !== true || !Array.isArray(windowCapture.result?.elements)) throw new Error(`Unexpected UIA capture: ${JSON.stringify(windowCapture)}`);
  if (windowCapture.result.bundleId !== target.bundle_id) throw new Error('The capture was attributed to a different app than the window list reported.');
  // A stale summary id must refuse through the element guard without touching the window.
  const stale = call('axClick', {
    bundleId: target.bundle_id, windowId: target.window_id, elementIndex: 0,
    expectRole: windowCapture.result.elements[0]?.role ?? 'AXWindow',
    summaryId: windowCapture.result.summaryId + 1000,
  });
  const staleRefused = stale.ok === true && stale.result?.outcome === 'unsupported' && stale.result?.reasonCode === 'listed_element_gone';
  if (!staleRefused) throw new Error(`A stale element summary was not refused: ${JSON.stringify(stale)}`);
  console.log(JSON.stringify({
    file, probe: probe.result, windows: windows.result.windows.length,
    window: {
      bundleId: windowCapture.result.bundleId, width: windowCapture.result.width, height: windowCapture.result.height,
      axTrusted: windowCapture.result.axTrusted, elements: windowCapture.result.elements.length,
      summaryId: windowCapture.result.summaryId,
    },
    staleRefused,
  }));
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
