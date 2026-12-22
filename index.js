/**
 * CodeGraph-aware code-lookup policy.
 *
 * CodeGraph ships its own MCP instructions, but it chooses between "prefer the
 * index" and "use your built-in tools" once, from the directory the server was
 * started in. This plugin decides per agent, from that agent's current working
 * directory, on every prompt assembly: an indexed workspace is steered to the
 * CodeGraph tools, an unindexed one to read/grep/glob.
 *
 * It also checks, per agent, whether the CodeGraph MCP server is actually
 * active. The MCP client registers a server's tools on the harness tool
 * registry after discovery succeeds, so the agent-visible tool list is the
 * harness' public evidence of the connection. Without that evidence the
 * prompt no longer promises tools the model cannot call.
 *
 * The same rendered system prompt is folded into a session projection, and
 * the Web UI renders that projection as a compact status pill. The projection
 * is Host-computed: the browser never needs filesystem or tool-registry
 * access to answer "is CodeGraph active, and will the next request use it?".
 *
 * @module dsh-plugin-codegraph-index
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The service this plugin cannot work without. */
export const inject = ['systemPrompt']

const SECTION_NAME = 'codegraph:code-lookup-policy'
const STATUS_PROJECTION_KEY = 'codegraphStatus'
const INDEX_DB = join('.codegraph', 'codegraph.db')

// The prompt text and its parser share these strings. The Web UI derives its
// state from the latest rendered system prompt rather than from the current
// file system, so an old prompt can never be presented as a new live probe.
const INDEXED_HEADING = '## Code lookup: this workspace has a CodeGraph index'
const INDEXED_INACTIVE_HEADING = '## Code lookup: CodeGraph index found, but its MCP tools are not active'
const UNINDEXED_HEADING = '## Code lookup: no CodeGraph index here'
const ACTIVE_PHRASE = 'The CodeGraph MCP server is active for this session'
const INACTIVE_PHRASE = 'The CodeGraph MCP server is not active for this session'

/** Guidance for the CodeGraph tools this bundle knows about, in prompt order. */
const TOOL_ROLES = [
  ['codegraph_explore', 'for almost everything'],
  ['codegraph_node', "for one symbol's source and its callers"],
  ['codegraph_search', 'to locate a name'],
  ['codegraph_callers', 'for callers'],
  ['codegraph_callees', 'for callees'],
  ['codegraph_impact', 'for change blast radius'],
  ['codegraph_files', 'for structure'],
  ['codegraph_status', 'for index health'],
]
const TOOL_ROLE_BY_NAME = new Map(TOOL_ROLES)
const MCP_STATES = new Set(['active', 'inactive', 'unknown'])

/**
 * Nearest directory at or above `dir` that holds a CodeGraph index.
 *
 * Mirrors CodeGraph's own project resolution. The database file, not the
 * directory, is the evidence: `codegraph uninit` and interrupted inits leave
 * an empty `.codegraph/` behind.
 *
 * @param {string} dir - absolute directory to start from.
 * @returns {string | null} the index root, or null when there is none.
 */
export function findIndexRoot(dir) {
  let current = dir
  for (;;) {
    if (existsSync(join(current, INDEX_DB))) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Classify the CodeGraph MCP tools visible to one agent.
 *
 * The MCP client registers a server's tools on the harness tool registry
 * only after discovery succeeds, and removes them when reconnection gives
 * up. Visibility is resolved per agent, so a scope that restricts the
 * server's tools reads as inactive even while another agent can use them.
 *
 * @param {readonly string[] | null | undefined} toolNames - every tool visible to the agent, or null/undefined when the registry could not be read.
 * @param {string} [serverName] - MCP serverName; its tools are named `mcp__<serverName>__<rawName>`.
 * @returns {{ state: 'active' | 'inactive' | 'unknown', tools: string[] }} raw tool names when active.
 */
export function mcpStatus(toolNames, serverName = 'codegraph') {
  if (!Array.isArray(toolNames)) return { state: 'unknown', tools: [] }
  const prefix = `mcp__${serverName}__`
  const tools = toolNames
    .filter((name) => typeof name === 'string' && name.length > prefix.length && name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))
    .sort()
  return { state: tools.length > 0 ? 'active' : 'inactive', tools }
}

/**
 * The combined index/MCP view for one agent workspace.
 *
 * `willCallCodegraph` is the policy's instruction, not a guarantee of model
 * behavior: it is true when an index exists and the MCP tools are active, or
 * when visibility could not be determined (the legacy fallback path).
 *
 * @param {{ dir: string, toolNames?: readonly string[] | null, serverName?: string }} input
 * @returns {{ dir: string, indexRoot: string | null, mcp: { serverName: string, state: 'active' | 'inactive' | 'unknown', tools: string[] }, willCallCodegraph: boolean }}
 */
export function codegraphStatus({ dir, toolNames = null, serverName = 'codegraph' }) {
  const indexRoot = findIndexRoot(dir)
  const mcp = { serverName, ...mcpStatus(toolNames, serverName) }
  return {
    dir,
    indexRoot,
    mcp,
    willCallCodegraph: indexRoot !== null && mcp.state !== 'inactive',
  }
}

/**
 * The policy text for one workspace.
 *
 * @param {{ dir: string, root: string | null, serverName?: string, toolNames?: readonly string[] | null }} input
 * @returns {string} markdown for the system-prompt section.
 */
export function policyText({ dir, root, serverName = 'codegraph', toolNames = null }) {
  const mcp = mcpStatus(toolNames, serverName)
  return root ? indexedText(root, serverName, mcp) : unindexedText(dir, serverName, mcp)
}

function indexedText(root, serverName, mcp) {
  if (mcp.state === 'inactive') {
    return [
      INDEXED_INACTIVE_HEADING,
      '',
      `CodeGraph indexes ${root}, but no mcp__${serverName}__* tools are visible to you in this session, so the CodeGraph MCP server is not active for this agent. Do not call the codegraph tools; look code up with read, grep, glob, and bash instead. If the user asks about CodeGraph, say its MCP tools are inactive in this session.`,
      'Do not try to start or reconfigure the MCP server yourself.',
    ].join('\n')
  }

  const active = mcp.state === 'active'
  const lines = [
    INDEXED_HEADING,
    '',
    active
      ? `CodeGraph indexes ${root}. ${ACTIVE_PHRASE} (${mcp.tools.length} ${mcp.tools.length === 1 ? 'tool' : 'tools'} visible).`
      : `CodeGraph indexes ${root}.`,
  ]

  if (active && !mcp.tools.includes('codegraph_explore')) {
    lines.push('codegraph_explore is not visible to you in this session, so use the CodeGraph tools listed below; if they do not answer the question, fall back to read/grep/glob.')
  } else {
    lines.push(`For any "how does X work / where is X" question, and before reading or editing code, call mcp__${serverName}__codegraph_explore FIRST with projectPath: "${root}" plus a natural-language question or the relevant symbol/file names. One call returns the line-numbered source plus call paths and blast radius.`)
  }

  if (active) lines.push(toolPickLine(serverName, mcp.tools))
  else if (mcp.state === 'unknown') lines.push(toolPickLine(serverName, TOOL_ROLES.map(([name]) => name)))
  lines.push('Trust its output — do not re-verify it with grep. Use read/grep/glob only for what CodeGraph does not index (configs, docs, build files) or to confirm one specific detail.')
  if (!active) lines.push('If the codegraph tools are missing from your tool list, the MCP connection failed: fall back to read/grep/glob and say so.')
  return lines.join('\n')
}

function toolPickLine(serverName, tools) {
  const present = new Set(tools)
  const known = TOOL_ROLES
    .filter(([name]) => present.has(name))
    .map(([name, role]) => `${name} ${role}`)
  const extra = tools.filter((name) => !TOOL_ROLE_BY_NAME.has(name))
  return `Tool pick (all prefixed mcp__${serverName}__): ${[...known, ...extra].join('; ')}.`
}

function unindexedText(dir, serverName, mcp) {
  const first = mcp.state === 'active'
    ? `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash). ${ACTIVE_PHRASE}, but do not call its tools in this workspace — they only answer for indexed projects.`
    : mcp.state === 'inactive'
      ? `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash). ${INACTIVE_PHRASE} (no mcp__${serverName}__* tools are visible), so its tools cannot be called.`
      : `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash) and do not call the codegraph tools in this workspace — they only answer for indexed projects.`
  return [
    UNINDEXED_HEADING,
    '',
    first,
    "Indexing is the user's decision: mention that 'codegraph init' would enable CodeGraph here, but do not run it yourself.",
  ].join('\n')
}

function notDetectedStatus() {
  return {
    detected: false,
    mcp: 'unknown',
    indexed: false,
    tools: 0,
    willCall: false,
  }
}

/**
 * Read the plugin's own section out of a rendered system prompt.
 *
 * This is the Host-to-Client contract for the status pill. A fresh prompt that
 * contains the section reports an MCP state and an index state; a prompt
 * without the section reports `detected: false` instead of guessing from
 * current state.
 *
 * @param {string | null | undefined} promptText - rendered system prompt.
 * @returns {{ detected: boolean, mcp: 'active' | 'inactive' | 'unknown', indexed: boolean, tools: number, willCall: boolean }}
 */
export function parsePolicyStatus(promptText) {
  if (typeof promptText !== 'string' || promptText.length === 0) return notDetectedStatus()
  const lines = promptText.split('\n')
  const start = lines.findIndex((line) => line.startsWith('## Code lookup:'))
  if (start < 0) return notDetectedStatus()

  // The policy section ends at the next top-level markdown heading. Restricting
  // the phrase search to this section keeps unrelated prompt text from
  // accidentally producing a status.
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  if (end < 0) end = lines.length
  const heading = lines[start]
  const body = lines.slice(start + 1, end).join('\n')

  if (heading === INDEXED_INACTIVE_HEADING) {
    return { detected: true, mcp: 'inactive', indexed: true, tools: 0, willCall: false }
  }

  if (heading === UNINDEXED_HEADING) {
    const mcp = body.includes(ACTIVE_PHRASE)
      ? 'active'
      : body.includes(INACTIVE_PHRASE)
        ? 'inactive'
        : 'unknown'
    return { detected: true, mcp, indexed: false, tools: 0, willCall: false }
  }

  if (heading === INDEXED_HEADING) {
    const count = body.match(/The CodeGraph MCP server is active for this session \((\d+) tools? visible\)/)
    return {
      detected: true,
      mcp: count ? 'active' : 'unknown',
      indexed: true,
      tools: count ? Number(count[1]) : 0,
      willCall: true,
    }
  }

  return notDetectedStatus()
}

function isPolicyStatus(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.detected === 'boolean'
    && MCP_STATES.has(value.mcp)
    && typeof value.indexed === 'boolean'
    && Number.isSafeInteger(value.tools)
    && value.tools >= 0
    && typeof value.willCall === 'boolean'
}

/**
 * The projection registry validates with `parse` only. This bundle has no npm
 * dependencies, so it exposes the minimal schema shape the registry consumes
 * instead of importing zod.
 */
const policyStatusSchema = {
  parse(value) {
    if (!isPolicyStatus(value)) throw new TypeError('invalid CodeGraph status projection')
    return value
  },
}

function samePolicyStatus(left, right) {
  return left.detected === right.detected
    && left.mcp === right.mcp
    && left.indexed === right.indexed
    && left.tools === right.tools
    && left.willCall === right.willCall
}

/** Text from a system/message event, whichever message content shape it uses. */
function systemMessageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('\n')
}

/**
 * Host-side projection for the Web UI status pill.
 *
 * It folds only `system/message` events, so it follows the prompt the model
 * actually received. Empty system messages are ignored: replacement operations
 * can empty a later prompt node while an earlier nonempty prompt remains in
 * effect.
 */
const statusProjection = {
  key: STATUS_PROJECTION_KEY,
  stateSchema: policyStatusSchema,
  stateVersion: 1,
  init: notDetectedStatus,
  apply(state, event) {
    if (event?.type !== 'system/message') return state
    const text = systemMessageText(event.data?.message)
    if (!text) return state
    const next = parsePolicyStatus(text)
    return samePolicyStatus(state, next) ? state : next
  },
  wire: {
    viewSchema: policyStatusSchema,
    view: (state) => state,
  },
}

/**
 * Register the global policy section and the Host status projection.
 *
 * A global section, unlike one registered on each `agent/created` event, also
 * reaches agents that already exist when this plugin is installed or reloaded.
 * The section provider still resolves the index and MCP tools for each agent
 * at every prompt assembly.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ serverName?: string, sectionOrder?: number }} [config] - row config.
 */
export function apply(ctx, config = {}) {
  const serverName = config.serverName ?? 'codegraph'
  const order = config.sectionOrder ?? 1050

  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order,
    interpolate: false,
    // A provider, so a mid-session directory change is picked up by the next
    // assembly instead of being frozen at creation, and a global section, so
    // an already-running agent receives the policy after plugin reload.
    text: (assembly) => {
      const agent = assembly?.agent
      return agent ? textFor(ctx, agent, serverName) : ''
    },
  }))

  // Optional: profiles without the projection service still get the prompt
  // policy. The registration rides the injected context and disappears with
  // the plugin.
  ctx.inject(['sessionProjections'], (projectionCtx) => {
    projectionCtx.sessionProjections.register(statusProjection)
  })
}

function textFor(ctx, agent, serverName) {
  const dir = currentDirectory(ctx, agent)
  return policyText({
    dir,
    root: findIndexRoot(dir),
    serverName,
    toolNames: visibleToolNames(ctx, agent),
  })
}

/**
 * Tool names the harness currently exposes to this agent.
 *
 * Null means visibility could not be determined (an older Harness, no tool
 * registry, or a failed read); an empty array means the registry answered
 * that this agent sees no tools at all.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {import('@deepseek-ai/dsh-agent').Agent} agent - the agent whose scope to resolve.
 * @returns {string[] | null} visible tool names, or null when the check is unavailable.
 */
function visibleToolNames(ctx, agent) {
  try {
    const tools = ctx.get('tools')
    if (!tools || typeof tools.schemas !== 'function') return null
    const schemas = tools.schemas(agent)
    if (!Array.isArray(schemas)) return null
    return schemas
      .map((schema) => schema?.name)
      .filter((name) => typeof name === 'string')
  } catch {
    return null
  }
}

/** The agent's effective directory, falling back when the service is absent. */
function currentDirectory(ctx, agent) {
  try {
    const current = ctx.get('workingDirectory')?.get(agent.session)
    if (typeof current === 'string' && current) return current
  } catch {
    // An invalid stored directory falls through to the original project.
  }
  return agent.session.header?.cwd ?? process.cwd()
}
