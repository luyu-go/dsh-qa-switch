import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BUILTIN_READ_ONLY_TOOLS,
  COMMAND_NAME,
  Config,
  DEFAULT_POLICY,
  PROJECTION_KEY,
  createQaProjection,
  foldQaState,
  initialQaState,
  isToolAllowed,
} from '../index.js'

test('built-in read-only allowlist is unique and frozen', () => {
  assert.equal(Object.isFrozen(BUILTIN_READ_ONLY_TOOLS), true)
  assert.equal(new Set(BUILTIN_READ_ONLY_TOOLS).size, BUILTIN_READ_ONLY_TOOLS.length)
  assert.ok(BUILTIN_READ_ONLY_TOOLS.includes('web_search'))
  assert.ok(BUILTIN_READ_ONLY_TOOLS.includes('read'))
})

test('read-only and network query tools are allowed', () => {
  const allowed = [
    'read',
    'read_file',
    'read_range',
    'read_image',
    'view_file',
    'glob',
    'grep',
    'lsp',
    'skill',
    'web_search',
    'web_fetch',
    'fetch_url',
    'fetch_recall',
    'recall',
    'search',
    'list_directory',
    'query_docs',
    'find_files',
    'get_goal',
    'list_agents',
    'wait_agent',
    'list_subagent_models',
    'job_list',
    'job_output',
    'schedule_list',
    'schedule_view',
    'archive_list',
    'archive_history',
    'timeline_read',
    'timeline_pull',
    'tool_catalog',
    'cordis_inspect',
    'load_workspace_dependencies',
    'ask_user_question',
    'github_status',
    'github_read',
    'github_search',
    'github_diff',
    'github_accel_resolve',
    'github_accel_probe',
    'github_accel_read',
    'mcp_list_resources',
    'read_mcp_resource',
    'mcp__docs__search_docs',
    'mcp__docs__read_page',
    'server.read_file',
    'server.search_index',
    'tool:get_record',
  ]
  for (const name of allowed) {
    assert.equal(isToolAllowed(name), true, `${name} should be allowed`)
  }
})

test('mutating, executing, delegating and unknown tools fail closed', () => {
  const denied = [
    'write',
    'edit',
    'apply_patch',
    'str_replace_editor',
    'bash',
    'pwsh',
    'shell',
    'job_kill',
    'terminal_open',
    'terminal_close',
    'terminal_signal',
    'subagent',
    'subagent_fork',
    'send_message',
    'spawn_teammate',
    'team_task_create',
    'team_task_update',
    'workflow',
    'todo_write',
    'present',
    'create_goal',
    'update_goal',
    'schedule_create',
    'schedule_edit',
    'timeline_tree',
    'timeline_tasks',
    'timeline_reply',
    'archive_sessions',
    'archive_restore',
    'plugin_manager',
    'cordis_define',
    'cordis_run',
    'office_convert',
    'office_recalculate',
    'office_render',
    'computer_use',
    'cua_run_code',
    'github_file',
    'github_pr',
    'github_issue',
    'github_repo',
    'github_ref',
    'github_review',
    'github_pr_create',
    'github_issue_create',
    'github_actions',
    'github_org',
    'github_api',
    'github_release',
    'github_extract',
    'github_workspace',
    'github_accel_download',
    'github_accel_clone',
    'mcp__fs__write_file',
    'mcp__git__delete_branch',
    'mcp__db__execute_sql',
    'get_or_create_file',
    'read_and_delete',
    'search_and_replace',
    'list_and_remove',
    'unknown_vendor_tool',
    '',
    undefined,
  ]
  for (const name of denied) {
    assert.equal(isToolAllowed(name), false, `${String(name)} should be denied`)
  }
})

test('configuration allow list and deny list override the classifier', () => {
  assert.equal(isToolAllowed('mcp__db__run_readonly_query'), false)
  assert.equal(isToolAllowed('mcp__db__run_readonly_query', { allowTools: ['mcp__db__run_readonly_query'] }), true)
  assert.equal(isToolAllowed('read', { denyTools: ['read'] }), false)
  assert.equal(isToolAllowed('custom', { allowTools: ['custom'], denyTools: ['custom'] }), false)
  assert.equal(isToolAllowed('mcp__docs__search_docs', { denyTools: ['mcp__docs__search_docs'] }), false)
  assert.equal(isToolAllowed('web_search', { denyTools: new Set(['web_search']) }), false)
})

test('Config accepts an empty row and validates optional fields', () => {
  assert.deepEqual(Config.parse({}), {})
  const parsed = Config.parse({
    section: 'Read only.',
    allowTools: ['mcp__docs__search_docs'],
    denyTools: ['web_fetch'],
  })
  assert.equal(parsed.section, 'Read only.')
  assert.deepEqual(parsed.allowTools, ['mcp__docs__search_docs'])
  assert.deepEqual(parsed.denyTools, ['web_fetch'])
  assert.equal(Config.safeParse({ section: '' }).success, false)
  assert.equal(Config.safeParse({ unknown: true }).success, false)
})

test('policy text covers read-only restriction and queued interjections in both languages', () => {
  assert.match(DEFAULT_POLICY, /read-only/)
  assert.match(DEFAULT_POLICY, /interjection/i)
  assert.match(DEFAULT_POLICY, /只读/)
  assert.match(DEFAULT_POLICY, /插话|中途/)
})

test('projection definition is valid and exposes only active/pending to the client', () => {
  const definition = createQaProjection()
  assert.equal(definition.key, PROJECTION_KEY)
  assert.equal(definition.stateVersion, 1)
  const initial = definition.init({}, 0)
  assert.deepEqual(definition.stateSchema.parse(initial), initialQaState())
  assert.deepEqual(definition.wire.viewSchema.parse(definition.wire.view(initial)), { active: false, pending: false })
  assert.equal(definition.apply(initial, { type: 'tool/result', data: {} }), initial)
  assert.equal(definition.apply(initial, { type: 'command/run', data: { name: 'other' } }), initial)
})

test('idle /ask activates and /ask off deactivates when the command settles', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
    return state
  }

  step('command/run', { commandId: '1', name: COMMAND_NAME, args: '' })
  assert.equal(state.active, false)
  assert.deepEqual(def.wire.view(state), { active: false, pending: true })
  step('command/done', { commandId: '1', kind: 'success' })
  assert.equal(state.active, true)
  assert.equal(state.wanted, null)
  assert.deepEqual(def.wire.view(state), { active: true, pending: false })

  step('command/run', { commandId: '2', name: COMMAND_NAME, args: ' off ' })
  step('command/done', { commandId: '2', kind: 'success' })
  assert.equal(state.active, false)
  assert.deepEqual(def.wire.view(state), { active: false, pending: false })
})

test('a command that fails leaves the active and pending modes unchanged', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
  }

  step('turn/start', { turn: 1 })
  step('command/run', { commandId: 'ok', name: COMMAND_NAME, args: '' })
  step('command/done', { commandId: 'ok', kind: 'success' })
  assert.equal(state.active, false)
  assert.equal(state.wanted, true)

  step('command/run', { commandId: 'bad', name: COMMAND_NAME, args: 'hello' })
  step('command/done', { commandId: 'bad', kind: 'error', text: 'bad usage' })
  assert.equal(state.active, false)
  assert.equal(state.wanted, true)
  assert.equal(state.running, null)
  assert.deepEqual(def.wire.view(state), { active: false, pending: true })
})

test('enabling during an open turn is pending throughout that turn and applies only after it', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
    return state
  }

  step('turn/start', { turn: 1 })
  step('command/run', { commandId: 'cmd-1', name: COMMAND_NAME, args: '' })
  assert.deepEqual(def.wire.view(state), { active: false, pending: true })
  assert.equal(state.active, false)
  step('command/done', { commandId: 'cmd-1', kind: 'success' })
  // Still off for every remaining step of turn 1.
  assert.equal(state.active, false)
  assert.equal(state.wanted, true)
  assert.equal(state.queuedTurn, 1)
  assert.deepEqual(def.wire.view(state), { active: false, pending: true })

  const unchanged = state
  assert.equal(step('tool/call', { name: 'write' }), unchanged)
  assert.equal(step('assistant/message', {}), unchanged)

  // The next user prompt opens turn 2; only now does Q&A become effective.
  step('turn/start', { turn: 2 })
  assert.equal(state.active, true)
  assert.equal(state.wanted, null)
  assert.equal(state.openTurn, 2)
  assert.deepEqual(def.wire.view(state), { active: true, pending: false })
})

test('a pending request also becomes effective when the current turn ends', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
  }
  step('turn/start', { turn: 1 })
  step('command/run', { commandId: 'cmd-1', name: COMMAND_NAME, args: '' })
  step('command/done', { commandId: 'cmd-1', kind: 'success' })
  assert.equal(state.active, false)
  step('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(state.active, true)
  assert.equal(state.wanted, null)
  assert.equal(state.openTurn, null)
  step('turn/start', { turn: 2 })
  assert.equal(state.active, true)
})

test('disabling during an open turn keeps the current turn read-only until it ends', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
  }
  step('command/run', { commandId: 'on', name: COMMAND_NAME, args: '' })
  step('command/done', { commandId: 'on', kind: 'success' })
  step('turn/start', { turn: 1 })
  step('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(state.active, true)

  step('turn/start', { turn: 2 })
  step('command/run', { commandId: 'off', name: COMMAND_NAME, args: 'off' })
  step('command/done', { commandId: 'off', kind: 'success' })
  assert.equal(state.active, true)
  assert.equal(state.wanted, false)
  assert.deepEqual(def.wire.view(state), { active: true, pending: true })
  step('turn/end', { turn: 2, reason: { kind: 'completed' } })
  assert.equal(state.active, false)
  step('turn/start', { turn: 3 })
  assert.equal(state.active, false)
  assert.deepEqual(def.wire.view(state), { active: false, pending: false })
})

test('a second command during the same turn cancels a pending change', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
  }
  step('turn/start', { turn: 1 })
  step('command/run', { commandId: '1', name: COMMAND_NAME, args: '' })
  step('command/done', { commandId: '1', kind: 'success' })
  assert.equal(state.wanted, true)
  assert.equal(state.active, false)

  step('command/run', { commandId: '2', name: COMMAND_NAME, args: 'off' })
  step('command/done', { commandId: '2', kind: 'success' })
  assert.equal(state.wanted, null)
  assert.equal(state.active, false)
  assert.deepEqual(def.wire.view(state), { active: false, pending: false })
  step('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(state.active, false)
})

test('a command settling after its turn ended applies immediately without a third turn', () => {
  const def = createQaProjection()
  let state = def.init()
  const step = (type, data) => {
    state = def.apply(state, { type, data })
  }
  step('turn/start', { turn: 1 })
  step('command/run', { commandId: 'late', name: COMMAND_NAME, args: '' })
  step('turn/end', { turn: 1, reason: { kind: 'cancelled' } })
  step('command/done', { commandId: 'late', kind: 'success' })
  assert.equal(state.active, true)
  assert.equal(state.wanted, null)
  assert.equal(state.openTurn, null)
})

test('projection returns the same wire reference while view content is unchanged', () => {
  const def = createQaProjection()
  const s0 = def.init()
  const s1 = foldQaState(s0, { type: 'turn/start', data: { turn: 1 } })
  assert.notEqual(s1, s0)
  assert.equal(def.wire.view(s1), def.wire.view(s1))
})
