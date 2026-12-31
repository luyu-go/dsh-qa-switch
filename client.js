window.__ModuleLoader__.load({
  id: '@local/dsh-qa-switch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'qa-switch'
    const PROJECTION_KEY = 'qa-switch'

    const zh = {
      'chip.label': '问答模式',
      'chip.on.title': '问答模式已开启：仅允许只读与联网查询，更改类工具已禁用；插话会转为下一轮排队。点击请求退出。',
      'chip.on.aria': '退出问答模式（运行中则下一轮生效）',
      'chip.off.title': '进入问答模式：仅允许只读与联网查询，禁用更改类工具。运行中点击则下一轮生效。',
      'chip.off.aria': '进入问答模式',
      'chip.pendingOn.title': '问答模式将在下一轮开启；本轮保持原模式，插话不受影响。点击可取消。',
      'chip.pendingOn.aria': '取消下一轮开启问答模式',
      'chip.pendingOff.title': '问答模式将在下一轮关闭；本轮仍保持只读并禁用插话。点击可取消。',
      'chip.pendingOff.aria': '取消下一轮关闭问答模式',
      'chip.failed': '切换失败',
      'chip.failed.detail': '切换问答模式失败',
      'chip.unknownCommand': '当前 DSH 版本未识别 /ask 命令',
    }

    const en = {
      'chip.label': 'Q&A Mode',
      'chip.on.title': 'Q&A mode is on: read-only and network queries only, changing tools are disabled, and interjections are queued for the next turn. Click to request exit.',
      'chip.on.aria': 'Leave Q&A mode (applies next turn if a turn is running)',
      'chip.off.title': 'Enter Q&A mode: read-only and network queries only, changing tools disabled. If a turn is running, click applies at the next turn.',
      'chip.off.aria': 'Enter Q&A mode',
      'chip.pendingOn.title': 'Q&A will turn on at the next turn; this turn keeps its current mode and interjections still work. Click to cancel.',
      'chip.pendingOn.aria': 'Cancel entering Q&A mode next turn',
      'chip.pendingOff.title': 'Q&A will turn off at the next turn; this turn stays read-only and interjections stay disabled. Click to cancel.',
      'chip.pendingOff.aria': 'Cancel leaving Q&A mode next turn',
      'chip.failed': 'Failed',
      'chip.failed.detail': 'Could not switch Q&A mode',
      'chip.unknownCommand': 'The /ask command was not recognized by this DSH version',
    }

    // DeepSeek C-end style rounded pill toggle (like 深度思考 / 智能搜索):
    //  - off:   light translucent capsule with a translucent hairline border
    //  - on:    translucent blue fill + translucent blue border + blue text
    //  - hover: the tint and border deepen slightly, staying translucent.
    // All colors derive from DSH theme tokens via color-mix, so both light
    // and dark themes keep the same translucent blue behaviour.
    const BRAND = 'var(--dsw-alias-brand-primary, #2563eb)'
    const LABEL = 'var(--dsw-alias-label-primary, #1f2328)'
    const BLUE = '#2563eb'
    const mix = (color, percent) => `color-mix(in srgb, ${color} ${percent}%, transparent)`
    const styles = {
      wrap: { display: 'inline-flex', alignItems: 'center', minWidth: 0 },
      chip: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        height: 28, padding: '0 12px', marginLeft: 2,
        borderRadius: 999, border: `1px solid ${mix(LABEL, 16)}`,
        background: mix(LABEL, 4),
        color: 'var(--dsw-alias-label-secondary, #5b6472)',
        font: 'inherit', fontSize: 13, fontWeight: 500, lineHeight: '18px',
        whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none',
        WebkitAppearance: 'none', appearance: 'none', boxSizing: 'border-box',
        transition: 'background-color .14s ease, border-color .14s ease, color .14s ease',
      },
      hoverOff: {
        background: mix(LABEL, 7),
        borderColor: mix(LABEL, 26),
        color: 'var(--dsw-alias-label-primary, #1f2328)',
      },
      busy: { opacity: 0.5, cursor: 'default' },
      active: {
        color: BLUE,
        background: 'rgba(59, 130, 246, 0.16)',
        borderColor: 'rgba(59, 130, 246, 0.48)',
      },
      activeHover: {
        color: BLUE,
        background: 'rgba(59, 130, 246, 0.24)',
        borderColor: 'rgba(59, 130, 246, 0.65)',
      },
      pending: {
        color: BLUE,
        background: 'rgba(59, 130, 246, 0.10)',
        borderColor: 'rgba(59, 130, 246, 0.48)',
        borderStyle: 'dashed',
      },
      pendingHover: {
        color: BLUE,
        background: 'rgba(59, 130, 246, 0.18)',
        borderColor: 'rgba(59, 130, 246, 0.65)',
      },
      failed: {
        color: 'var(--dsw-alias-state-error-primary, #d14343)',
        borderColor: mix('var(--dsw-alias-state-error-primary, #d14343)', 48),
      },
      label: { display: 'inline-block' },
      error: {
        color: 'var(--dsw-alias-state-error-primary, #d14343)',
        fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap', marginLeft: 6,
      },
    }

    /**
     * Pure-text composer pill. Everything comes through slot props: `t` from
     * the slot's `locale: NS` declaration, `useProjection` from session
     * standard props, and `toggleQaMode` from the registration's `inject`.
     */
    function QaSwitchChip(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const useProjection = props.useProjection
      const toggleQaMode = props.toggleQaMode
      const projection = typeof useProjection === 'function' ? useProjection(PROJECTION_KEY) : undefined
      const active = Boolean(projection && projection.active === true)
      const pending = Boolean(projection && projection.pending === true)

      const [busy, setBusy] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const [hover, setHover] = React.useState(false)
      const alive = React.useRef(true)

      React.useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      // While pending, a click cancels by requesting the committed active value.
      const targetOn = pending ? active : !active
      const unavailable = typeof toggleQaMode !== 'function'
      const locked = busy || unavailable

      const onClick = () => {
        if (locked) return
        setBusy(true)
        setFailure(null)
        Promise.resolve()
          .then(() => toggleQaMode(targetOn))
          .then((message) => {
            if (!alive.current) return
            setBusy(false)
            setFailure(message === null || message === undefined ? null : String(message))
          }, (error) => {
            if (!alive.current) return
            setBusy(false)
            setFailure(error instanceof Error ? error.message : String(error))
          })
      }

      const dataState = pending ? 'pending' : active ? 'active' : 'off'
      const title = pending
        ? (active ? t('chip.pendingOff.title') : t('chip.pendingOn.title'))
        : active ? t('chip.on.title') : t('chip.off.title')
      const ariaLabel = pending
        ? (active ? t('chip.pendingOff.aria') : t('chip.pendingOn.aria'))
        : active ? t('chip.on.aria') : t('chip.off.aria')
      let stateStyle = null
      if (pending) {
        stateStyle = hover && !locked ? styles.pendingHover : styles.pending
      } else if (active) {
        stateStyle = hover && !locked ? styles.activeHover : styles.active
      } else if (hover && !locked) {
        stateStyle = styles.hoverOff
      }

      return h(React.Fragment, null,
        h('span', { style: styles.wrap },
          h('button', {
            type: 'button',
            className: 'dsh-qa-switch-chip',
            'data-state': dataState,
            'data-failed': failure !== null ? 'true' : 'false',
            'data-busy': busy ? 'true' : 'false',
            'aria-pressed': active,
            'aria-label': ariaLabel,
            'aria-busy': busy ? 'true' : undefined,
            title,
            disabled: locked,
            onClick,
            onMouseEnter: () => setHover(true),
            onMouseLeave: () => setHover(false),
            style: Object.assign({},
              styles.chip,
              stateStyle,
              locked ? styles.busy : null,
              failure !== null ? styles.failed : null),
          },
            h('span', { className: 'dsh-qa-switch-label', style: styles.label }, t('chip.label')),
          ),
          failure !== null
            ? h('span', {
                className: 'dsh-qa-switch-error',
                role: 'status',
                'aria-live': 'polite',
                'aria-label': failure,
                title: failure,
                style: styles.error,
              }, t('chip.failed'))
            : null,
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote:commands'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'qa-switch: dictionaries')

        // The view override above makes this plugin's command rows empty, but
        // the chat flow still wraps each node in a flow item; empty items keep
        // accumulating vertical gap and make the conversation taller on every
        // toggle. Collapse those empty command rows completely from layout.
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-qa-switch-style', '')
          style.textContent = [
            '[data-chat-flow-kind="command"]:has(.dsh-qa-switch-empty){display:none !important}',
            '[data-chat-flow-kind="command"]:has(> div:empty){display:none !important}',
          ].join('\n')
          document.head.appendChild(style)
          return () => {
            if (style.parentNode) style.parentNode.removeChild(style)
          }
        }, 'qa-switch: collapse empty command rows')

        // Hide this plugin's own command life-cycle rows (`ask ·`) in the
        // conversation view. The pill is the only visible feedback; the log
        // events remain intact for projection and session persistence.
        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'ask',
          locale: NS,
        }, () => h('div', { className: 'dsh-qa-switch-empty', hidden: true })))

        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: '@local/dsh-qa-switch',
          order: 20,
          locale: NS,
          inject: sessionId => ({
            toggleQaMode: async (on) => {
              const line = on ? '/ask' : '/ask off'
              try {
                if (typeof ctx.remote?.commands?.execute !== 'function') {
                  return zh['chip.unknownCommand']
                }
                const result = await ctx.remote.commands.execute(sessionId, line, [])
                if (result === null || typeof result !== 'object' || result.ok !== true) {
                  const error = result?.error
                  return error
                    ? [error.message ?? String(error), error.code ? `(${error.code})` : ''].filter(Boolean).join(' ')
                    : zh['chip.failed.detail']
                }
                const payload = result.value
                if (payload === undefined || payload === null) return zh['chip.unknownCommand']
                const outcome = payload.result ?? payload
                if (outcome && outcome.kind === 'error') return String(outcome.text ?? zh['chip.failed.detail'])
                return null
              } catch (error) {
                return error instanceof Error ? error.message : String(error)
              }
            },
          }),
        }, QaSwitchChip))
      },
    }
  },
})
