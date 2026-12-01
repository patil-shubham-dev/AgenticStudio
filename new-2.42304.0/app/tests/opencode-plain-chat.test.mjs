// OpenCode's descriptor advertises plain-chat support, and the bridge is still spawned with the
// explicit mode (never inferred from the core's name in the bridge itself). Tools are the default
// (the upstream approach); plain chat is the explicit opt-out.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { coreById } = require('../electron/core-registry.mjs')
const codex = require('../electron/codex.cjs')

test('the OpenCode descriptor advertises plain chat and model refresh', () => {
  const opencode = coreById('opencode')
  assert.equal(opencode.implies.plainChat, true)
  assert.equal(opencode.implies.modelRefresh, true)
})

test('the OpenCode bridge spawn asks for tools unless plain chat is explicit', () => {
  const hadBinary = process.env.CODEX_BINARY
  const hadMode = process.env.CODE_DESKTOP_CHAT_MODE
  delete process.env.CODEX_BINARY
  delete process.env.CODE_DESKTOP_CHAT_MODE
  try {
    codex.setCoreChoice({ core: 'opencode', agents: {} })
    const tools = codex.resolveCore()
    assert.equal(tools.kind, 'opencode')
    assert.equal(tools.env.CODE_DESKTOP_CHAT_MODE, 'tools')
    process.env.CODE_DESKTOP_CHAT_MODE = 'plain'
    assert.equal(codex.resolveCore().env.CODE_DESKTOP_CHAT_MODE, 'plain')
  } finally {
    delete process.env.CODE_DESKTOP_CHAT_MODE
    if (hadMode !== undefined) process.env.CODE_DESKTOP_CHAT_MODE = hadMode
    if (hadBinary !== undefined) process.env.CODEX_BINARY = hadBinary
    codex.setCoreChoice({ core: 'deepseek', agents: {} })
  }
})
