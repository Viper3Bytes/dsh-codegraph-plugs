/**
 * CodeGraph-aware code-lookup policy.
 *
 * CodeGraph ships its own MCP instructions, but it chooses between "prefer the
 * index" and "use your built-in tools" once, from the directory the server was
 * started in. This plugin decides per agent, from that agent's current working
 * directory, on every prompt assembly: an indexed workspace is steered to the
 * CodeGraph tools, an unindexed one to read/grep/glob.
 *
 * @module dsh-plugin-codegraph-index
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The service this plugin cannot work without. */
export const inject = ['systemPrompt']

const SECTION_NAME = 'codegraph:code-lookup-policy'
const INDEX_DB = join('.codegraph', 'codegraph.db')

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
 * The policy text for one workspace.
 *
 * @param {{ dir: string, root: string | null, serverName?: string }} input
 * @returns {string} markdown for the system-prompt section.
 */
export function policyText({ dir, root, serverName = 'codegraph' }) {
  return root ? indexedText(root, serverName) : unindexedText(dir)
}

function indexedText(root, serverName) {
  return [
    '## Code lookup: this workspace has a CodeGraph index',
    '',
    `CodeGraph indexes ${root}. For any "how does X work / where is X" question, and before reading or editing code, call mcp__${serverName}__codegraph_explore FIRST with projectPath: "${root}" plus a natural-language question or the relevant symbol/file names. One call returns the line-numbered source plus call paths and blast radius.`,
    `Tool pick (all prefixed mcp__${serverName}__): codegraph_explore for almost everything; codegraph_node for one symbol's source and its callers; codegraph_search to locate a name; codegraph_callers / codegraph_callees / codegraph_impact for edges and change blast radius; codegraph_files for structure; codegraph_status for index health.`,
    'Trust its output — do not re-verify it with grep. Use read/grep/glob only for what CodeGraph does not index (configs, docs, build files) or to confirm one specific detail.',
    'If the codegraph tools are missing from your tool list, the MCP connection failed: fall back to read/grep/glob and say so.',
  ].join('\n')
}

function unindexedText(dir) {
  return [
    '## Code lookup: no CodeGraph index here',
    '',
    `There is no .codegraph/ index at or above ${dir}, so look code up with the normal tools (read, grep, glob, bash) and do not call the codegraph tools in this workspace — they only answer for indexed projects.`,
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
  return policyText({ dir, root: findIndexRoot(dir), serverName })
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
