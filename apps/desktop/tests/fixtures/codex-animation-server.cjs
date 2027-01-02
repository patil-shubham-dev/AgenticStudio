#!/usr/bin/env node
// Minimal Codex app-server protocol fixture for packaged animation smoke tests.
// Isolated only: it refuses to start without a smoke-owned CODE_DESKTOP_DATA,
// performs no network or shell work, and writes only under that profile.
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');

if (!process.env.CODE_DESKTOP_DATA) throw new Error('Animation fixture requires an isolated CODE_DESKTOP_DATA');
const profile = process.env.CODE_DESKTOP_DATA;
const store = path.join(profile, 'codex-animation-threads.json');
let db = { next: 0, threads: {} };
try { db = JSON.parse(fs.readFileSync(store, 'utf8')); } catch { /* first launch */ }
const persist = () => {
  const temporary = `${store}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(db));
  fs.renameSync(temporary, store);
};
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });
const reply = (m, result) => send({ id: m.id, result });
const fail = (m, code, message) => send({ id: m.id, error: { code, message } });

const loaded = new Set();
const streams = new Map();
const historyMode = (thread) => (thread?.historyMode === 'paginated' ? 'paginated' : 'legacy');
const withMode = (thread) => (thread ? { ...thread, historyMode: historyMode(thread) } : thread);
const metadataOnly = (thread) => (thread ? { ...withMode(thread), turns: [] } : thread);

function turnsPage(thread, p) {
  const limit = Math.max(1, Math.min(200, Number(p.limit) || 25));
  const view = p.itemsView === 'full' ? 'full' : 'summary';
  const ordered = p.sortDirection === 'asc' ? [...thread.turns] : [...thread.turns].reverse();
  const from = p.cursor ? Number(String(p.cursor).replace('turns:', '')) : 0;
  const slice = ordered.slice(from, from + limit);
  const data = slice.map((turn) => ({
    id: turn.id, status: turn.status, error: turn.error || null, itemsView: view,
    items: view === 'full' ? structuredClone(turn.items || []) : [],
    startedAt: turn.startedAt ?? null, completedAt: turn.completedAt ?? null, durationMs: turn.durationMs ?? null,
  }));
  const nextIndex = from + slice.length;
  return { data, nextCursor: nextIndex < ordered.length ? `turns:${nextIndex}` : null, backwardsCursor: slice.length ? `turns:${from}` : null };
}

function itemsPage(thread, p) {
  const limit = Math.max(1, Math.min(500, Number(p.limit) || 100));
  const entries = [];
  for (const turn of thread.turns) for (const item of turn.items || []) entries.push({ turnId: turn.id, item: structuredClone(item) });
  const scoped = p.turnId ? entries.filter((entry) => entry.turnId === p.turnId) : entries;
  const ordered = p.sortDirection === 'desc' ? [...scoped].reverse() : scoped;
  const from = p.cursor ? Number(String(p.cursor).replace('items:', '')) : 0;
  const slice = ordered.slice(from, from + limit);
  const nextIndex = from + slice.length;
  return { data: slice, nextCursor: nextIndex < ordered.length ? `items:${nextIndex}` : null, backwardsCursor: slice.length ? `items:${from}` : null };
}

function completeTurn(thread, turn, text, status = 'completed') {
  streams.delete(thread.id);
  const now = Math.floor(Date.now() / 1000);
  const item = { id: `reply-${turn.id}`, type: 'agentMessage', text };
  turn.items.push(item);
  turn.status = status;
  turn.completedAt = now;
  turn.durationMs = Math.max(0, (now - (turn.startedAt || now)) * 1000);
  thread.updatedAt = now;
  persist();
  notify('item/completed', { threadId: thread.id, turnId: turn.id, item });
  notify('turn/completed', { threadId: thread.id, turn });
}

function holdTurn(thread, turn) {
  const defaultChunks = Number(process.env.CODEX_ANIMATION_HOLD_CHUNKS) || 20;
  const chunks = Math.max(2, Math.min(200, defaultChunks));
  const intervalMs = Math.max(40, Math.min(2000, Number(process.env.CODEX_ANIMATION_HOLD_MS) || 120));
  const item = { id: `reply-${turn.id}`, type: 'agentMessage', text: '' };
  turn.items.push(item);
  persist();
  notify('item/started', { threadId: thread.id, turnId: turn.id, item });
  let tick = 0, timer, finished = false;
  const finish = (status = 'completed') => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    streams.delete(thread.id);
    const now = Math.floor(Date.now() / 1000);
    turn.status = status;
    turn.completedAt = now;
    turn.durationMs = Math.max(0, (now - (turn.startedAt || now)) * 1000);
    thread.updatedAt = now;
    persist();
    notify('item/completed', { threadId: thread.id, turnId: turn.id, item });
    notify('turn/completed', { threadId: thread.id, turn });
  };
  const next = () => {
    if (finished) return;
    tick += 1;
    const delta = `HOLD_CHUNK_${String(tick).padStart(2, '0')} the animation fixture keeps this turn running.\n\n`;
    item.text += delta;
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: item.id, delta });
    if (tick < chunks) timer = setTimeout(next, intervalMs);
    else finish();
  };
  streams.set(thread.id, {
    pause: () => clearTimeout(timer),
    cancel: () => finish('interrupted'),
  });
  timer = setTimeout(next, Math.min(120, intervalMs));
}

const model = {
  id: 'fixture', model: 'fixture', displayName: 'Test model', isDefault: true,
  defaultReasoningEffort: 'low',
  supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
  serviceTiers: [],
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (!m.method) return; // client response to a server request: this fixture sends none
  if (m.method === 'initialized') return;
  const p = m.params || {};
  const thread = db.threads[p.threadId];
  switch (m.method) {
    case 'initialize':
      reply(m, {
        userAgent: 'codex-animation-fixture/1',
        codexHome: process.env.CODEX_HOME || path.join(profile, 'codex-home'),
        platformFamily: 'unix', platformOs: 'macos',
      });
      return;
    case 'model/list':
      reply(m, { data: [model], nextCursor: null });
      return;
    case 'account/read':
      reply(m, { account: { type: 'chatgpt' }, requiresOpenaiAuth: true });
      return;
    case 'account/rateLimits/read':
      reply(m, {});
      return;
    case 'hooks/list':
    case 'skills/list':
      reply(m, { data: [] });
      return;
    case 'mcpServerStatus/list':
      reply(m, { data: [], nextCursor: null });
      return;
    case 'config/read':
    case 'configRequirements/read':
    case 'account/usage/read':
      fail(m, -32601, 'No animation fixture response for this readonly config request');
      return;
    case 'thread/start': {
      if (p.ephemeral === true) { fail(m, -32600, 'ephemeral threads are not supported by the animation fixture'); return; }
      const id = `anim-thread-${++db.next}`;
      const at = Math.floor(Date.now() / 1000);
      const t = { id, cwd: p.cwd || process.cwd(), name: 'Animation fixture', createdAt: at, updatedAt: at, turns: [], archived: false, historyMode: 'paginated' };
      db.threads[id] = t;
      loaded.add(id);
      persist();
      reply(m, { thread: withMode(t) });
      return;
    }
    case 'thread/list': {
      const archived = !!p.archived;
      const data = Object.values(db.threads).filter((t) => !!t.archived === archived && !t.parentThreadId).map(withMode);
      reply(m, { data, nextCursor: null });
      return;
    }
    case 'thread/read': {
      if (!thread) { fail(m, -32600, 'thread not found'); return; }
      reply(m, { thread: p.includeTurns ? withMode(thread) : metadataOnly(thread) });
      return;
    }
    case 'thread/resume': {
      if (!thread) { fail(m, -32600, 'thread not found'); return; }
      loaded.add(p.threadId);
      if (p.excludeTurns) {
        reply(m, { thread: metadataOnly(thread), initialTurnsPage: p.initialTurnsPage ? turnsPage(thread, p.initialTurnsPage) : null, turnsBackwardsCursor: null, itemsBackwardsCursor: null });
      } else reply(m, { thread: withMode(thread) });
      return;
    }
    case 'thread/turns/list':
      if (!thread) { fail(m, -32600, 'thread not found'); return; }
      reply(m, turnsPage(thread, p));
      return;
    case 'thread/items/list':
      if (!thread) { fail(m, -32600, 'thread not found'); return; }
      reply(m, itemsPage(thread, p));
      return;
    case 'thread/name/set':
      if (thread) { thread.name = p.name; persist(); }
      reply(m, {});
      return;
    case 'thread/backgroundTerminals/list':
      reply(m, { data: [], nextCursor: null });
      return;
    case 'thread/archive':
      if (thread) { thread.archived = true; loaded.delete(p.threadId); persist(); }
      reply(m, {});
      return;
    case 'thread/unarchive':
      if (thread) { thread.archived = false; persist(); }
      reply(m, { thread: withMode(thread) });
      return;
    case 'thread/delete':
      delete db.threads[p.threadId];
      loaded.delete(p.threadId);
      persist();
      reply(m, {});
      return;
    case 'turn/start': {
      if (!thread || !loaded.has(p.threadId)) { fail(m, -32600, 'Thread not loaded; resume required'); return; }
      const input = Array.isArray(p.input) ? p.input : [];
      const at = Math.floor(Date.now() / 1000);
      const turn = { id: `anim-turn-${++db.next}`, status: 'inProgress', startedAt: at, items: [{ id: `user-${db.next}`, type: 'userMessage', content: input }] };
      thread.turns.push(turn);
      thread.updatedAt = at;
      persist();
      reply(m, { turn });
      notify('turn/started', { threadId: thread.id, turn });
      notify('item/completed', { threadId: thread.id, turnId: turn.id, item: turn.items[0] });
      const text = input[0]?.text || '';
      if (text === 'fixture:hold' || text === 'fixture:hold-long') holdTurn(thread, turn);
      else setTimeout(() => completeTurn(thread, turn, 'Animation fixture reply'), 60);
      return;
    }
    case 'turn/interrupt': {
      const active = thread ? streams.get(thread.id) : null;
      if (active) active.cancel();
      else if (thread?.turns?.length) completeTurn(thread, thread.turns.at(-1), 'Interrupted', 'interrupted');
      reply(m, {});
      return;
    }
    default:
      fail(m, -32601, `Unknown animation fixture method: ${m.method}`);
  }
});

process.stdin.on('end', () => process.exit(0));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
