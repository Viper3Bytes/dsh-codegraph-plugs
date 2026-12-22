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
 * @module dsh-plugin-codegraph-index
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The service this plugin cannot work without. */
export const inject = ['systemPrompt']

const SECTION_NAME = 'codegraph:code-lookup-policy'
const INDEX_DB = join('.codegraph', 'codegraph.db')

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
      '## Code lookup: CodeGraph index found, but its MCP tools are not active',
      '',
      `CodeGraph indexes ${root}, but no mcp__${serverName}__* tools are visible to you in this session, so the CodeGraph MCP server is not active for this agent. Do not call the codegraph tools; look code up with read, grep, glob, and bash instead. If the user asks about CodeGraph, say its MCP tools are inactive in this session.`,
      'Do not try to start or reconfigure the MCP server yourself.',
    ].join('\n')
  }

  const active = mcp.state === 'active'
  const lines = [
    '## Code lookup: this workspace has a CodeGraph index',
    '',
    active
      ? `CodeGraph indexes ${root}. The CodeGraph MCP server is active for this session (${mcp.tools.length} ${mcp.tools.length === 1 ? 'tool' : 'tools'} visible).`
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
    ? `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash). The CodeGraph MCP server is active for this session, but do not call its tools in this workspace — they only answer for indexed projects.`
    : mcp.state === 'inactive'
      ? `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash). The CodeGraph MCP server is not active for this session (no mcp__${serverName}__* tools are visible), so its tools cannot be called.`
      : `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash) and do not call the codegraph tools in this workspace — they only answer for indexed projects.`
  return [
    '## Code lookup: no CodeGraph index here',
    '',
    first,
    "Indexing is the user's decision: mention that 'codegraph init' would enable CodeGraph here, but do not run it yourself.",
  ].join('\n')
}

/**
 * Register the per-agent policy section.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ serverName?: string, sectionOrder?: number }} [config] - row config.
 */
export function apply(ctx, config = {}) {
  const serverName = config.serverName ?? 'codegraph'
  const order = config.sectionOrder ?? 1050
  const sections = new Map()

  ctx.effect(() => {
    const offCreated = ctx.on('agent/created', ({ agent }) => {
      const sessionId = agent.session.id
      sections.set(
        sessionId,
        // Registered on the agent's own context: it follows that agent through
        // disposal, and it shadows a global section of the same name.
        agent.ctx.effect(() =>
          agent.ctx.systemPrompt.section({
            name: SECTION_NAME,
            order,
            interpolate: false,
            // A provider, so a mid-session directory change is picked up by
            // the next assembly instead of being frozen at creation.
            text: () => textFor(ctx, agent, serverName),
          }),
        ),
      )
    })

    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      const dispose = sections.get(agent.session.id)
      if (!dispose) return
      sections.delete(agent.session.id)
      dispose()
    })

    return () => {
      offCreated()
      offDisposed()
      for (const dispose of sections.values()) dispose()
      sections.clear()
    }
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
