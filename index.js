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
 * The Web UI needs two different facts. The live Host status answers "is the
 * CodeGraph MCP server connected, and can this agent use it right now?" from
 * the tool registries, the session's last request header, and its working
 * directory. The `codegraphStatus` session projection separately records
 * whether the latest rendered system prompt actually carried the policy. Modes
 * such as Minimal and liangshen filter prompt sections, so the live status can
 * be active while the policy was never shown; the pill reports both instead of
 * treating prompt absence as proof that the server is off.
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

/** Authenticated exact route used by the Web client for live Host status. */
export const LIVE_STATUS_PATH = '/api/codegraph.status'
const LIVE_STATUS_VERSION = 1

// The prompt text and its parser share these strings. The projection records
// only what the latest rendered system prompt carried; it is policy evidence,
// not a live probe.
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
 * Direct Host view of one live session.
 *
 * Unlike `codegraphStatus`, which classifies an explicit tool list for the
 * prompt policy, this reads the Harness services at request time: the global
 * registry (evidence that the MCP server connected), the current agent's
 * scoped registry (whether this agent can use it), the last request header
 * (what was actually on the wire), and the session's effective directory.
 *
 * `state` is `active` when the agent can see CodeGraph tools, `registered`
 * when the server has registered tools that this agent cannot see (for
 * example because a mode pages or restricts them), `inactive` when no tools
 * are registered, and `unknown` when the registry could not be read.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} sessionId - shared agent/session id.
 * @param {string} [serverName] - MCP serverName; its tools are named `mcp__<serverName>__<rawName>`.
 * @returns {null | {
 *   version: number,
 *   sessionId: string,
 *   agent: boolean,
 *   mcp: {
 *     serverName: string,
 *     state: 'active' | 'registered' | 'inactive' | 'unknown',
 *     registered: boolean | null,
 *     visible: boolean | null,
 *     wire: boolean | null,
 *     tools: number | null,
 *     registeredTools: number | null,
 *   },
 *   indexed: boolean,
 * }} null when no live session exists for the id.
 */
export function codegraphLiveStatus(ctx, sessionId, serverName = 'codegraph') {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null

  let agent
  let session
  try {
    agent = ctx.get('agents')?.get?.(sessionId)
  } catch {
    agent = undefined
  }
  try {
    session = agent?.session ?? ctx.get('sessions')?.get?.(sessionId)
  } catch {
    session = agent?.session
  }
  if (!session) return null

  const registeredNames = registeredToolNames(ctx)
  const visibleNames = agent ? visibleToolNames(ctx, agent) : null
  const wireNames = wireToolNames(session)
  const registeredMcp = mcpStatus(registeredNames, serverName)
  const visibleMcp = mcpStatus(visibleNames, serverName)
  const wireMcp = mcpStatus(wireNames, serverName)

  const registered = registeredNames === null ? null : registeredMcp.state === 'active'
  const visible = visibleNames === null ? null : visibleMcp.state === 'active'
  const wire = wireNames === null ? null : wireMcp.state === 'active'

  const state = visible === true
    ? 'active'
    : registered === true
      ? 'registered'
      : registered === false
        ? 'inactive'
        : 'unknown'

  let dir
  try {
    dir = directoryForSession(ctx, session)
  } catch {
    dir = session.header?.cwd ?? null
  }
  let indexRoot = null
  if (typeof dir === 'string' && dir) {
    try {
      indexRoot = findIndexRoot(dir)
    } catch {
      indexRoot = null
    }
  }

  return {
    version: LIVE_STATUS_VERSION,
    sessionId,
    agent: Boolean(agent),
    mcp: {
      serverName,
      state,
      registered,
      visible,
      wire,
      tools: visible === null ? null : visibleMcp.tools.length,
      registeredTools: registered === null ? null : registeredMcp.tools.length,
    },
    indexed: indexRoot !== null,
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

function notCheckedStatus() {
  return {
    checked: false,
    detected: false,
    mcp: 'unknown',
    indexed: false,
    tools: 0,
    willCall: false,
  }
}

function policyOmittedStatus() {
  return {
    checked: true,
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
 * This projection is the prompt-policy contract for the status pill. A fresh
 * prompt that contains the section reports an MCP state and an index state; a
 * prompt without the section reports `checked: true, detected: false` so a
 * filtering mode is distinguishable from "no system prompt checked yet".
 * Current MCP and index status come from the separate live Host route.
 *
 * @param {string | null | undefined} promptText - rendered system prompt.
 * @returns {{ checked: boolean, detected: boolean, mcp: 'active' | 'inactive' | 'unknown', indexed: boolean, tools: number, willCall: boolean }}
 */
export function parsePolicyStatus(promptText) {
  if (typeof promptText !== 'string' || promptText.length === 0) return notCheckedStatus()
  const lines = promptText.split('\n')
  const start = lines.findIndex((line) => line.startsWith('## Code lookup:'))
  if (start < 0) return policyOmittedStatus()

  // The policy section ends at the next top-level markdown heading. Restricting
  // the phrase search to this section keeps unrelated prompt text from
  // accidentally producing a status.
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  if (end < 0) end = lines.length
  const heading = lines[start]
  const body = lines.slice(start + 1, end).join('\n')

  if (heading === INDEXED_INACTIVE_HEADING) {
    return { checked: true, detected: true, mcp: 'inactive', indexed: true, tools: 0, willCall: false }
  }

  if (heading === UNINDEXED_HEADING) {
    const mcp = body.includes(ACTIVE_PHRASE)
      ? 'active'
      : body.includes(INACTIVE_PHRASE)
        ? 'inactive'
        : 'unknown'
    return { checked: true, detected: true, mcp, indexed: false, tools: 0, willCall: false }
  }

  if (heading === INDEXED_HEADING) {
    const count = body.match(/The CodeGraph MCP server is active for this session \((\d+) tools? visible\)/)
    return {
      checked: true,
      detected: true,
      mcp: count ? 'active' : 'unknown',
      indexed: true,
      tools: count ? Number(count[1]) : 0,
      willCall: true,
    }
  }

  return policyOmittedStatus()
}

function isPolicyStatus(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.checked === 'boolean'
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
  return left.checked === right.checked
    && left.detected === right.detected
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
 * Host-side prompt-policy projection for the Web UI status pill.
 *
 * It folds only `system/message` events, so it follows the prompt the model
 * actually received. Empty system messages are ignored: replacement operations
 * can empty a later prompt node while an earlier nonempty prompt remains in
 * effect. Live MCP and index detection is served separately; this unit only
 * records what the latest prompt itself carried.
 */
const statusProjection = {
  key: STATUS_PROJECTION_KEY,
  stateSchema: policyStatusSchema,
  stateVersion: 2,
  init: notCheckedStatus,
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
 * Register the global policy section, the prompt-policy projection, and the
 * authenticated live-status route.
 *
 * A global section, unlike one registered on each `agent/created` event, also
 * reaches agents that already exist when this plugin is installed or reloaded.
 * The section provider still resolves the index and MCP tools for each agent
 * at every prompt assembly. The route is optional so CLI profiles without a
 * connection service still get the prompt policy.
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

  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: LIVE_STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => liveStatusResponse(ctx, request, serverName),
    }), 'codegraph: live status route')
  })
}

async function liveStatusResponse(ctx, request, serverName) {
  try {
    const sessionId = new URL(request.url).searchParams.get('sessionId')
    if (!sessionId) {
      return jsonResponse({ version: LIVE_STATUS_VERSION, error: 'missing-session-id' }, 400)
    }
    const status = codegraphLiveStatus(ctx, sessionId, serverName)
    if (!status) {
      return jsonResponse({ version: LIVE_STATUS_VERSION, error: 'session-not-live' }, 404)
    }
    return jsonResponse(status, 200)
  } catch {
    return jsonResponse({ version: LIVE_STATUS_VERSION, error: 'status-unavailable' }, 500)
  }
}

function jsonResponse(value, status) {
  return Response.json(value, {
    status,
    headers: { 'cache-control': 'no-store' },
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
  return toolNamesFrom(ctx, agent)
}

/**
 * Tool names registered globally, without an agent scope.
 *
 * This includes MCP tools that a mode may later page or restrict out of one
 * agent's view, which is what separates "registered" from "visible" in the
 * live status.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {string[] | null} registered tool names, or null when the registry is unavailable.
 */
function registeredToolNames(ctx) {
  return toolNamesFrom(ctx)
}

function toolNamesFrom(ctx, ...scope) {
  try {
    const tools = ctx.get('tools')
    if (!tools || typeof tools.schemas !== 'function') return null
    const schemas = tools.schemas(...scope)
    if (!Array.isArray(schemas)) return null
    return schemas
      .map((schema) => schema?.name)
      .filter((name) => typeof name === 'string')
  } catch {
    return null
  }
}

/**
 * Tool names that the most recent request header put on the wire.
 *
 * Null means no request header exists (or the read failed); an empty array
 * means the request carried tools but none of the MCP server's tools. Under
 * PTC the wire may carry only `run_code` while the agent can still reach the
 * tools through the SDK, so this is informational rather than a capability
 * decision.
 *
 * @param {{ requestHeader?: () => unknown } | null | undefined} session
 * @returns {string[] | null} wire tool names, or null when no header is available.
 */
function wireToolNames(session) {
  try {
    if (!session || typeof session.requestHeader !== 'function') return null
    const header = session.requestHeader()
    if (!header || typeof header !== 'object') return null
    if (!Array.isArray(header.tools)) return []
    return header.tools
      .map((schema) => schema?.name)
      .filter((name) => typeof name === 'string')
  } catch {
    return null
  }
}

/** The agent's effective directory, falling back when the service is absent. */
function currentDirectory(ctx, agent) {
  return directoryForSession(ctx, agent.session)
}

function directoryForSession(ctx, session) {
  try {
    const current = ctx.get('workingDirectory')?.get(session)
    if (typeof current === 'string' && current) return current
  } catch {
    // An invalid stored directory falls through to the original project.
  }
  return session?.header?.cwd ?? process.cwd()
}
