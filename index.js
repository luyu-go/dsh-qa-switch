/**
 * Q&A switch for DeepSeek Harness.
 *
 * The mode is derived entirely from existing session events:
 *   command/run + command/done  -> a confirmed or optimistic /ask request
 *   turn/start + turn/end       -> the turn boundary at which a request applies
 *
 * A request made between turns takes effect immediately. A request made while
 * a turn is open becomes pending and is applied by the pure projection on the
 * next turn/start. The tool guard and steering adapter both read the committed
 * `active` flag, so the in-flight turn keeps its original tool policy and
 * interjection behavior throughout.
 *
 * Active steering calls (the official interjection path and "steer queued"
 * action) are redirected to the agent's normal next-turn follow-up queue.
 * Nothing is written as a custom session event type, so resume and fork stay
 * readable by every DSH version in the supported range.
 */

import { z as zod } from 'zod'

export const inject = ['tools', 'systemPrompt', 'sessionProjections', 'agents']

export const COMMAND_NAME = 'ask'
export const PROJECTION_KEY = 'qa-switch'
export const SECTION_NAME = 'qa-switch:policy'

/** Internal marker used to make patching an Agent safe across plugin reloads. */
const PATCH_SYMBOL = Symbol.for('dsh-qa-switch.steering.v1')

/**
 * Plugin configuration. Every field is optional so an empty row config works.
 */
export const Config = zod.object({
  /** Replaces the built-in bilingual Q&A guidance rendered while active. */
  section: zod.string().min(1).optional(),
  /** Extra read-only tool names to allow (for example a trusted MCP lookup). */
  allowTools: zod.array(zod.string().min(1)).optional(),
  /** Tool names to deny in addition to the built-in read-only classifier. */
  denyTools: zod.array(zod.string().min(1)).optional(),
}).strict()

export const DEFAULT_POLICY = `【问答模式已开启】本回合只能读取文件和联网查询，禁止修改任何内容。即使工具列表仍显示 pwsh、apply_patch、edit、write、委派等工具，也绝对不要调用、尝试或测试它们；调用会在执行前被拦截。插话会排队到下一轮。回答需引用实际读到的路径/行号或 URL；如需修改，说明改什么并让用户先退出问答模式。`

export const NORMAL_POLICY = `【问答模式已关闭】本回合已恢复正常模式：所有工具均可用，可正常修改文件、执行命令、委派任务和插话。之前轮次的只读限制已失效，不要再以“当前是问答模式”为由拒绝修改或执行操作。`

export const SHORT_ON_POLICY = '【问答模式已开启】'
export const SHORT_OFF_POLICY = '【问答模式已关闭】'

/**
 * Check whether the full on/off notices are still visible in the current
 * (post-compaction) conversation. Compaction may delete earlier runtime-context
 * snapshots; in that case the full notice must be sent again in this round.
 */
export function noticeHistory(session) {
  const result = { fullOn: false, fullOff: false }
  try {
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    let surface = null
    try {
      const nodes = session?.surface?.nodes
      if (nodes && typeof nodes[Symbol.iterator] === 'function') surface = new Set(nodes)
    } catch {}
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      // Without a surface view, fall back to treating compaction as a cut-off.
      if (surface === null && typeof event?.type === 'string' && (event.type.startsWith('compaction/') || event.type === 'compaction/summary')) break
      // A retained runtime-context or system message that was replaced by
      // compaction is no longer visible to the model.
      if (surface !== null && typeof event?.seq === 'number' && !surface.has(event.seq)) continue
      const message = event?.data?.message
      const source = message?.source
      const isSystemPrompt = event?.type === 'system/message'
      const isRuntimeContext = event?.type === 'user/message' && source?.kind === 'runtime-context'
      if (!isSystemPrompt && !isRuntimeContext) continue
      const sections = source?.sections
      if (!Array.isArray(sections) || !sections.some(section => section?.name === SECTION_NAME)) continue
      const text = (message.content || []).map(block => block?.text || '').join('\n')
      if (text.includes('禁止修改任何内容')) result.fullOn = true
      if (text.includes('所有工具均可用')) result.fullOff = true
      if (result.fullOn && result.fullOff) break
    }
  } catch {}
  return result
}

/**
 * Tools that are unambiguously read-only even though their names do not start
 * with a read verb handled by the classifier below.
 */
export const BUILTIN_READ_ONLY_TOOLS = Object.freeze([
  'read',
  'web_search',
  'web_fetch',
  'lsp',
  'skill',
  'glob',
  'grep',
  'ask_user_question',
  'tool_catalog',
  'cordis_inspect',
  'load_workspace_dependencies',
  'timeline_read',
  'timeline_pull',
  'job_output',
  'job_list',
  'schedule_list',
  'schedule_view',
  'archive_list',
  'archive_history',
  'github_status',
  'github_read',
  'github_diff',
  'github_search',
  'github_accel_resolve',
  'github_accel_probe',
  'github_accel_read',
  'list_mcp_resources',
  'read_mcp_resource',
  'mcp_list_resources',
  'mcp_read_resource',
])

const BUILTIN_READ_ONLY = new Set(BUILTIN_READ_ONLY_TOOLS)

/** Verbs that identify read-only/query operations by name. */
const READ_ONLY_VERB = /^(?:read|list|get|show|describe|inspect|search|query|find|glob|grep|recall|fetch|view|lookup|stat|wait|count|check)(?:[_-]|$)/i

/**
 * A read-looking name that also contains a mutation word (for example
 * `get_or_create`) is treated as mutating. Explicit configuration can still
 * allow it.
 */
const MUTATING_TOKEN = /(?:^|[_-])(?:write|edit|delete|remove|create|update|set|put|post|patch|move|copy|rename|run|exec|execute|shell|terminal|kill|stop|cancel|restart|reset|install|uninstall|add|insert|append|replace|save|commit|push|merge|close|reopen|pin|unpin|archive|unarchive|restore|fork|clone|download|upload|send|reply|invite|dispatch|enable|disable|start|trigger|build|apply|submit|approve|reject|grant|revoke|import|export|extract|publish|deploy|assign|label|lock|unlock|transfer|link|bind|sync|clear|prune|compact|recalculate|convert|render|generate|steer|wake|spawn|mutate|modify|alter|change)(?:[_-]|$)/i

function asNameSet(value) {
  if (value instanceof Set) return value
  return new Set(Array.isArray(value) ? value : [])
}

/**
 * Decide whether a tool may run while Q&A mode is active.
 *
 * Default-deny: only known read/query tools and names whose final segment
 * starts with a read-only verb (and has no mutation token) pass. This keeps
 * new core read tools and MCP lookup tools working while making an unknown
 * mutating tool fail closed. `allowTools` is an explicit user override;
 * `denyTools` always wins over every allow rule.
 *
 * @param {string} name
 * @param {{ allowTools?: Iterable<string> | string[] | Set<string>, denyTools?: Iterable<string> | string[] | Set<string> }} [options]
 * @returns {boolean}
 */
export function isToolAllowed(name, options = {}) {
  if (typeof name !== 'string' || name.length === 0) return false
  const deny = asNameSet(options.denyTools)
  if (deny.has(name)) return false
  const allow = asNameSet(options.allowTools)
  if (allow.has(name)) return true
  if (BUILTIN_READ_ONLY.has(name)) return true

  const lower = name.toLowerCase()
  // MCP servers commonly namespace tools as `mcp__server__tool` or `server.tool`.
  const segments = lower.split(/__|[.:/]/).filter(Boolean)
  const leaf = segments.length > 0 ? segments[segments.length - 1] : lower
  if (MUTATING_TOKEN.test(leaf)) return false
  return READ_ONLY_VERB.test(leaf)
}

function isOff(args) {
  return String(args ?? '').trim().toLowerCase() === 'off'
}

/** Initial host state of the `qa-switch` session projection. */
export function initialQaState() {
  return {
    active: false,
    wanted: null,
    queuedTurn: null,
    openTurn: null,
    running: null,
  }
}

/**
 * Pure fold over existing session events. Returns the same state reference for
 * unrelated events, as required by the projection registry.
 *
 * @param {ReturnType<typeof initialQaState>} state
 * @param {{ type?: string, data?: any }} event
 */
export function foldQaState(state, event) {
  switch (event?.type) {
    case 'turn/start': {
      const turn = event.data?.turn
      if (typeof turn !== 'number') return state
      if (state.wanted === null) {
        if (state.openTurn === turn) return state
        return { ...state, openTurn: turn }
      }
      // A request confirmed during the previous open turn takes effect here,
      // before prompt assembly and before the first step's tool guard.
      return {
        ...state,
        active: state.wanted,
        wanted: null,
        queuedTurn: null,
        openTurn: turn,
      }
    }
    case 'turn/end': {
      if (state.openTurn === null) return state
      if (state.wanted !== null) {
        // The turn has finished, so the requested mode now governs the next
        // turn. It never affected any step of the turn that just ended.
        return {
          ...state,
          active: state.wanted,
          wanted: null,
          queuedTurn: null,
          openTurn: null,
        }
      }
      return { ...state, openTurn: null }
    }
    case 'command/run': {
      if (event.data?.name !== COMMAND_NAME) return state
      return {
        ...state,
        running: {
          commandId: event.data.commandId,
          wanted: !isOff(event.data.args),
          requestedTurn: state.openTurn,
        },
      }
    }
    case 'command/done': {
      const running = state.running
      if (running === null || event.data?.commandId !== running.commandId) return state
      if (event.data.kind !== 'success') return { ...state, running: null }

      // Idle requests, or a command that settled after its original turn
      // closed/changed, apply immediately. Requests settling inside the same
      // open turn wait for the next turn/start.
      const applyNow = state.openTurn === null
        || running.requestedTurn === null
        || running.requestedTurn !== state.openTurn
      if (applyNow) {
        return {
          ...state,
          active: running.wanted,
          wanted: null,
          queuedTurn: null,
          running: null,
        }
      }
      if (running.wanted === state.active) {
        // Redundant request or cancellation of an earlier pending request.
        return { ...state, wanted: null, queuedTurn: null, running: null }
      }
      return {
        ...state,
        wanted: running.wanted,
        queuedTurn: state.openTurn,
        running: null,
      }
    }
    default:
      return state
  }
}

const stateSchema = zod.object({
  active: zod.boolean(),
  wanted: zod.boolean().nullable(),
  queuedTurn: zod.number().int().nullable(),
  openTurn: zod.number().int().nullable(),
  running: zod.object({
    commandId: zod.string(),
    wanted: zod.boolean(),
    requestedTurn: zod.number().int().nullable(),
  }).strict().nullable(),
}).strict()

const viewSchema = zod.object({
  active: zod.boolean(),
  pending: zod.boolean(),
}).strict()

/**
 * Build the session projection definition. The view cache keeps the raw wire
 * reference stable for unchanged state, suppressing needless client updates.
 */
export function createQaProjection() {
  const views = new WeakMap()
  return {
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema,
    init: () => initialQaState(),
    apply: foldQaState,
    wire: {
      viewSchema,
      view: (state) => {
        let view = views.get(state)
        if (view === undefined) {
          const desired = state.running !== null ? state.running.wanted : state.wanted
          view = {
            active: state.active === true,
            pending: desired !== null && desired !== state.active,
          }
          views.set(state, view)
        }
        return view
      },
    },
  }
}

/**
 * Register the projection across both known registry APIs:
 *  - 0.2.0-rc.1: synchronous register -> disposer; registry.stateOf(session,key)
 *  - newer 0.2.x / 0.3.x / 0.4.x: awaited register -> handle.stateOf(session)
 */
async function registerQaProjection(ctx) {
  const registration = await ctx.sessionProjections.register(createQaProjection())
  if (registration !== null && typeof registration === 'object' && typeof registration.stateOf === 'function') {
    return { stateOf: session => registration.stateOf(session) }
  }
  if (typeof registration === 'function') {
    return { stateOf: session => ctx.sessionProjections.stateOf(session, PROJECTION_KEY) }
  }
  throw new TypeError('qa-switch: unsupported sessionProjections.register() result')
}

function denialText(name) {
  return `问答模式已开启：工具 "${name}" 可能修改数据或执行操作，已在运行前禁用。仅允许只读与联网查询；退出问答模式请点击“问答模式”按钮。\n`
    + `Q&A mode is on: "${name}" may change data or perform actions and was blocked before execution. Only read-only and network-query tools are allowed. Turn Q&A mode off with the Q&A Mode button.`
}

/**
 * Redirect steering to next-turn follow-up while a session's committed Q&A
 * state is active. Covers both direct `agent.steer()` and the official
 * "steer queued messages" action, which calls `agent.steer()` too.
 * Returns a restore function.
 */
export function patchSteering(agent, isActive) {
  if (agent === null || typeof agent !== 'object') return () => {}
  if (typeof agent.steer !== 'function' && typeof agent.send !== 'function') return () => {}

  const previous = agent[PATCH_SYMBOL]
  if (previous !== undefined && typeof previous.restore === 'function') previous.restore()

  const ownSend = Object.getOwnPropertyDescriptor(agent, 'send')
  const ownSteer = Object.getOwnPropertyDescriptor(agent, 'steer')
  const originalSend = agent.send
  const originalSteer = agent.steer
  const originalFollowup = agent.followup
  const activeFor = (receiver) => {
    try {
      return isActive(receiver?.session ?? agent.session) === true
    } catch {
      return false
    }
  }
  const property = value => ({ value, writable: true, configurable: true, enumerable: false })
  const token = { restore: null }

  const guardedSend = typeof originalSend === 'function'
    ? function guardedSend(message, target, wakeup) {
        // Only user-steering (wakeup=true to next-step) is redirected. Internal
        // context injections use wakeup=false and remain untouched.
        if (target === 'next-step' && wakeup === true && activeFor(this)) {
          return originalSend.call(this, message, 'next-turn', true)
        }
        return originalSend.call(this, message, target, wakeup)
      }
    : undefined
  const guardedSteer = typeof originalSteer === 'function'
    ? function guardedSteer(message) {
        if (activeFor(this)) {
          if (typeof originalFollowup === 'function') return originalFollowup.call(this, message)
          if (typeof originalSend === 'function') return originalSend.call(this, message, 'next-turn', true)
        }
        return originalSteer.call(this, message)
      }
    : undefined

  const restore = () => {
    if (agent[PATCH_SYMBOL] !== token) return
    if (ownedSend) {
      if (ownSend !== undefined) Object.defineProperty(agent, 'send', ownSend)
      else delete agent.send
    }
    if (ownedSteer) {
      if (ownSteer !== undefined) Object.defineProperty(agent, 'steer', ownSteer)
      else delete agent.steer
    }
    delete agent[PATCH_SYMBOL]
  }
  let ownedSend = false
  let ownedSteer = false
  try {
    if (guardedSend !== undefined) {
      Object.defineProperty(agent, 'send', property(guardedSend))
      ownedSend = true
    }
    if (guardedSteer !== undefined) {
      Object.defineProperty(agent, 'steer', property(guardedSteer))
      ownedSteer = true
    }
  } catch (error) {
    if (ownedSteer) {
      if (ownSteer !== undefined) Object.defineProperty(agent, 'steer', ownSteer)
      else delete agent.steer
    }
    if (ownedSend) {
      if (ownSend !== undefined) Object.defineProperty(agent, 'send', ownSend)
      else delete agent.send
    }
    throw error
  }
  token.restore = restore
  agent[PATCH_SYMBOL] = token
  return restore
}

// The button is the sole feedback surface for a successful toggle: the
// command must not print "Q&A mode on/off" notices into the conversation.
// The UI learns the new state from the qa-switch session projection.
function askOutcomeText() {
  return ''
}

/**
 * Mount the plugin.
 * @param {any} ctx Cordis context
 * @param {{ section?: string, allowTools?: string[], denyTools?: string[] }} [config]
 */
export async function apply(ctx, config = {}) {
  const options = config ?? {}
  const policy = options.section ?? DEFAULT_POLICY
  const toolOptions = {
    allowTools: options.allowTools ?? [],
    denyTools: options.denyTools ?? [],
  }

  const projection = await registerQaProjection(ctx)
  const readState = (session) => projection.stateOf(session)
  const isActive = (session) => {
    try {
      return session !== undefined && session !== null && readState(session).active === true
    } catch {
      return false
    }
  }

  // Soft guidance. Prefer dynamic runtime context (appended at the end of the
  // new turn's input) so the system prompt prefix and its KV cache stay stable.
  // Older DSH versions without systemPrompt.context fall back to a section.
  ctx.effect(() => {
    const definition = {
      name: SECTION_NAME,
      order: (typeof ctx.systemPrompt.getSectionOrder === 'function'
        ? ctx.systemPrompt.getSectionOrder('PLAN_POLICY')
        : 500) + 5,
      text: (context) => {
        const session = context?.agent?.session ?? context?.session
        const history = noticeHistory(session)
        if (isActive(session)) return history.fullOn ? SHORT_ON_POLICY : policy
        return history.fullOff ? SHORT_OFF_POLICY : NORMAL_POLICY
      },
    }
    return typeof ctx.systemPrompt.context === 'function'
      ? ctx.systemPrompt.context(definition)
      : ctx.systemPrompt.section(definition)
  }, 'qa-switch: policy context')

  // Hard guard. Evaluated before dispatch for every tool call. Unknown tools
  // fail closed in Q&A mode.
  ctx.effect(() => ctx.tools.guard((execution) => {
    const agent = execution?.agent
    if (agent === undefined || agent === null) return undefined
    if (!isActive(agent.session)) return undefined
    if (isToolAllowed(execution.name, toolOptions)) return undefined
    return denialText(execution.name)
  }), 'qa-switch: read-only tool guard')

  // Disable official mid-turn interjections in Q&A mode. They are preserved as
  // next-turn queued messages instead of being dropped. Existing live agents
  // are patched too so HMR/reload does not leave an unprotected window.
  ctx.effect(() => {
    const restores = new Map()
    const install = (agent) => {
      if (agent === null || typeof agent !== 'object' || restores.has(agent)) return
      try {
        const restore = patchSteering(agent, (session) => isActive(session))
        restores.set(agent, restore)
      } catch (error) {
        try {
          ctx.logger?.warn?.(`qa-switch: could not guard steering for agent ${String(agent.id ?? '')}: ${String(error)}`)
        } catch {}
      }
    }

    let existing = []
    try {
      if (typeof ctx.agents?.list === 'function') existing = ctx.agents.list()
    } catch {}
    for (const agent of existing) install(agent)

    const off = ctx.on('agent/created', ({ agent } = {}) => {
      install(agent)
    })
    return () => {
      if (typeof off === 'function') off()
      for (const restore of restores.values()) {
        try {
          restore()
        } catch {}
      }
      restores.clear()
    }
  }, 'qa-switch: queue interjections at turn boundary')

  // `/ask` enters/toggles on, `/ask off` leaves. The button calls this same
  // command. The handler stays read-only: it only consults the projection and
  // returns a human-readable outcome; the logged command events drive state.
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.commands.register({
      definitionId: 'dsh-qa-switch',
      name: COMMAND_NAME,
      description: '切换只读问答模式 / Toggle read-only Q&A mode',
      input: { hint: '[off]' },
      handler: ({ agent, rawInput }) => {
        const text = String(rawInput ?? '').trim()
        const lower = text.toLowerCase()
        if (text !== '' && lower !== 'off') {
          return {
            kind: 'error',
            text: '用法：/ask 或 /ask off。用法 / Usage: /ask or /ask off.',
          }
        }
        const target = lower !== 'off'
        let state
        try {
          state = readState(agent.session)
        } catch {
          return {
            kind: 'error',
            text: '无法读取问答模式状态 / Could not read Q&A mode state',
          }
        }
        // Silence on success: the composer pill changes colour from the
        // projection, and no notice is appended to the conversation.
        void state
        return { kind: 'success', text: askOutcomeText() }
      },
    })
  })
}
