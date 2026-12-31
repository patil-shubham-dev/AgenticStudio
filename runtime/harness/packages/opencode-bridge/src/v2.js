/**
 * OpenCode 2.x turn + stream path (stage C of the v2 adapter).
 *
 * 2.x runs a turn over routes and an event vocabulary of its own (POST
 * /api/session, /prompt, /model, /agent, /interrupt; SSE events
 * session.execution.*, session.step.*, session.text/reasoning/tool.*,
 * permission.asked …) while the bridge's LiveThread and projector speak the
 * 1.x contract (message.updated, message.part.updated, message.part.delta,
 * session.idle, session.error, session.status, permission.asked …). This
 * module is that translation, from shapes measured on the live 2.2.6 service
 * (poc/opencode/poc-results.json) and the official @opencode/client 2.2.7
 * types — nothing here is guessed where a measurement could pin it.
 *
 *   events   V2Stream.events(type, data) → [{type, properties}] in the 1.x
 *            vocabulary. Every emitted event keeps the sessionID it came
 *            from, so the bridge's per-thread dispatch isolates unrelated
 *            sessions by construction. State (the tool names, the assistant
 *            messages a step.ended must re-emit whole, the turn's user
 *            message, the model/agent a session last ran) is per session.
 *   bodies   rulesToV2 translates the 1.x ruleset onto 2.x's {action,
 *            resource, effect} — deny becomes ask, because the free tier
 *            refuses deny rules; the bridge's decide() still answers every
 *            ask itself before a card could exist, so the safety intent
 *            holds.
 *   shapes   sessionFromV2 / messagesFromV2 unwrap the {location, data}
 *            envelope and normalize reads into what reload projects.
 *   errors   errorToV1 / httpRateLimit turn 2.x provider errors (the free
 *            tier's 429, with retryAfterMs) into the {name, data} shape
 *            errorInfoOf reads — rateLimitExceeded, the wait said in plain
 *            words. Nothing here marks a model unavailable: a 429 is a state
 *            the surface shows, never a verdict.
 */

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

/** The 2.x wire wraps responses in {location, data}; the bridge reads bodies. */
export function unwrap(payload) {
  return isRecord(payload) && 'data' in payload ? payload.data : payload
}

/** ms → "17 h 06 min" / "5 min" / "40 s": the wait a free-tier 429 reports. */
export function formatWaitMs(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000))
  if (total < 90) return `${total} s`
  const minutes = Math.round(total / 60)
  if (minutes < 90) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`
}

/**
 * 2.x provider error → the 1.x {name, data:{message, statusCode}} shape
 * errorInfoOf reads (a 429 lands on rateLimitExceeded there). retryAfterMs —
 * when the provider said how long the free tier is spent — is said in the
 * message: the app's TurnError has no field for it, and the user should see
 * that this recovers on its own.
 */
export function errorToV1(error) {
  if (!isRecord(error)) return null
  const status = Number.isInteger(error.status) ? error.status : undefined
  const retryAfterMs = Number(error.retryAfterMs)
  const base = typeof error.message === 'string' && error.message ? error.message : (typeof error.type === 'string' && error.type) || 'The turn failed.'
  // "rate limit" said in words too: retryNotice classifies the wait notice by its text alone.
  const wait = retryAfterMs > 0 ? ` — the free-tier rate limit renews in ${formatWaitMs(retryAfterMs)}; it recovers on its own. You can switch to another provider in Settings › Cores meanwhile.` : ''
  return {
    name: (typeof error.type === 'string' && error.type) || 'ProviderError',
    data: { message: `${base}${wait}`, ...(status !== undefined ? { statusCode: status } : {}) },
  }
}

/**
 * An HTTP 429 on the turn's own POST (the request never became a turn) →
 * {message, codexErrorInfo} for the RpcError the app sees, or null for any
 * other failure. 1.x errors carry no status and stay untouched.
 */
export function httpRateLimit(error) {
  if (!isRecord(error) || error.status !== 429) return null
  const retryAfterMs = Number(error.body?.data?.retryAfterMs ?? error.body?.retryAfterMs)
  const base = error.message || 'The request was rate limited.'
  return {
    message: retryAfterMs > 0 ? `${base} — the free-tier rate limit renews in ${formatWaitMs(retryAfterMs)}; it recovers on its own. You can switch to another provider in Settings › Cores meanwhile.` : base,
    codexErrorInfo: 'rateLimitExceeded',
  }
}

/** 1.x rules [{permission, pattern, action}] → 2.x [{action, resource, effect}]. */
export function rulesToV2(rules) {
  const out = []
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!isRecord(rule) || typeof rule.permission !== 'string' || !rule.permission) continue
    out.push({
      action: rule.permission,
      resource: typeof rule.pattern === 'string' && rule.pattern ? rule.pattern : '*',
      // The free tier 403s deny rules (FreeTierError): ask instead — decide()
      // still answers every ask before a card could exist, so a denied tool
      // call is refused here either way.
      effect: rule.action === 'deny' ? 'ask' : rule.action === 'allow' || rule.action === 'ask' ? rule.action : 'ask',
    })
  }
  return out
}

/** 2.x session read → the 1.x session info the bridge threads on (directory, time, parentID, model…). */
export function sessionFromV2(info, directory) {
  const data = unwrap(info)
  if (!isRecord(data) || typeof data.id !== 'string' || !data.id) return null
  // The 2.x session names its folder itself (location.directory); the caller's cwd is only the fallback.
  const resolved = (isRecord(data.location) && typeof data.location.directory === 'string' && data.location.directory)
    || (typeof data.directory === 'string' && data.directory)
    || (typeof directory === 'string' && directory)
    || null
  return resolved ? { ...data, directory: resolved } : data
}

/** A 2.x list endpoint's rows, whether the body came bare or inside the {data} envelope. */
export function listFromV2(payload) {
  const data = unwrap(payload)
  return Array.isArray(data) ? data : []
}

/**
 * 2.x GET /api/config rows → the 1.x merged config object: an array of
 * {type, path, info} read on the live 2.2.6 service, one entry per config
 * file (user, project, …). They are deep-merged in list order, last file
 * wins — the order the service reads them in is unmeasured; the E2E prints
 * the entry types it saw. A 1.x /config answer (one object) passes through.
 */
export function configFromV2(payload) {
  const data = unwrap(payload)
  if (isRecord(data)) return data
  const out = {}
  for (const row of Array.isArray(data) ? data : []) {
    if (!isRecord(row) || !isRecord(row.info)) continue
    mergeInto(out, row.info)
  }
  return out
}

/** Deep-merge source over target (objects recurse, everything else replaces — last file wins). */
function mergeInto(target, source) {
  for (const [key, value] of Object.entries(source)) {
    target[key] = isRecord(value) && isRecord(target[key]) ? mergeInto(target[key], value) : value
  }
  return target
}

/**
 * 2.x GET /api/mcp rows → the {name: {status, error}} record the 1.x status
 * list reads beside. The row shape was not measurable on the probe machine
 * (its service ran zero connectors), so only rows that name themselves map —
 * anything else leaves the status empty and the config's enabled flag speaks.
 */
export function statusesFromV2(payload) {
  const rows = listFromV2(payload)
  const out = {}
  for (const row of rows) {
    if (!isRecord(row) || typeof row.name !== 'string' || !row.name) continue
    out[row.name] = {
      ...(typeof row.status === 'string' ? { status: row.status } : {}),
      ...(typeof row.error === 'string' ? { error: row.error } : {}),
    }
  }
  return out
}

/**
 * 2.x GET /api/provider rows (Provider.Info: what the service can build —
 * id, name, activation, package; no credential fields) → the 1.x
 * {connected, all} readAccount consumes. 1.x lists a provider as connected
 * whenever the agent can build it, which is exactly what 2.x "active" means,
 * so every row maps to both: credentialOf then tells account (a stored
 * credential), free tier (a flavor.freeProviders id), or a keyless provider
 * ('none' — needs no sign-in, like 1.x's) apart.
 */
export function providerListFromV2(payload) {
  const rows = listFromV2(payload).filter((row) => isRecord(row) && typeof row.id === 'string' && row.id)
  return {
    connected: rows.map((row) => row.id),
    all: rows.map((row) => ({ ...row, ...(typeof row.name === 'string' && row.name ? {} : { name: row.id }) })),
  }
}

/**
 * 2.x message listing → the [{info, parts}] entries projector.load reads. The
 * 2.x row is flat and says things the 1.x projection needs said otherwise,
 * from the official types (SessionMessageAssistant/User):
 *   role is `type` ('user' | 'assistant'; the other 2.x record types — idle,
 *   agent/model-switched, shell, skill, compaction — are rows the 1.x view
 *   has no place for and are dropped here, stage D).
 *   a user row's text/files become its text part; an assistant row's
 *   content[] becomes text/reasoning/tool parts with synthesized ids
 *   (`${messageID}:${kind}:${ordinal}` per kind, the scheme the live events
 *   use), so a later event's part replaces its stored copy.
 *   tool rows carry {id: callID, name, state: {status, input, content?,
 *   error?, metadata?}} — mapped onto the 1.x {callID, tool, state} part.
 *   parentID (the turn's user message) is not stored on 2.x rows:
 *   reconstructed as the newest user row before it — exactly what the 1.x
 *   projector groups a turn's items under (turns(): byUser.get(parentID)).
 *   errors convert through errorToV1, the shape errorInfoOf reads.
 *   `agent` is kept off the info: the projector routes MiMo slices by
 *   agentID, and a 2.x agent name must never read as one.
 */
export function messagesFromV2(list, sessionID) {
  const entries = Array.isArray(list) ? list : Array.isArray(list?.data) ? list.data : []
  const out = []
  let lastUser = null
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) continue
    if (entry.type === 'user') {
      lastUser = entry.id
      const parts = []
      if (typeof entry.text === 'string' && entry.text) parts.push({ id: `${entry.id}:text:0`, messageID: entry.id, sessionID, type: 'text', text: entry.text })
      for (const file of Array.isArray(entry.files) ? entry.files : []) {
        if (isRecord(file) && typeof file.url === 'string' && file.url) parts.push({ id: `${entry.id}:file:${parts.length}`, messageID: entry.id, sessionID, type: 'file', mime: typeof file.mime === 'string' && file.mime ? file.mime : 'application/octet-stream', filename: typeof file.filename === 'string' && file.filename ? file.filename : 'file', url: file.url })
      }
      out.push({ info: { id: entry.id, sessionID, role: 'user', time: isRecord(entry.time) ? entry.time : { created: 0 } }, parts })
      continue
    }
    if (entry.type !== 'assistant') continue
    const info = {
      id: entry.id,
      sessionID,
      role: 'assistant',
      parentID: typeof entry.parentID === 'string' && entry.parentID ? entry.parentID : lastUser,
      time: isRecord(entry.time) ? entry.time : { created: 0 },
      ...(isRecord(entry.model) && typeof entry.model.id === 'string' ? { modelID: entry.model.id, providerID: entry.model.providerID } : {}),
      ...(isRecord(entry.tokens) ? { tokens: entry.tokens } : {}),
      ...(entry.error ? { error: errorToV1(entry.error) } : {}),
      ...(typeof entry.finish === 'string' && entry.finish ? { finish: entry.finish } : {}),
    }
    const parts = []
    const ordinals = { text: 0, reasoning: 0 }
    for (const part of Array.isArray(entry.content) ? entry.content : []) {
      if (!isRecord(part)) continue
      if (part.type === 'text' || part.type === 'reasoning') {
        parts.push({ id: `${entry.id}:${part.type}:${ordinals[part.type]++}`, messageID: entry.id, sessionID, type: part.type, text: typeof part.text === 'string' ? part.text : '' })
      } else if (part.type === 'tool' && typeof part.id === 'string' && part.id) {
        const state = isRecord(part.state) ? part.state : {}
        const output = contentToText(state.content)
        parts.push({
          id: `${entry.id}:tool:${part.id}`, messageID: entry.id, sessionID,
          type: 'tool', callID: part.id, tool: typeof part.name === 'string' && part.name ? part.name : 'tool',
          state: {
            status: state.status === 'completed' ? 'completed' : state.status === 'error' ? 'error' : state.status === 'running' ? 'running' : 'pending',
            ...(isRecord(state.input) ? { input: state.input } : { input: {} }),
            ...(output ? { output } : {}),
            ...(isRecord(state.metadata) ? { metadata: state.metadata } : {}),
            ...(state.error ? { error: errorToV1(state.error) } : {}),
          },
        })
      }
    }
    out.push({ info, parts })
  }
  return out
}

/**
 * The 2.x stream's per-session state and its translation into the 1.x event
 * vocabulary. One instance per bridge; `events` never throws on wire
 * surprises — an untranslatable event degrades to nothing, the way 1.x
 * events the bridge does not know degrade today.
 */
export class V2Stream {
  constructor() {
    // The user message a turn's assistant messages belong to (their parentID:
    // the projector groups a turn's items under it).
    this.lastUser = new Map()
    // Tool name per call, from tool.input.started (the later tool events
    // carry the call id but not the name).
    this.tools = new Map()
    // Assistant message infos, whole: step.started makes them, step.ended
    // re-emits them with their tokens (upsertMessage replaces wholesale).
    this.infos = new Map()
    // The model/agent this bridge last set or saw the session run (the
    // per-turn sync POSTs only when this differs).
    this.selections = new Map()
    // A user message's created time, first seen: the same message is emitted
    // twice (the prompt POST's answer injected here, then the stream's echo,
    // which carries no time) — one history row, so the echo must not move it.
    this.userCreated = new Map()
    // Sessions with an execution in flight: reload's busy answer on 2.x (no
    // /session/status route there).
    this.executing = new Set()
  }

  reset() {
    this.lastUser.clear()
    this.tools.clear()
    this.infos.clear()
    this.selections.clear()
    this.userCreated.clear()
    this.executing.clear()
  }

  selection(sessionID) { return this.selections.get(sessionID) ?? null }

  noteSelection(sessionID, selection) {
    this.selections.set(sessionID, {
      model: isRecord(selection?.model) ? { ...selection.model } : null,
      agent: typeof selection?.agent === 'string' && selection.agent ? selection.agent : undefined,
    })
  }

  /** Whether a session has an execution in flight (reload's busy on 2.x). */
  live(sessionID) { return this.executing.has(sessionID) }

  /**
   * One 2.x event → the 1.x events it means. Returns [] for events the 1.x
   * contract has no row for (usage, instructions, synthetic prompts,
   * compaction, the global plugin/mcp noise): they exist on the wire, the
   * app has no place for them.
   */
  events(type, data) {
    const sessionID = isRecord(data) && typeof data.sessionID === 'string' ? data.sessionID : null
    if (!sessionID) return []
    switch (type) {
      case 'session.created': {
        // The session's own model (its create body's pick) seeds the selection cache: the per-turn sync
        // POSTs then only what changed from here.
        if (isRecord(data.model) && typeof data.model.id === 'string') {
          this.noteSelection(sessionID, { ...this.selection(sessionID), model: { providerID: data.model.providerID, id: data.model.id, ...(data.model.variant ? { variant: data.model.variant } : {}) } })
        }
        return []
      }
      case 'session.deleted':
      case 'session.renamed':
      case 'session.archived':
      case 'session.forked':
      case 'session.moved':
      case 'session.updated':
      case 'session.permissions':
      case 'session.metadata.updated':
      case 'session.instructions.updated':
      case 'session.usage.updated':
      case 'session.synthetic':
      case 'session.compaction.started':
      case 'session.compaction.delta':
      case 'session.compaction.ended':
      case 'session.compaction.failed':
      case 'session.revert.staged':
      case 'session.revert.committed':
      case 'session.revert.cleared':
      case 'session.step.failed': return []
      case 'session.inbox.enqueued': return this.userMessage(sessionID, data)
      case 'session.execution.started':
        this.executing.add(sessionID)
        return this.none()
      case 'session.execution.succeeded':
      case 'session.execution.interrupted': return this.executionEnd(sessionID, [{ type: 'session.idle', properties: { sessionID } }])
      case 'session.execution.failed': {
        const error = errorToV1(data.error)
        return this.executionEnd(sessionID, [
          ...(error ? [{ type: 'session.error', properties: { sessionID, error } }] : []),
          { type: 'session.idle', properties: { sessionID } },
        ])
      }
      case 'session.step.started': return this.stepStarted(sessionID, data)
      case 'session.step.ended': return this.stepEnded(sessionID, data)
      case 'session.step.streamed': return this.none()
      case 'session.retry.scheduled': return [{
        type: 'session.status',
        properties: { sessionID, status: { type: 'retry', attempt: Number.isInteger(data.attempt) ? data.attempt : 1, message: errorToV1(data.error)?.data.message ?? 'Retrying…', next: Number.isFinite(data.at) ? data.at : null } },
      }]
      case 'session.status': {
        const status = data.status
        if (isRecord(status) && typeof status.type === 'string') return [{ type: 'session.status', properties: { sessionID, status } }]
        // The retry shape (attempt/message/next, no type on the wire): the 1.x retry status.
        if (isRecord(status) && Number.isInteger(status.attempt)) {
          return [{
            type: 'session.status',
            properties: {
              sessionID,
              status: {
                type: 'retry',
                attempt: status.attempt,
                message: typeof status.message === 'string' && status.message ? status.message : 'Retrying…',
                ...(isRecord(status.action) ? { action: status.action } : {}),
                ...(Number.isFinite(status.next) ? { next: status.next } : {}),
              },
            },
          }]
        }
        return []
      }
      case 'session.text.started': return this.partStarted(sessionID, data, 'text')
      case 'session.text.delta': return this.partDelta(sessionID, data, 'text')
      case 'session.text.ended': return this.partEnded(sessionID, data, 'text')
      case 'session.reasoning.started': return this.partStarted(sessionID, data, 'reasoning')
      case 'session.reasoning.delta': return this.partDelta(sessionID, data, 'reasoning')
      case 'session.reasoning.ended': return this.partEnded(sessionID, data, 'reasoning')
      case 'session.tool.input.started': return this.toolStarted(sessionID, data)
      case 'session.tool.input.delta':
      case 'session.tool.input.ended': return this.none()
      case 'session.tool.called': return this.toolUpdate(sessionID, data, { status: 'running', input: data.input })
      case 'session.tool.progress': return this.toolUpdate(sessionID, data, { status: 'running', metadata: data.metadata })
      case 'session.tool.success': return this.toolUpdate(sessionID, data, { status: 'completed', output: contentToText(data.content), metadata: data.metadata }, true)
      case 'session.tool.failed': return this.toolUpdate(sessionID, data, { status: 'error', output: contentToText(data.content) ?? data.error?.message, metadata: data.metadata, error: errorToV1(data.error) }, true)
      case 'session.model.selected': {
        this.noteSelection(sessionID, { ...this.selection(sessionID), model: isRecord(data.model) ? { providerID: data.model.providerID, id: data.model.id, ...(data.model.variant ? { variant: data.model.variant } : {}) } : null })
        return this.none()
      }
      case 'session.agent.selected': {
        this.noteSelection(sessionID, { ...this.selection(sessionID), agent: typeof data.agent === 'string' ? data.agent : undefined })
        return this.none()
      }
      case 'permission.asked': return [{
        type: 'permission.asked',
        properties: {
          sessionID,
          id: data.id,
          permission: data.action,
          patterns: Array.isArray(data.resources) ? data.resources : [],
          ...(isRecord(data.metadata) ? { metadata: data.metadata } : {}),
          // 2.x says where the ask came from (tool call id + its message);
          // 1.x carried the same facts flat.
          ...(isRecord(data.source) && data.source.type === 'tool' ? { tool: { callID: data.source.id, messageID: data.source.messageID } } : {}),
          // 2.x's `save` lists what an "Allow for this session" grant would
          // remember — 1.x's `always`. Non-empty is what makes the card's
          // session grant offerable (onPermission).
          ...(Array.isArray(data.save) && data.save.length ? { always: data.save } : {}),
          ...(typeof data.message === 'string' && data.message ? { message: data.message } : {}),
        },
      }]
      case 'permission.replied': return [{ type: 'permission.replied', properties: { sessionID, requestID: data.requestID } }]
      case 'form.created': return this.formNotice(sessionID, data)
      default: return this.none()
    }
  }

  none() { return [] }

  executionEnd(sessionID, out) {
    this.executing.delete(sessionID)
    this.tools.delete(sessionID)
    this.infos.delete(sessionID)
    return out
  }

  /** The turn's user message: from the prompt POST's response or the enqueued event (same item shape, same id). */
  userMessage(sessionID, data) {
    const item = data.item
    if (!isRecord(item) || item.type !== 'user' || !isRecord(item.payload)) return this.none()
    const id = typeof data.inboxID === 'string' && data.inboxID ? data.inboxID : null
    if (!id) return this.none()
    this.lastUser.set(sessionID, id)
    // The POST's answer says time.created; the enqueued event's item says neither id nor time (the inboxID is
    // the id). The echo of a message this bridge already emitted reuses the created time first seen — a
    // Date.now() here would move the user message after its own assistant, and the turn would read interrupted.
    const seen = this.userCreated.get(id)
    const created = Number.isFinite(item.time?.created) ? item.time.created
      : Number.isFinite(item.created) ? item.created
      : Number.isFinite(seen) ? seen : Date.now()
    this.userCreated.set(id, created)
    const info = { id, sessionID, role: 'user', time: { created } }
    // The turn machinery reads the remembered input for the item's content;
    // this part is what an outside prompt (another client on the service)
    // shows, and what keeps a duplicate injection idempotent.
    const part = { id: `${id}:text:0`, messageID: id, sessionID, type: 'text', text: typeof item.payload.text === 'string' ? item.payload.text : '' }
    return [
      { type: 'message.updated', properties: { info } },
      { type: 'message.part.updated', properties: { part } },
    ]
  }

  assistantInfo(sessionID, messageID) {
    let mine = this.infos.get(sessionID)
    if (!mine) this.infos.set(sessionID, mine = new Map())
    return mine.get(messageID) ?? null
  }

  stepStarted(sessionID, data) {
    const messageID = typeof data.assistantMessageID === 'string' && data.assistantMessageID ? data.assistantMessageID : null
    if (!messageID) return this.none()
    let mine = this.infos.get(sessionID)
    if (!mine) this.infos.set(sessionID, mine = new Map())
    const info = {
      id: messageID,
      sessionID,
      role: 'assistant',
      // The projector groups a turn's items under the assistant message's
      // parentID (turns(): byUser.get(info.parentID)) — 2.x never says it,
      // the turn's user message is what this bridge posted.
      parentID: this.lastUser.get(sessionID),
      time: { created: Number.isFinite(data.started) ? data.started : Date.now() },
      ...(isRecord(data.model) && typeof data.model.id === 'string' ? { modelID: data.model.id, providerID: data.model.providerID } : {}),
    }
    mine.set(messageID, info)
    return [{ type: 'message.updated', properties: { info } }]
  }

  stepEnded(sessionID, data) {
    const messageID = typeof data.assistantMessageID === 'string' && data.assistantMessageID ? data.assistantMessageID : null
    if (!messageID) return this.none()
    const previous = this.assistantInfo(sessionID, messageID)
    const info = {
      ...(previous ?? { id: messageID, sessionID, role: 'assistant', parentID: this.lastUser.get(sessionID) }),
      // A later step.ended's totals win: a message's tokens are whole, and
      // upsertMessage replaces info wholesale anyway.
      ...(isRecord(data.tokens) ? { tokens: data.tokens } : {}),
      time: { created: previous?.time?.created ?? Date.now(), completed: Date.now() },
    }
    return [{ type: 'message.updated', properties: { info } }]
  }

  partID(data, kind) {
    return typeof data.assistantMessageID === 'string' && Number.isInteger(data.ordinal)
      ? `${data.assistantMessageID}:${kind}:${data.ordinal}`
      : null
  }

  partStarted(sessionID, data, kind) {
    const partID = this.partID(data, kind)
    if (!partID) return this.none()
    return [{ type: 'message.part.updated', properties: { part: { id: partID, messageID: data.assistantMessageID, sessionID, type: kind, text: '' } } }]
  }

  partDelta(sessionID, data, kind) {
    const partID = this.partID(data, kind)
    if (!partID || typeof data.delta !== 'string' || !data.delta) return this.none()
    // sessionID rides along: the 1.x delta has no field of its own to route by (the whole-part
    // updates carry it on their part), and the bridge dispatches every event by session.
    return [{ type: 'message.part.delta', properties: { sessionID, messageID: data.assistantMessageID, partID, field: 'text', delta: data.delta } }]
  }

  partEnded(sessionID, data, kind) {
    const partID = this.partID(data, kind)
    if (!partID) return this.none()
    // The whole part replaces the skeleton + deltas: the final text is exact
    // even where a delta went missing on a reconnect.
    return [{ type: 'message.part.updated', properties: { part: { id: partID, messageID: data.assistantMessageID, sessionID, type: kind, text: typeof data.text === 'string' ? data.text : '' } } }]
  }

  toolStarted(sessionID, data) {
    const callID = typeof data.id === 'string' && data.id ? data.id : null
    if (!callID) return this.none()
    let mine = this.tools.get(sessionID)
    if (!mine) this.tools.set(sessionID, mine = new Map())
    const tool = typeof data.name === 'string' && data.name ? data.name : 'tool'
    mine.set(callID, { tool, input: {} })
    return [{ type: 'message.part.updated', properties: { part: {
      id: `${data.assistantMessageID}:tool:${callID}`, messageID: data.assistantMessageID, sessionID,
      type: 'tool', callID, tool,
      // The row shows the tool name at once; its input lands with
      // tool.called (2.x streams the JSON input in deltas; the 1.x contract
      // has whole states, not input streams).
      state: { status: 'pending', input: {} },
    } } }]
  }

  toolUpdate(sessionID, data, patch, done = false) {
    const callID = typeof data.id === 'string' && data.id ? data.id : null
    if (!callID) return []
    let mine = this.tools.get(sessionID)
    if (!mine) this.tools.set(sessionID, mine = new Map())
    const known = isRecord(mine.get(callID)) ? mine.get(callID) : null
    const tool = known?.tool ?? (typeof data.name === 'string' && data.name ? data.name : 'tool')
    // The input the call already showed survives an update that says nothing about it
    // (a progress event carries metadata only; the row must not lose its arguments).
    const input = isRecord(patch.input) ? patch.input : known?.input ?? {}
    if (done) mine.delete(callID)
    else mine.set(callID, { tool, input })
    const state = { status: 'running', input }
    if (patch.status) state.status = patch.status
    if (patch.output !== undefined) state.output = patch.output
    if (isRecord(patch.metadata)) state.metadata = patch.metadata
    if (patch.error) state.error = patch.error
    return [{ type: 'message.part.updated', properties: { part: {
      id: `${data.assistantMessageID}:tool:${callID}`, messageID: data.assistantMessageID, sessionID,
      type: 'tool', callID, tool, state,
    } } }]
  }

  /**
   * A 2.x agent question (form). The 1.x question card cannot reply to it
   * (different route, different shape — stage D), so the ask surfaces as a
   * readable assistant line instead of a silent hang; the user can stop the
   * turn (interrupt is wired) or answer it in the OpenCode TUI.
   */
  formNotice(sessionID, data) {
    const form = isRecord(data.form) ? data.form : {}
    this.formSeq = (this.formSeq ?? 0) + 1
    const id = typeof form.id === 'string' && form.id ? form.id : `unknown-${this.formSeq}`
    const messageID = `${sessionID}:form:${id}`
    const fields = (Array.isArray(form.fields) ? form.fields : [])
      .filter((field) => isRecord(field) && !field.hidden)
      .map((field) => `- ${typeof field.title === 'string' && field.title ? field.title : field.key ?? '?'}${field.required ? ' (required)' : ''}`)
      .join('\n')
    const text = `${typeof form.title === 'string' && form.title ? form.title : 'The agent asks for your input.'}\n${fields ? `\n${fields}\n` : ''}\n(OpenCode 2.x agent questions cannot be answered from this app yet.)`
    const info = { id: messageID, sessionID, role: 'assistant', time: { created: Date.now() } }
    const part = { id: `${messageID}:text:0`, messageID, sessionID, type: 'text', text }
    return [
      { type: 'message.updated', properties: { info } },
      { type: 'message.part.updated', properties: { part } },
    ]
  }
}

/** A 2.x tool result's content blocks → the output text a tool part shows. */
function contentToText(content) {
  const blocks = Array.isArray(content) ? content : []
  const lines = []
  for (const block of blocks) {
    if (!isRecord(block)) continue
    if (typeof block.text === 'string') lines.push(block.text)
    else if (typeof block.uri === 'string') lines.push(`${typeof block.name === 'string' && block.name ? block.name : block.mime ?? 'attachment'}: ${block.uri}`)
  }
  return lines.length ? lines.join('\n') : null
}
