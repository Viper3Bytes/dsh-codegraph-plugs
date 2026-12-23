/**
 * Browser half of dsh-plugin-codegraph-index.
 *
 * The Host's `codegraphStatus` session projection records whether the latest
 * rendered prompt carried the CodeGraph policy. The Host also exposes an
 * authenticated live-status route that reads the current MCP registry, this
 * agent's scope, the last request header, and the working directory. This
 * module combines both for the pill below the composer; it never reads the
 * file system or the MCP tool registry from the browser.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-codegraph-index',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const NS = 'codegraph'
    const STATUS_PROJECTION = 'codegraphStatus'
    const LIVE_STATUS_PATH = '/api/codegraph.status'
    const LIVE_STATUS_REFRESH_MS = 5000

    const LIVE_MCP_STATES = new Set(['active', 'registered', 'inactive', 'unknown'])
    const POLICY_MCP_STATES = new Set(['active', 'inactive', 'unknown'])

    const en = {
      'status.mcp.active': 'CodeGraph MCP active',
      'status.mcp.registered': 'CodeGraph MCP registered',
      'status.mcp.inactive': 'CodeGraph MCP inactive',
      'status.mcp.unknown': 'CodeGraph MCP unknown',
      'status.decision.willCall': 'will call',
      'status.decision.wontCall': "won't call",
      'status.decision.mayCall': 'may call',
      'status.decision.policyNotApplied': 'policy not applied',
      'status.decision.promptNotChecked': 'prompt not checked',
      'status.decision.stale': 'prompt needs refresh',
      'status.checking': 'Checking CodeGraph MCP…',
      'tooltip.checking': 'Asking the Host for the current CodeGraph MCP and index status.',
      'tooltip.mcp.active': 'The Host sees {tools} CodeGraph MCP tool(s) visible to this agent.',
      'tooltip.mcp.registered': 'The Host sees {registeredTools} registered CodeGraph MCP tool(s), but they are not visible to this agent; a mode may page or restrict them.',
      'tooltip.mcp.inactive': 'No CodeGraph MCP tools are registered in the Host tool registry.',
      'tooltip.mcp.unknown': 'The Host could not read the CodeGraph MCP tool registry.',
      'tooltip.live.noAgent': 'No live agent is attached to this session, so agent-scoped tool visibility is unavailable.',
      'tooltip.live.unavailable': 'Live Host status is unavailable; this reflects the last rendered prompt.',
      'tooltip.index.indexed': 'A CodeGraph index covers this workspace.',
      'tooltip.index.unindexed': 'No CodeGraph index covers this workspace.',
      'tooltip.wire.present': "The last request's wire tool list includes CodeGraph MCP tools.",
      'tooltip.wire.absent': "The last request's wire tool list does not include CodeGraph MCP tools; under PTC the wire may carry only run_code while the SDK still exposes them.",
      'tooltip.policy.applied.activeIndexed': 'The latest rendered prompt includes the CodeGraph policy and steers the model to call CodeGraph first; this is an instruction, not a guarantee.',
      'tooltip.policy.applied.activeUnindexed': 'The latest rendered prompt includes the CodeGraph policy and tells the model not to call CodeGraph because this workspace is not indexed.',
      'tooltip.policy.applied.inactive': 'The latest rendered prompt includes the CodeGraph policy and tells the model that CodeGraph is not active for this agent.',
      'tooltip.policy.applied.unknown': 'The latest rendered prompt includes the CodeGraph policy with the legacy fallback because tool visibility could not be read.',
      'tooltip.policy.omitted': 'The latest rendered prompt does not include the CodeGraph policy; this mode filters it, so the model is not guided to use CodeGraph.',
      'tooltip.policy.unchecked': 'No rendered system prompt has been checked yet.',
      'tooltip.policy.stale': "The latest prompt's CodeGraph policy was computed before the current MCP or index state changed; the next prompt will refresh it.",
    }

    const zh = {
      'status.mcp.active': 'CodeGraph MCP 已激活',
      'status.mcp.registered': 'CodeGraph MCP 已注册',
      'status.mcp.inactive': 'CodeGraph MCP 未激活',
      'status.mcp.unknown': 'CodeGraph MCP 状态未知',
      'status.decision.willCall': '会调用',
      'status.decision.wontCall': '不调用',
      'status.decision.mayCall': '可能会调用',
      'status.decision.policyNotApplied': '策略未生效',
      'status.decision.promptNotChecked': '提示词未检测',
      'status.decision.stale': '策略待刷新',
      'status.checking': '正在检测 CodeGraph MCP…',
      'tooltip.checking': '正在向 Host 获取当前的 CodeGraph MCP 与索引状态。',
      'tooltip.mcp.active': 'Host 读取到 {tools} 个对当前 agent 可见的 CodeGraph MCP 工具。',
      'tooltip.mcp.registered': 'Host 读取到 {registeredTools} 个已注册的 CodeGraph MCP 工具，但当前 agent 不可见（当前模式可能将其分页或限制）。',
      'tooltip.mcp.inactive': 'Host 工具注册表中没有 CodeGraph MCP 工具。',
      'tooltip.mcp.unknown': 'Host 无法读取 CodeGraph MCP 工具注册表。',
      'tooltip.live.noAgent': '当前会话没有存活的 agent，因此无法确定 agent 作用域内的工具可见性。',
      'tooltip.live.unavailable': '实时 Host 状态不可用；以下内容来自最近一次渲染的提示词。',
      'tooltip.index.indexed': '当前工作区有 CodeGraph 索引。',
      'tooltip.index.unindexed': '当前工作区没有 CodeGraph 索引。',
      'tooltip.wire.present': '最近一次请求的工具列表包含 CodeGraph MCP 工具。',
      'tooltip.wire.absent': '最近一次请求的工具列表不包含 CodeGraph MCP 工具；在 PTC 模式下线缆可能只包含 run_code，而 SDK 仍可访问这些工具。',
      'tooltip.policy.applied.activeIndexed': '最近一次渲染的系统提示词包含 CodeGraph 策略，会引导模型优先调用 CodeGraph；这是策略指令，不是行为保证。',
      'tooltip.policy.applied.activeUnindexed': '最近一次渲染的系统提示词包含 CodeGraph 策略，并因当前工作区没有索引而告知模型不要调用 CodeGraph。',
      'tooltip.policy.applied.inactive': '最近一次渲染的系统提示词包含 CodeGraph 策略，并告知模型当前 agent 下 CodeGraph 未激活。',
      'tooltip.policy.applied.unknown': '最近一次渲染的系统提示词包含 CodeGraph 策略，但因无法读取工具可见性而保留旧兜底提示。',
      'tooltip.policy.omitted': '最近一次渲染的系统提示词不包含 CodeGraph 策略；当前模式把它过滤掉了，因此模型不会收到使用 CodeGraph 的引导。',
      'tooltip.policy.unchecked': '尚未检查到已渲染的系统提示词。',
      'tooltip.policy.stale': '最近一次提示词中的 CodeGraph 策略是在当前 MCP 或索引状态变化前计算的；下一次提示词会刷新它。',
    }

    const tone = {
      success: 'var(--dsw-alias-state-success-primary)',
      business: 'var(--dsw-alias-state-business-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      neutral: 'var(--dsw-alias-label-quaternary)',
    }

    function policyDetails(policy) {
      const checked = policy?.checked === true
      const detected = checked && policy?.detected === true
      return {
        checked,
        state: checked ? (detected ? 'applied' : 'omitted') : 'unchecked',
        mcp: POLICY_MCP_STATES.has(policy?.mcp) ? policy.mcp : 'unknown',
        indexed: policy?.indexed === true,
        tools: Number.isSafeInteger(policy?.tools) && policy.tools >= 0 ? policy.tools : 0,
        willCall: policy?.willCall === true,
      }
    }

    function liveDetails(live) {
      if (!live || typeof live !== 'object') return null
      const mcp = live.mcp
      if (!mcp || typeof mcp !== 'object') return null
      return {
        agent: live.agent !== false,
        state: LIVE_MCP_STATES.has(mcp.state) ? mcp.state : 'unknown',
        tools: Number.isSafeInteger(mcp.tools) && mcp.tools >= 0 ? mcp.tools : 0,
        registeredTools: Number.isSafeInteger(mcp.registeredTools) && mcp.registeredTools >= 0 ? mcp.registeredTools : 0,
        wire: typeof mcp.wire === 'boolean' ? mcp.wire : null,
        indexed: typeof live.indexed === 'boolean' ? live.indexed : null,
      }
    }

    function mcpTooltip(live, t) {
      if (live.state === 'active') return t('tooltip.mcp.active', { tools: live.tools })
      if (live.state === 'registered') return t('tooltip.mcp.registered', { registeredTools: live.registeredTools })
      if (live.state === 'inactive') return t('tooltip.mcp.inactive')
      return t('tooltip.mcp.unknown')
    }

    function policyTooltip(policy, decision, t) {
      if (policy.state === 'unchecked') return t('tooltip.policy.unchecked')
      if (policy.state === 'omitted') return t('tooltip.policy.omitted')
      if (decision === 'stale') return ''
      if (policy.mcp === 'unknown') return t('tooltip.policy.applied.unknown')
      if (policy.mcp === 'inactive') return t('tooltip.policy.applied.inactive')
      return t(policy.indexed ? 'tooltip.policy.applied.activeIndexed' : 'tooltip.policy.applied.activeUnindexed')
    }

    function toneFor(base, decision, policyState) {
      if (decision === 'willCall') return tone.success
      if (decision === 'mayCall' || decision === 'stale') return tone.warn
      if (policyState === 'omitted' || policyState === 'unchecked') return tone.warn
      if (base === 'unknown') return tone.warn
      if (base === 'active' || base === 'registered') return tone.business
      return tone.idle
    }

    /**
     * Combine the live Host status with the latest prompt's policy evidence.
     * The live status is primary whenever it exists; a mode that filtered the
     * policy shows "policy not applied" instead of borrowing "not checked".
     */
    function statusView({ live, policy, checking = false, t }) {
      if (!live && checking) {
        return {
          key: 'checking',
          label: t('status.checking'),
          tooltip: t('tooltip.checking'),
          dot: tone.neutral,
        }
      }

      const policyInfo = policyDetails(policy)
      const liveInfo = liveDetails(live)
      let decision
      if (policyInfo.state === 'unchecked') {
        decision = 'promptNotChecked'
      } else if (policyInfo.state === 'omitted') {
        decision = 'policyNotApplied'
      } else if (liveInfo) {
        const livePolicyState = liveInfo.state === 'registered' ? 'inactive' : liveInfo.state
        const indexChanged = liveInfo.indexed !== null && liveInfo.indexed !== policyInfo.indexed
        // Only the indexed-active policy branch prints a visible tool count.
        const toolsChanged = policyInfo.indexed
          && policyInfo.mcp === 'active'
          && liveInfo.tools !== null
          && liveInfo.tools !== policyInfo.tools
        if (livePolicyState !== policyInfo.mcp || indexChanged || toolsChanged) {
          decision = 'stale'
        } else {
          decision = policyInfo.mcp === 'unknown'
            ? (policyInfo.willCall ? 'mayCall' : 'wontCall')
            : (policyInfo.willCall ? 'willCall' : 'wontCall')
        }
      } else {
        decision = policyInfo.mcp === 'unknown'
          ? (policyInfo.willCall ? 'mayCall' : 'wontCall')
          : (policyInfo.willCall ? 'willCall' : 'wontCall')
      }

      const base = liveInfo
        ? liveInfo.state
        : policyInfo.state === 'applied'
          ? policyInfo.mcp
          : 'unknown'
      const label = `${t(`status.mcp.${base}`)} · ${t(`status.decision.${decision}`)}`
      const tooltip = []
      if (liveInfo) {
        tooltip.push(mcpTooltip(liveInfo, t))
        if (liveInfo.indexed !== null) {
          tooltip.push(t(liveInfo.indexed ? 'tooltip.index.indexed' : 'tooltip.index.unindexed'))
        }
        if (liveInfo.wire !== null) {
          tooltip.push(t(liveInfo.wire ? 'tooltip.wire.present' : 'tooltip.wire.absent'))
        }
        if (!liveInfo.agent) tooltip.push(t('tooltip.live.noAgent'))
      } else {
        tooltip.push(t('tooltip.live.unavailable'))
        if (policyInfo.checked) {
          tooltip.push(t(policyInfo.indexed ? 'tooltip.index.indexed' : 'tooltip.index.unindexed'))
        }
      }
      const policyText = policyTooltip(policyInfo, decision, t)
      if (policyText) tooltip.push(policyText)
      if (decision === 'stale') tooltip.push(t('tooltip.policy.stale'))

      return {
        key: `${base}.${decision}`,
        label,
        tooltip: tooltip.join(' '),
        dot: toneFor(base, decision, policyInfo.state),
      }
    }

    function CodeGraphStatusPill({ sessionId, useProjection, t }) {
      const policy = useProjection(STATUS_PROJECTION)
      const [snapshot, setSnapshot] = useState(null)

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        const controller = new AbortController()
        let active = true
        let timer
        const load = () => {
          fetch(`${LIVE_STATUS_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
            signal: controller.signal,
            cache: 'no-store',
            headers: { accept: 'application/json' },
          })
            .then((response) => {
              if (!response.ok) throw new Error(`CodeGraph status ${response.status}`)
              return response.json()
            })
            .then((data) => {
              if (!active) return
              setSnapshot({ sessionId, data, failed: false })
            })
            .catch((error) => {
              if (!active || error?.name === 'AbortError') return
              setSnapshot((previous) => previous?.sessionId === sessionId
                ? { ...previous, failed: true }
                : { sessionId, data: null, failed: true })
            })
            .finally(() => {
              if (active) timer = setTimeout(load, LIVE_STATUS_REFRESH_MS)
            })
        }
        load()
        return () => {
          active = false
          controller.abort()
          clearTimeout(timer)
        }
      }, [sessionId, policy?.checked, policy?.detected])

      const current = snapshot?.sessionId === sessionId ? snapshot : null
      const live = current?.data ?? null
      const checking = typeof sessionId === 'string'
        && sessionId.length > 0
        && live === null
        && current?.failed !== true
      const view = statusView({ live, policy, checking, t })
      return h(
        'span',
        {
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': true,
          title: view.tooltip,
          'aria-label': view.tooltip,
          'data-codegraph-status': view.key,
          style: {
            boxSizing: 'border-box',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
            maxWidth: '100%',
            padding: '1px 8px',
            borderRadius: 'var(--dsw-radius-sm)',
            color: 'var(--dsw-alias-label-tertiary)',
            fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
            lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
            whiteSpace: 'nowrap',
          },
        },
        h('span', {
          key: 'dot',
          'aria-hidden': true,
          style: {
            display: 'inline-block',
            flex: '0 0 6px',
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: view.dot,
          },
        }),
        h('span', {
          key: 'label',
          style: {
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          },
        }, view.label),
      )
    }

    CodeGraphStatusPill.statusView = statusView

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'codegraph: locale')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'codegraph-mcp-status',
          order: 2,
          locale: NS,
        }, CodeGraphStatusPill))
      },
    }
  },
})
