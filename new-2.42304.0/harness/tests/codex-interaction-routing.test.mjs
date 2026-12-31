import test from 'node:test'
import assert from 'node:assert/strict'
import { detectInteractionMode, interactionInstruction, interactionSelection, isBlockedInteractionTool } from '../packages/codex-app-server/src/interaction-mode.js'

test('DeepSeek core routes explicit native browser turns and preserves user selections', () => {
  const mode = detectInteractionMode('Use ONLY Agentic Studio native Preview Browser tools to open github.com.')
  assert.equal(mode, 'browser')
  const selection = interactionSelection({ disabled: ['skill'], disabledServers: ['docs'] }, mode)
  assert.deepEqual(selection.disabled, ['skill', 'execute', 'bash', 'shell', 'terminal', 'run_command', 'computer'])
  assert.deepEqual(selection.disabledServers, ['docs'])
  assert.equal(isBlockedInteractionTool('execute', mode), true)
  assert.equal(isBlockedInteractionTool('preview_start', mode), false)
  assert.match(interactionInstruction(mode), /native Preview tools directly/)
})

test('DeepSeek core routes explicit Windows Computer Use turns only', () => {
  assert.equal(detectInteractionMode('Windows Computer Use: open Notepad and use app_screenshot.'), 'computer')
  assert.equal(detectInteractionMode('Refactor the app and run unit tests.'), null)
  assert.equal(interactionSelection(null, null), null)
})
