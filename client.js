/**
 * Browser half of dsh-plugin-codegraph-index.
 *
 * The Host projects the detection result from the latest rendered system
 * prompt into the `codegraphStatus` session projection. This module only
 * renders that Host-computed value below the composer; it does not inspect the
 * file system or the MCP tool registry from the browser.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-codegraph-index',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'codegraph'
    const STATUS_PROJECTION = 'codegraphStatus'

    const en = {
      'status.active.willCall': 'CodeGraph MCP active · will call',
      'status.active.noCall': "CodeGraph MCP active · won't call",
      'status.inactive': "CodeGraph MCP inactive · won't call",
      'status.unknown.mayCall': 'CodeGraph MCP unknown · may call',
      'status.unknown.noCall': "CodeGraph MCP unknown · won't call",
      'status.notDetected': 'CodeGraph MCP not checked',
      'tooltip.active.indexed': 'The latest prompt found {tools} visible CodeGraph MCP tools and a workspace index, so it steers code lookup to CodeGraph first.',
      'tooltip.active.unindexed': 'CodeGraph MCP tools are visible, but no index covers this workspace, so the latest prompt tells the model not to call them.',
      'tooltip.inactive.indexed': 'The workspace has a CodeGraph index, but no CodeGraph MCP tools are visible, so the latest prompt uses read/grep/glob instead.',
      'tooltip.inactive.unindexed': 'No CodeGraph index is present and no MCP tools are visible, so the latest prompt uses the built-in tools.',
      'tooltip.unknown.indexed': 'The tool registry could not be read, but an index is present, so the latest prompt keeps the legacy fallback that offers CodeGraph tools.',
      'tooltip.unknown.unindexed': 'The tool registry could not be read and no index is present, so the latest prompt uses the built-in tools.',
      'tooltip.notDetected': 'The latest system prompt does not contain the CodeGraph policy. It is checked again on the next prompt (for example after a plugin reload).',
    }

    const zh = {
      'status.active.willCall': 'CodeGraph MCP 已激活 · 会调用',
      'status.active.noCall': 'CodeGraph MCP 已激活 · 不调用',
      'status.inactive': 'CodeGraph MCP 未激活 · 不调用',
      'status.unknown.mayCall': 'CodeGraph MCP 状态未知 · 可能会调用',
      'status.unknown.noCall': 'CodeGraph MCP 状态未知 · 不调用',
      'status.notDetected': 'CodeGraph MCP 未检测',
      'tooltip.active.indexed': '最近一次提示词发现 {tools} 个可见的 CodeGraph MCP 工具，且当前工作区有索引，因此会优先引导模型使用 CodeGraph。',
      'tooltip.active.unindexed': 'CodeGraph MCP 工具可见，但当前工作区没有索引，因此最近一次提示词告知模型不要调用这些工具。',
      'tooltip.inactive.indexed': '当前工作区有 CodeGraph 索引，但没有可见的 CodeGraph MCP 工具，因此最近一次提示词改用 read/grep/glob。',
      'tooltip.inactive.unindexed': '当前工作区没有 CodeGraph 索引，也没有可见的 MCP 工具，因此最近一次提示词使用内置工具。',
      'tooltip.unknown.indexed': '无法读取工具注册表，但当前工作区有索引，因此最近一次提示词保留旧兜底逻辑，仍可能提供 CodeGraph 工具。',
      'tooltip.unknown.unindexed': '无法读取工具注册表，且当前工作区没有索引，因此最近一次提示词使用内置工具。',
      'tooltip.notDetected': '最近一次系统提示词中还没有 CodeGraph 策略；下一次提示词会重新检测（例如插件重载后）。',
    }

    const tone = {
      success: 'var(--dsw-alias-state-success-primary)',
      business: 'var(--dsw-alias-state-business-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      neutral: 'var(--dsw-alias-label-quaternary)',
    }

    /**
     * Turn the Host projection into visible and hover text. The projection is
     * absent until the Host has folded the session, so absence is shown as
     * "not checked" rather than borrowed from stale browser state.
     */
    function viewFor(status, t) {
      if (!status || status.detected !== true) {
        return {
          key: 'notDetected',
          label: t('status.notDetected'),
          tooltip: t('tooltip.notDetected'),
          dot: tone.neutral,
        }
      }

      const mcp = status.mcp === 'active' || status.mcp === 'inactive' ? status.mcp : 'unknown'
      const indexed = status.indexed === true
      const willCall = status.willCall === true
      const tools = Number.isSafeInteger(status.tools) && status.tools > 0 ? status.tools : 0
      const tooltipKey = `tooltip.${mcp}.${indexed ? 'indexed' : 'unindexed'}`
      const tooltip = mcp === 'active' && indexed
        ? t(tooltipKey, { tools })
        : t(tooltipKey)

      if (mcp === 'active') {
        return {
          key: willCall ? 'active.willCall' : 'active.noCall',
          label: t(willCall ? 'status.active.willCall' : 'status.active.noCall'),
          tooltip,
          dot: willCall ? tone.success : tone.business,
        }
      }
      if (mcp === 'inactive') {
        return {
          key: 'inactive',
          label: t('status.inactive'),
          tooltip,
          dot: tone.idle,
        }
      }
      return {
        key: willCall ? 'unknown.mayCall' : 'unknown.noCall',
        label: t(willCall ? 'status.unknown.mayCall' : 'status.unknown.noCall'),
        tooltip,
        dot: tone.warn,
      }
    }

    function CodeGraphStatusPill({ useProjection, t }) {
      const status = useProjection(STATUS_PROJECTION)
      const view = viewFor(status, t)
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
