import React, { useCallback, useEffect, useState } from 'react';
import { SourceSettingsButton } from './source-settings-button';

function downloadText(fileName, content, mime) {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function ActivityCenterButton({ onClose }) {
  return (
    <SourceSettingsButton size="sm" variant="secondary" onClick={() => {
      window.dispatchEvent(new CustomEvent('agentic-activity-center-open'));
      onClose?.();
    }}>Open activity center</SourceSettingsButton>
  );
}

function AuditExportButtons({ desktopCall }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const run = async (format) => {
    setBusy(format);
    try {
      const result = await desktopCall('agentic-audit-export', { format });
      if (!result?.ok || typeof result.content !== 'string') throw new Error(result?.error || 'Export failed.');
      const saved = downloadText(result.fileName || `agentic-audit.${format}`, result.content,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8');
      setMessage(saved ? `Exported ${result.recordCount ?? 0} redacted record(s).` : 'The export was prepared but the download was blocked.');
    } catch (reason) {
      setMessage(reason?.message || 'Export failed.');
    } finally {
      setBusy('');
    }
  };
  return (
    <span className="agentic-settings-actions">
      <SourceSettingsButton size="sm" busy={busy === 'json'} disabled={!!busy} onClick={() => void run('json')}>Export JSON</SourceSettingsButton>
      <SourceSettingsButton size="sm" busy={busy === 'csv'} disabled={!!busy} onClick={() => void run('csv')}>Export CSV</SourceSettingsButton>
      {message && <span role="status" className="agentic-settings-note">{message}</span>}
    </span>
  );
}

function HighContrastToggle() {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem('code-desktop:high-contrast') === 'true'; } catch { return false; }
  });
  const apply = (value) => {
    setEnabled(value);
    try { localStorage.setItem('code-desktop:high-contrast', value ? 'true' : 'false'); } catch { /* storage unavailable */ }
    document.documentElement.dataset.highContrast = value ? 'true' : 'false';
    window.dispatchEvent(new CustomEvent('local-contrast-change'));
  };
  return (
    <label className="agentic-settings-toggle">
      <input type="checkbox" checked={enabled} onChange={(event) => apply(event.target.checked)} />
      <span>{enabled ? 'On' : 'Off'}</span>
    </label>
  );
}

function WorkspacePolicyControl({ desktopCall }) {
  const [snapshot, setSnapshot] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    try { setSnapshot(await desktopCall('agentic-policy-get', {})); }
    catch (reason) { setMessage(reason?.message || 'Could not load policy.'); }
  }, [desktopCall]);
  useEffect(() => { void load(); }, [load]);
  const policy = snapshot?.policy;
  const update = (patch) => setSnapshot((current) => current ? { ...current, policy: { ...current.policy, ...patch } } : current);
  const save = async () => {
    if (!policy) return;
    setSaving(true);
    setMessage('');
    try {
      const result = await desktopCall('agentic-policy-set-default', { policy });
      if (!result?.ok) throw new Error((result?.errors || ['Policy was rejected.']).join(' '));
      setSnapshot(result.snapshot ?? snapshot);
      setMessage('Workspace policy saved.');
    } catch (reason) {
      setMessage(reason?.message || 'Policy was rejected.');
    } finally {
      setSaving(false);
    }
  };
  if (!policy) return <span className="agentic-settings-note">{message || 'Loading policy...'}</span>;
  return (
    <span className="agentic-settings-stack">
      <label className="agentic-settings-field">
        <span>Approval level</span>
        <select aria-label="Approval level" value={policy.approvalLevel}
          onChange={(event) => update({ approvalLevel: event.target.value })}>
          <option value="readOnly">Read only</option>
          <option value="standard">Standard</option>
          <option value="strict">Strict</option>
        </select>
      </label>
      <label className="agentic-settings-toggle">
        <input type="checkbox" checked={policy.browser?.enabled !== false} onChange={(event) => update({ browser: { ...policy.browser, enabled: event.target.checked } })} />
        <span>Browser agents</span>
      </label>
      <label className="agentic-settings-toggle">
        <input type="checkbox" checked={policy.computer?.enabled !== false} onChange={(event) => update({ computer: { ...policy.computer, enabled: event.target.checked } })} />
        <span>Computer use</span>
      </label>
      <SourceSettingsButton size="sm" busy={saving} disabled={saving} onClick={() => void save()}>Save policy</SourceSettingsButton>
      {message && <span role="status" className="agentic-settings-note">{message}</span>}
    </span>
  );
}

function WorkflowListControl({ desktopCall }) {
  const [workflows, setWorkflows] = useState([]);
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState(null);
  const [replay, setReplay] = useState(null);
  const load = useCallback(async () => {
    try {
      const result = await desktopCall('agentic-workflow-list', {});
      setWorkflows(Array.isArray(result?.workflows) ? result.workflows : []);
    } catch (reason) { setMessage(reason?.message || 'Could not load workflows.'); }
  }, [desktopCall]);
  useEffect(() => { void load(); }, [load]);
  const remove = async (id) => {
    try { await desktopCall('agentic-workflow-delete', { id }); await load(); }
    catch (reason) { setMessage(reason?.message || 'Could not delete workflow.'); }
  };
  const showSkill = async (id) => {
    setMessage('');
    try {
      const result = await desktopCall('agentic-workflow-get', { id });
      if (!result?.ok) throw new Error(result?.error || 'Workflow was not found.');
      setSelected({ id, skill: result.skill || 'No skill document is available for this workflow.', stepCount: result.descriptor?.steps?.length ?? 0 });
    } catch (reason) { setMessage(reason?.message || 'Could not load workflow skill.'); }
  };
  const replayWorkflow = async (workflow) => {
    setMessage('Replaying with fresh observation at every step...');
    setReplay(null);
    try {
      const result = await desktopCall('agentic-workflow-replay', {
        id: workflow.id,
        adapter: workflow.surface === 'browser' ? 'browser' : 'computer',
        maxRetries: 1,
      });
      setReplay(result);
      if (!result?.ok) setMessage(result?.reason || result?.status || 'Replay was blocked.');
      else setMessage(`Replay completed ${result.stepsCompleted ?? workflow.stepCount} step(s).`);
    } catch (reason) { setMessage(reason?.message || 'Could not replay workflow.'); }
  };
  if (!workflows.length) {
    return <span className="agentic-settings-note">{message || 'No recorded workflows yet. Successful Browser/Computer workflows can be saved here with a reusable skill.'}</span>;
  }
  return (
    <span className="agentic-settings-stack">
      {workflows.slice(0, 6).map((workflow) => (
        <span key={workflow.id} className="agentic-settings-inline">
          <span>{workflow.name} - {workflow.surface} - {workflow.stepCount} steps{workflow.hasSkill ? ' - skill' : ''}</span>
          <SourceSettingsButton size="sm" variant="ghost" onClick={() => void showSkill(workflow.id)}>Skill</SourceSettingsButton>
          <SourceSettingsButton size="sm" variant="ghost" onClick={() => void replayWorkflow(workflow)}>Replay</SourceSettingsButton>
          <SourceSettingsButton size="sm" variant="ghost" onClick={() => void remove(workflow.id)}>Delete</SourceSettingsButton>
        </span>
      ))}
      {selected && (
        <span className="agentic-settings-stack">
          <span className="agentic-settings-inline">
            <strong>Skill document ({selected.stepCount} steps, re-observes every step)</strong>
            <SourceSettingsButton size="sm" variant="ghost" onClick={() => setSelected(null)}>Hide</SourceSettingsButton>
          </span>
          <pre className="agentic-settings-skill" aria-label="Workflow skill document">{selected.skill}</pre>
        </span>
      )}
      {replay && !replay.ok && Array.isArray(replay.receipts) && replay.receipts.length > 0 && (
        <span className="agentic-settings-note">Replay stopped at step {(replay.receipts.at(-1)?.stepIndex ?? 0) + 1}: {replay.reason || replay.status}</span>
      )}
      {message && <span role="status" className="agentic-settings-note">{message}</span>}
    </span>
  );
}

function ModelRoutingControl({ desktopCall, models = [] }) {
  const [quality, setQuality] = useState('medium');
  const [sensitivity, setSensitivity] = useState('internal');
  const [budget, setBudget] = useState('');
  const [catalogText, setCatalogText] = useState(() => {
    const routable = (Array.isArray(models) ? models : []).map((entry) => {
      const id = entry?.model ?? entry?.id;
      const input = entry?.inputCostPerToken ?? entry?.pricing?.inputPerToken;
      const output = entry?.outputCostPerToken ?? entry?.pricing?.outputPerToken;
      if (typeof id !== 'string' || typeof input !== 'number' || typeof output !== 'number') return null;
      return {
        id,
        qualityTier: entry.qualityTier ?? entry.quality ?? 'high',
        inputCostPerToken: input,
        outputCostPerToken: output,
        capabilities: Array.isArray(entry.capabilities) ? entry.capabilities : ['tools'],
        maxSensitivity: entry.maxSensitivity ?? 'restricted',
      };
    }).filter(Boolean);
    return JSON.stringify(routable, null, 2);
  });
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');
  const route = async () => {
    setMessage('');
    setResult(null);
    let catalog;
    try { catalog = JSON.parse(catalogText || '[]'); }
    catch { setMessage('Model catalog must be valid JSON.'); return; }
    try {
      const profile = {
        complexityTier: quality,
        sensitivity,
        estimatedInputTokens: 2000,
        estimatedOutputTokens: 800,
        requiresTools: true,
        ...(budget.trim() !== '' ? { budgetUsd: Number(budget) } : {}),
      };
      const answer = await desktopCall('agentic-route-model', { profile, catalog });
      setResult(answer);
      if (!answer?.ok) setMessage((answer?.rationale ?? ['No eligible model.']).slice(0, 2).join(' '));
    } catch (reason) { setMessage(reason?.message || 'Could not route model.'); }
  };
  return (
    <span className="agentic-settings-stack">
      <span className="agentic-settings-inline">
        <label className="agentic-settings-field">
          <span>Quality</span>
          <select aria-label="Required model quality" value={quality} onChange={(event) => setQuality(event.target.value)}>
            {['basic', 'low', 'medium', 'high', 'frontier'].map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="agentic-settings-field">
          <span>Sensitivity</span>
          <select aria-label="Task sensitivity" value={sensitivity} onChange={(event) => setSensitivity(event.target.value)}>
            {['public', 'internal', 'confidential', 'restricted'].map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="agentic-settings-field">
          <span>Budget USD</span>
          <input aria-label="Budget in USD" inputMode="decimal" value={budget} placeholder="optional" onChange={(event) => setBudget(event.target.value)} />
        </label>
        <SourceSettingsButton size="sm" onClick={() => void route()}>Route model</SourceSettingsButton>
      </span>
      <label className="agentic-settings-field">
        <span>Cost-aware model catalog (JSON with per-token costs)</span>
        <textarea aria-label="Model routing catalog" rows={3} value={catalogText} onChange={(event) => setCatalogText(event.target.value)} />
      </label>
      {result?.ok && <span role="status" className="agentic-settings-note">Selected {result.modelId} at ${result.estimatedCostUsd} estimated. {result.rationale?.[0] || ''}</span>}
      {message && <span role="status" className="agentic-settings-note">{message}</span>}
    </span>
  );
}

function RemoteControlControl({ desktopCall }) {
  const [snapshot, setSnapshot] = useState(null);
  const [pairing, setPairing] = useState(null);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    try { setSnapshot(await desktopCall('remote-control-snapshot', {})); }
    catch (reason) { setMessage(reason?.message || 'Could not read remote control.'); }
  }, [desktopCall]);
  useEffect(() => { void load(); }, [load]);
  const toggle = async (enabled) => {
    try {
      const result = await desktopCall('remote-control-set-enabled', { enabled });
      setSnapshot(result?.snapshot ?? snapshot);
      if (!enabled) setPairing(null);
    } catch (reason) { setMessage(reason?.message || 'Could not change remote control.'); }
  };
  const pair = async () => {
    try {
      const result = await desktopCall('remote-control-pair', { label: 'Remote Windows device' });
      if (!result?.ok) throw new Error(result?.message || 'Pairing could not start.');
      setPairing(result);
    } catch (reason) { setMessage(reason?.message || 'Pairing could not start.'); }
  };
  const revoke = async (deviceId) => {
    try {
      const result = await desktopCall('remote-control-revoke', { deviceId });
      setSnapshot(result?.snapshot ?? snapshot);
    } catch (reason) { setMessage(reason?.message || 'Could not remove device.'); }
  };
  const enabled = snapshot?.enabled === true;
  return (
    <span className="agentic-settings-stack">
      <label className="agentic-settings-toggle">
        <input type="checkbox" checked={enabled} onChange={(event) => void toggle(event.target.checked)} />
        <span>{enabled ? 'Remote control on (loopback pairing only)' : 'Remote control off'}</span>
      </label>
      {enabled && (
        <span className="agentic-settings-inline">
          {pairing ? <code>{pairing.code} - expires {new Date(pairing.expiresAt).toLocaleTimeString()}</code>
            : <SourceSettingsButton size="sm" onClick={() => void pair()}>Create pairing code</SourceSettingsButton>}
        </span>
      )}
      {(snapshot?.devices ?? []).map((device) => (
        <span key={device.id} className="agentic-settings-inline">
          <span>{device.name}{device.platform ? ` - ${device.platform}` : ''}</span>
          <SourceSettingsButton size="sm" variant="ghost" onClick={() => void revoke(device.id)}>Remove</SourceSettingsButton>
        </span>
      ))}
      {message && <span role="status" className="agentic-settings-note">{message}</span>}
    </span>
  );
}

function WindowsProfileControl({ desktopCall }) {
  const [app, setApp] = useState('');
  const [result, setResult] = useState(null);
  const evaluate = async () => {
    try {
      const answer = await desktopCall('agentic-windows-profile-evaluate', { processName: app, action: 'click' });
      setResult(answer?.evaluation ?? null);
    } catch (reason) { setResult({ reason: reason?.message || 'Could not evaluate profile.' }); }
  };
  return (
    <span className="agentic-settings-inline">
      <input aria-label="Windows app process or name" placeholder="e.g. EXCEL.EXE" value={app}
        onChange={(event) => setApp(event.target.value)} />
      <SourceSettingsButton size="sm" onClick={() => void evaluate()}>Check profile</SourceSettingsButton>
      {result && <span role="status" className="agentic-settings-note">{result.reason || `${result.profileId}: ${result.decision} (${result.risk})`}</span>}
    </span>
  );
}

function AnalyticsSummaryControl({ desktopCall }) {
  const [summary, setSummary] = useState(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let live = true;
    desktopCall('agentic-analytics-get', {}).then((value) => {
      if (!live) return;
      const metrics = value?.metrics ?? value?.summary ?? {};
      const pct = (n) => Number.isFinite(Number(n)) ? `${(Number(n) <= 1 ? Number(n) * 100 : Number(n)).toFixed(1)}%` : '--';
      const p50 = metrics.latency?.p50 ?? metrics.latencyMs?.p50 ?? metrics.p50LatencyMs;
      const latency = Number.isFinite(Number(p50)) ? `${Number(p50).toFixed(0)} ms` : '--';
      setSummary(`${Number(metrics.total) || 0} tasks | ${pct(metrics.successRate ?? 0)} verified success | ${Number(metrics.unsafeActionCount) || 0} unsafe | ${pct(metrics.recoveryRate ?? 0)} recovery | ${latency} median latency`);
    }).catch((reason) => { if (live) setMessage(reason?.message || 'Analytics unavailable.'); });
    return () => { live = false; };
  }, [desktopCall]);
  return <span className="agentic-settings-note">{summary || message || 'Loading analytics...'}</span>;
}

export function agenticSettingsGroup({ row, desktopCall, onClose, models = [], t = (value) => value }) {
  return {
    tab: 'general',
    title: t('Browser & Computer controls'),
    description: t('Policy, activity, audit export, workflows, models and remote control for automated browser and desktop tasks.'),
    rows: [
      row('agentic-activity-center', t('Activity center'), t('Unified redacted timeline of Browser and Computer activity with filters, receipts and audit export.'), <ActivityCenterButton onClose={onClose} />),
      row('agentic-audit-export', t('Redacted audit export'), t('Download a JSON or CSV audit export with secrets and screenshot pixels removed.'), <AuditExportButtons desktopCall={desktopCall} />),
      row('agentic-policy', t('Workspace policy'), t('Default approval level and whether Browser or Computer Use agents may run. Per-workspace policies can be added over desktop:call.'), <WorkspacePolicyControl desktopCall={desktopCall} />),
      row('agentic-analytics', t('Task analytics'), t('Verified success, unsafe actions, recovery and latency across tasks.'), <AnalyticsSummaryControl desktopCall={desktopCall} />),
      row('agentic-model-routing', t('Cost-aware model routing'), t('Pick the cheapest eligible model for a task profile, failing closed when no model satisfies quality, capability, sensitivity and budget.'), <ModelRoutingControl desktopCall={desktopCall} models={models} />),
      row('agentic-workflows', t('Recorded workflows'), t('Successful recorded workflows are saved with a reusable, re-observed skill.'), <WorkflowListControl desktopCall={desktopCall} />),
      row('agentic-remote', t('Remote Windows control'), t('Off by default. Pair a remote device with a short code; consequential actions need fresh approval.'), <RemoteControlControl desktopCall={desktopCall} />),
      row('agentic-windows-profiles', t('Windows app profiles'), t('Per-application interaction profiles. Secure prompts fail closed and sensitive apps hand control to you.'), <WindowsProfileControl desktopCall={desktopCall} />),
      row('agentic-high-contrast', t('High contrast mode'), t('Stronger borders, solid surfaces and explicit focus rings for low-vision and high-contrast use.'), <HighContrastToggle />),
    ],
  };
}
