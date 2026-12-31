import test from 'node:test'
import assert from 'node:assert/strict'
import { blockedToolsFor, detectInteractionMode, interactionInstruction, interactionRules, isBlockedInteractionTool } from '../packages/opencode-bridge/src/interaction-mode.js'
import { pluginSource } from '../packages/opencode-bridge/src/plugin.js'

test('explicit Preview browser work selects browser routing', () => {
  assert.equal(detectInteractionMode([{ type: 'text', text: 'Use ONLY Agentic Studio native Preview Browser tools and open github.com.' }]), 'browser')
  assert.deepEqual(blockedToolsFor('browser').slice(0, 3), ['execute', 'bash', 'shell'])
  assert.equal(isBlockedInteractionTool('execute', 'browser'), true)
  assert.equal(isBlockedInteractionTool('preview_start', 'browser'), false)
  assert.match(interactionInstruction('browser'), /native Preview tools directly/)
})

test('explicit Windows Computer Use work selects computer routing', () => {
  assert.equal(detectInteractionMode('Windows Computer Use: open Notepad and call app_screenshot.'), 'computer')
  assert.equal(interactionRules('computer').some((rule) => rule.permission === 'execute'), true)
  assert.equal(isBlockedInteractionTool('terminal', 'computer'), true)
})

test('ordinary coding requests stay unchanged', () => {
  assert.equal(detectInteractionMode('Fix the React component and run its unit tests.'), null)
  assert.deepEqual(interactionRules(null), [])
  assert.match(pluginSource(), /INTERACTION_BLOCKED/)
})
