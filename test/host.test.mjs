import test from 'node:test'
import assert from 'node:assert/strict'

import {
  COMMAND_NAME,
  NORMAL_POLICY,
  PROJECTION_KEY,
  SECTION_NAME,
  apply,
  createQaProjection,
  patchSteering,
} from '../index.js'

class FakeAgent {
  constructor(session, id = 'agent-1') {
    this.id = id
    this.session = session
    this.status = 'idle'
    this.queue = []
  }

  send(message, target, wakeup) {
    this.queue.push({ message, target, wakeup })
  }

  followup(input) {
    this.send(input, 'next-turn', true)
  }

  steer(input) {
    this.send(input, 'next-step', true)
  }

  inject(input) {
    this.send(input, 'next-step', false)
  }
}

class FakeSession {
  constructor(projection, id = 'session-1') {
    this.id = id
    this.projection = projection
    this.state = projection.definition.init()
    this.events = []
  }

  append(type, data) {
    const event = { type, data }
    this.events.push(event)
    this.state = this.projection.definition.apply(this.state, event)
    return { seq: this.events.length }
  }
}

function createHarness(version = 'modern', initialAgents = 1) {
  const cleanups = []
  const listeners = new Map()
  const guards = []
  const commands = new Map()
  const warnings = []
  const projectionState = { definition: createQaProjection(), key: null, legacy: version === 'legacy' }

  const ctx = {
    logger: { warn: message => warnings.push(message) },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(listener)
      return () => listeners.get(name)?.delete(listener)
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['commands'])
      callback(ctx)
    },
    commands: {
      register(definition) {
        commands.set(definition.name, definition)
        const dispose = () => commands.delete(definition.name)
        // Real Cordis ctx.inject owns this registration and disposes it when
        // the plugin fiber unloads; mirror that behavior in the harness.
        cleanups.push(dispose)
        return dispose
      },
    },
    systemPrompt: {
      getSectionOrder(name) {
        assert.equal(name, 'PLAN_POLICY')
        return 500
      },
      section(definition) {
        ctx.section = definition
        return () => {
          if (ctx.section === definition) ctx.section = undefined
        }
      },
    },
    tools: {
      guard(guard) {
        guards.push(guard)
        return () => {
          const index = guards.indexOf(guard)
          if (index >= 0) guards.splice(index, 1)
        }
      },
    },
    agents: {
      list: () => [...ctx.agentsList],
    },
    agentsList: [],
    sessionProjections: {
      register(definition) {
        projectionState.definition = definition
        projectionState.key = definition.key
        if (projectionState.legacy) return () => {}
        return Promise.resolve({
          stateOf: session => {
            if (session.projection !== projectionState) throw new Error('foreign session')
            return session.state
          },
          readerFor: session => () => session.state,
        })
      },
      stateOf(session, key) {
        assert.equal(key, PROJECTION_KEY)
        assert.equal(session.projection, projectionState)
        return session.state
      },
    },
  }

  for (let i = 0; i < initialAgents; i += 1) {
    const session = new FakeSession(projectionState, `session-${i + 1}`)
    const agent = new FakeAgent(session, `agent-${i + 1}`)
    ctx.agentsList.push(agent)
  }

  return {
    ctx,
    cleanups,
    listeners,
    guards,
    commands,
    warnings,
    projection: projectionState,
    createAgent(id = 'agent-new') {
      const agent = new FakeAgent(new FakeSession(projectionState, `session-${id}`), id)
      ctx.agentsList.push(agent)
      for (const listener of listeners.get('agent/created') ?? []) listener({ agent, source: 'startup' })
      return agent
    },
    guard(agent, name) {
      for (const guard of guards) {
        const denial = guard({ agent, name })
        if (denial !== undefined) return denial
      }
      return undefined
    },
    prompt(agent) {
      return ctx.section.text({ agent, session: agent.session })
    },
    async command(agent, rawInput) {
      const id = `${COMMAND_NAME}-${agent.session.events.length + 1}`
      agent.session.append('command/run', {
        commandId: id,
        name: COMMAND_NAME,
        args: rawInput,
        source: { kind: 'user' },
      })
      const result = commands.get(COMMAND_NAME).handler({
        agent,
        commandId: id,
        rawInput,
        attachments: [],
      })
      agent.session.append('command/done', {
        commandId: id,
        kind: result.kind,
        ...(result.text === undefined ? {} : { text: result.text }),
      })
      return result
    },
    async dispose() {
      for (const cleanup of cleanups.reverse()) cleanup()
      cleanups.length = 0
    },
  }
}

for (const version of ['modern', 'legacy']) {
  test(`[${version}] activation registers projection, policy, guard, command and patches existing agents`, async () => {
    const h = createHarness(version)
    await apply(h.ctx, {})
    assert.equal(h.projection.key, PROJECTION_KEY)
    assert.equal(h.projection.definition.key, PROJECTION_KEY)
    assert.equal(h.ctx.section.name, SECTION_NAME)
    assert.equal(h.ctx.section.order, 505)
    assert.equal(h.guards.length, 1)
    assert.equal(h.commands.has(COMMAND_NAME), true)
    assert.equal(h.warnings.length, 0)

    const agent = h.ctx.agentsList[0]
    assert.equal(h.prompt(agent), NORMAL_POLICY)
    assert.equal(h.guard(agent, 'write'), undefined)
    agent.steer('first')
    assert.equal(agent.queue.at(-1).target, 'next-step')
  })

  test(`[${version}] Q&A enforces read-only tools, policy and steering behavior per session`, async () => {
    const h = createHarness(version, 2)
    await apply(h.ctx, {})
    const [qa, other] = h.ctx.agentsList

    const on = await h.command(qa, '')
    assert.equal(on.kind, 'success')
    assert.equal(on.text, '')
    assert.equal(qa.session.state.active, true)

    // Another session is unaffected.
    assert.equal(h.guard(other, 'write'), undefined)
    assert.equal(h.prompt(other), NORMAL_POLICY)
    other.steer('other')
    assert.equal(other.queue.at(-1).target, 'next-step')

    // Read-only and network query tools stay usable.
    for (const name of ['read', 'glob', 'grep', 'lsp', 'skill', 'web_search', 'web_fetch', 'ask_user_question', 'github_read', 'mcp__docs__search_docs']) {
      assert.equal(h.guard(qa, name), undefined, `${name} should stay available`)
    }
    // Changing, executing, delegating and unknown tools are denied before dispatch.
    for (const name of ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'subagent', 'workflow', 'schedule_create', 'cua_run_code', 'github_pr', 'github_accel_download', 'mcp__fs__write_file', 'unknown_vendor_tool']) {
      const denial = h.guard(qa, name)
      assert.equal(typeof denial, 'string', `${name} should be denied`)
      assert.match(denial, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      assert.match(denial, /只读/)
      assert.match(denial, /read-only/i)
    }

    assert.equal(h.prompt(qa), h.ctx.section.text({ agent: qa }))
    assert.match(h.prompt(qa), /【问答模式已开启】/)

    // Interjections are redirected to the next-turn queue; internal injection is not.
    qa.queue.length = 0
    qa.steer('follow up')
    assert.deepEqual(qa.queue.at(-1), { message: 'follow up', target: 'next-turn', wakeup: true })
    qa.send('direct steering', 'next-step', true)
    assert.equal(qa.queue.at(-1).target, 'next-turn')
    qa.inject('internal context')
    assert.equal(qa.queue.at(-1).target, 'next-step')
    assert.equal(qa.queue.at(-1).wakeup, false)
    qa.followup('normal queue')
    assert.equal(qa.queue.at(-1).target, 'next-turn')

    const off = await h.command(qa, 'off')
    assert.equal(off.kind, 'success')
    assert.equal(off.text, '')
    assert.equal(qa.session.state.active, false)
    assert.equal(h.prompt(qa), NORMAL_POLICY)
    assert.equal(h.guard(qa, 'write'), undefined)
    qa.queue.length = 0
    qa.steer('steer again')
    assert.equal(qa.queue.at(-1).target, 'next-step')
  })

  test(`[${version}] toggling mid-turn applies next turn and keeps current turn steering available`, async () => {
    const h = createHarness(version, 1)
    await apply(h.ctx, {})
    const agent = h.ctx.agentsList[0]
    agent.status = 'running'
    agent.session.append('turn/start', { turn: 1 })

    // Prior to the click, steering is available in the current turn.
    agent.queue.length = 0
    agent.steer('interjection before toggle')
    assert.equal(agent.queue.at(-1).target, 'next-step')

    const queued = await h.command(agent, '')
    assert.equal(queued.kind, 'success')
    assert.equal(queued.text, '')
    assert.equal(agent.session.state.active, false)
    assert.deepEqual(h.projection.definition.wire.view(agent.session.state), { active: false, pending: true })

    // The running turn is still unchanged: writes are not yet blocked, policy
    // is not yet injected, and interjections are still delivered immediately.
    assert.equal(h.guard(agent, 'write'), undefined)
    assert.equal(h.prompt(agent), NORMAL_POLICY)
    agent.steer('interjection after toggle, same turn')
    assert.equal(agent.queue.at(-1).target, 'next-step')

    agent.session.append('tool/call', { name: 'write' })
    assert.equal(agent.session.state.active, false)
    assert.equal(agent.queue.at(-1).target, 'next-step')

    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    agent.status = 'idle'
    assert.equal(agent.session.state.active, true)
    assert.deepEqual(h.projection.definition.wire.view(agent.session.state), { active: true, pending: false })

    agent.status = 'running'
    agent.session.append('turn/start', { turn: 2 })
    assert.equal(agent.session.state.active, true)
    assert.match(h.prompt(agent), /【问答模式已开启】/)
    assert.match(h.guard(agent, 'write'), /blocked/)
    assert.equal(h.guard(agent, 'read'), undefined)
    agent.steer('interjection while QA applies')
    assert.equal(agent.queue.at(-1).target, 'next-turn')

    // Turning it off mid-turn also waits for the current turn to finish.
    const leaving = await h.command(agent, 'off')
    assert.equal(leaving.kind, 'success')
    assert.equal(leaving.text, '')
    assert.equal(agent.session.state.active, true)
    assert.deepEqual(h.projection.definition.wire.view(agent.session.state), { active: true, pending: true })
    assert.match(h.guard(agent, 'write'), /blocked/)
    agent.steer('still QA during current turn')
    assert.equal(agent.queue.at(-1).target, 'next-turn')

    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    assert.equal(agent.session.state.active, false)
    agent.session.append('turn/start', { turn: 3 })
    assert.equal(h.guard(agent, 'write'), undefined)
    assert.equal(h.prompt(agent), NORMAL_POLICY)
    agent.steer('after leaving')
    assert.equal(agent.queue.at(-1).target, 'next-step')
  })

  test(`[${version}] cancelling a pending change during the same turn keeps the committed mode`, async () => {
    const h = createHarness(version, 1)
    await apply(h.ctx, {})
    const agent = h.ctx.agentsList[0]
    agent.status = 'running'
    agent.session.append('turn/start', { turn: 1 })
    await h.command(agent, '')
    assert.equal(agent.session.state.wanted, true)
    const cancelled = await h.command(agent, 'off')
    assert.equal(cancelled.kind, 'success')
    assert.equal(cancelled.text, '')
    assert.equal(agent.session.state.active, false)
    assert.equal(agent.session.state.wanted, null)
    assert.deepEqual(h.projection.definition.wire.view(agent.session.state), { active: false, pending: false })
    assert.equal(h.guard(agent, 'write'), undefined)
    agent.steer('cancelled')
    assert.equal(agent.queue.at(-1).target, 'next-step')
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    agent.session.append('turn/start', { turn: 2 })
    assert.equal(agent.session.state.active, false)
    assert.equal(h.guard(agent, 'write'), undefined)
  })

  test(`[${version}] invalid command input returns an error and never changes the mode`, async () => {
    const h = createHarness(version, 1)
    await apply(h.ctx, {})
    const agent = h.ctx.agentsList[0]
    const result = await h.command(agent, 'hello')
    assert.equal(result.kind, 'error')
    assert.match(result.text, /Usage/)
    assert.equal(agent.session.state.active, false)
    assert.equal(agent.session.state.wanted, null)
    assert.equal(agent.session.state.running, null)
    assert.equal(h.guard(agent, 'write'), undefined)
  })
}

test('configuration override changes policy and allow/deny behavior', async () => {
  const h = createHarness('modern', 1)
  await apply(h.ctx, {
    section: 'CUSTOM READ-ONLY POLICY',
    allowTools: ['mcp__db__run_readonly_query'],
    denyTools: ['read', 'web_fetch'],
  })
  const agent = h.ctx.agentsList[0]
  await h.command(agent, '')
  assert.equal(h.prompt(agent), 'CUSTOM READ-ONLY POLICY')
  assert.equal(h.guard(agent, 'mcp__db__run_readonly_query'), undefined)
  assert.equal(typeof h.guard(agent, 'read'), 'string')
  assert.equal(typeof h.guard(agent, 'web_fetch'), 'string')
  assert.equal(h.guard(agent, 'glob'), undefined)
})

test('agents created later are guarded, and cleanup restores original methods', async () => {
  const h = createHarness('modern', 0)
  await apply(h.ctx, {})
  const agent = h.createAgent('late-agent')
  await h.command(agent, '')
  assert.equal(typeof h.guard(agent, 'write'), 'string')
  agent.queue.length = 0
  agent.steer('late')
  assert.equal(agent.queue.at(-1).target, 'next-turn')
  assert.equal(Object.hasOwn(agent, 'send'), true)
  assert.equal(Object.hasOwn(agent, 'steer'), true)

  await h.dispose()
  assert.equal(Object.hasOwn(agent, 'send'), false)
  assert.equal(Object.hasOwn(agent, 'steer'), false)
  assert.equal(h.guards.length, 0)
  assert.equal(h.commands.size, 0)
  assert.equal(h.listeners.get('agent/created')?.size ?? 0, 0)
  // The underlying FakeAgent methods are restored.
  agent.queue.length = 0
  agent.steer('after unload')
  assert.equal(agent.queue.at(-1).target, 'next-step')
  assert.equal(h.ctx.section, undefined)
})

test('patchSteering is safe across repeated installation and only restores its own patch', () => {
  const session = { state: { active: true } }
  const agent = new FakeAgent(session)
  const restoreFirst = patchSteering(agent, s => s.state.active)
  const restoreSecond = patchSteering(agent, s => s.state.active)
  // The first restore is now stale and must not remove the second patch.
  restoreFirst()
  agent.steer('second patch active')
  assert.equal(agent.queue.at(-1).target, 'next-turn')
  session.state.active = false
  agent.steer('off')
  assert.equal(agent.queue.at(-1).target, 'next-step')
  restoreSecond()
  assert.equal(Object.hasOwn(agent, 'send'), false)
  assert.equal(Object.hasOwn(agent, 'steer'), false)
  session.state.active = true
  agent.steer('unpatched')
  assert.equal(agent.queue.at(-1).target, 'next-step')
})

test('plugin never appends custom session event types', async () => {
  const h = createHarness('modern', 1)
  await apply(h.ctx, {})
  const agent = h.ctx.agentsList[0]
  await h.command(agent, '')
  agent.session.append('turn/start', { turn: 1 })
  await h.command(agent, 'off')
  agent.steer('queued')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  agent.session.append('turn/start', { turn: 2 })
  const types = new Set(agent.session.events.map(event => event.type))
  assert.deepEqual([...types].sort(), ['command/done', 'command/run', 'turn/end', 'turn/start'])
})

test('unwrappable agents are reported without breaking activation or other agents', async () => {
  const h = createHarness('modern', 1)
  const sealed = { id: 'sealed', session: { state: { active: false } }, queue: [] }
  sealed.steer = function steer() {}
  sealed.followup = function followup() {}
  sealed.send = function send() {}
  Object.preventExtensions(sealed)
  h.ctx.agentsList.unshift(sealed)
  await apply(h.ctx, {})
  assert.equal(h.warnings.length, 1)
  assert.match(h.warnings[0], /could not guard steering/)
  assert.equal(h.commands.has(COMMAND_NAME), true)
  const normal = h.ctx.agentsList[1]
  await h.command(normal, '')
  normal.queue.length = 0
  normal.steer('still works')
  assert.equal(normal.queue.at(-1).target, 'next-turn')
})
