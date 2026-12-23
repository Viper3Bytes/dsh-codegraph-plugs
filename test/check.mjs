#!/usr/bin/env node
/**
 * Offline checks: the policy decides correctly from a directory alone, the
 * prompt parser and projection agree, live Host status distinguishes registry,
 * agent, wire, and index evidence, the client status mapping is wired, and the
 * bundle manifest, locales, patch, and icon are well formed. No Harness, no
 * CodeGraph binary, no profile state — run with `node test/check.mjs`.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import {
  apply,
  codegraphLiveStatus,
  codegraphStatus,
  findIndexRoot,
  inject,
  LIVE_STATUS_PATH,
  mcpStatus,
  parsePolicyStatus,
  policyText,
} from '../index.js'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
const checks = []
const check = (label, run) => {
  run()
  checks.push(label)
  console.log(`ok  ${label}`)
}
const checkAsync = async (label, run) => {
  await run()
  checks.push(label)
  console.log(`ok  ${label}`)
}

check('plugin exports the apply form', () => {
  assert.equal(typeof apply, 'function')
  assert.deepEqual(inject, ['systemPrompt'])
})

const scratch = mkdtempSync(join(tmpdir(), 'codegraph-policy-'))
try {
  const indexed = join(scratch, 'repo')
  const nested = join(indexed, 'src', 'deep')
  const plain = join(scratch, 'plain')
  mkdirSync(join(indexed, '.codegraph'), { recursive: true })
  mkdirSync(nested, { recursive: true })
  mkdirSync(plain, { recursive: true })
  writeFileSync(join(indexed, '.codegraph', 'codegraph.db'), '')

  check('index root is found from a nested directory', () => {
    assert.equal(findIndexRoot(nested), indexed)
    assert.equal(findIndexRoot(indexed), indexed)
  })

  check('a directory without an index resolves to null', () => {
    assert.equal(findIndexRoot(plain), null)
  })

  check('an index directory without a database is not an index', () => {
    const bare = join(scratch, 'bare')
    mkdirSync(join(bare, '.codegraph'), { recursive: true })
    assert.equal(findIndexRoot(bare), null)
  })

  check('indexed workspaces are steered to codegraph_explore first', () => {
    const text = policyText({ dir: nested, root: indexed })
    assert.match(text, /Code lookup: this workspace has a CodeGraph index/)
    assert.ok(text.includes(`CodeGraph indexes ${indexed}.`))
    assert.ok(text.includes(`mcp__codegraph__codegraph_explore FIRST with projectPath: "${indexed}"`))
    assert.match(text, /do not re-verify it with grep/)
  })

  check('the server name reaches the model-facing tool names', () => {
    const text = policyText({ dir: indexed, root: indexed, serverName: 'cg' })
    assert.ok(text.includes('mcp__cg__codegraph_explore'))
    assert.ok(text.includes('Tool pick (all prefixed mcp__cg__):'))
  })

  check('unindexed workspaces are steered to the built-in tools', () => {
    const text = policyText({ dir: plain, root: null })
    assert.match(text, /Code lookup: no CodeGraph index here/)
    assert.ok(text.includes(`at or above ${plain},`))
    assert.match(text, /read, grep, glob, bash/)
    assert.match(text, /do not call the codegraph tools/)
    assert.match(text, /codegraph init/)
  })

  check('MCP tools are detected from the agent-visible tool names', () => {
    assert.deepEqual(
      mcpStatus(['read', 'mcp__codegraph__codegraph_status', 'mcp__codegraph__codegraph_explore'], 'codegraph'),
      { state: 'active', tools: ['codegraph_explore', 'codegraph_status'] },
    )
    assert.deepEqual(mcpStatus(['read', 'mcp__other__codegraph_explore'], 'codegraph'), { state: 'inactive', tools: [] })
    assert.deepEqual(mcpStatus(['mcp__cg__codegraph_explore'], 'cg'), { state: 'active', tools: ['codegraph_explore'] })
    assert.deepEqual(mcpStatus([]), { state: 'inactive', tools: [] })
    assert.deepEqual(mcpStatus(null), { state: 'unknown', tools: [] })
    assert.deepEqual(mcpStatus(undefined), { state: 'unknown', tools: [] })
  })

  check('an active MCP server is reported with only the tools it exposes', () => {
    const text = policyText({
      dir: nested,
      root: indexed,
      toolNames: ['read', 'mcp__codegraph__codegraph_explore', 'mcp__codegraph__codegraph_node'],
    })
    assert.match(text, /CodeGraph MCP server is active for this session \(2 tools visible\)/)
    assert.ok(text.includes("Tool pick (all prefixed mcp__codegraph__): codegraph_explore for almost everything; codegraph_node for one symbol's source and its callers."))
    assert.ok(!text.includes('codegraph_status'))
    assert.match(text, /call mcp__codegraph__codegraph_explore FIRST/)
  })

  check('an active MCP server without explore changes the instruction', () => {
    const text = policyText({
      dir: indexed,
      root: indexed,
      toolNames: ['mcp__codegraph__codegraph_status'],
    })
    assert.match(text, /CodeGraph MCP server is active for this session \(1 tool visible\)/)
    assert.match(text, /codegraph_explore is not visible to you in this session/)
    assert.ok(text.includes('Tool pick (all prefixed mcp__codegraph__): codegraph_status for index health.'))
    assert.ok(!text.includes('call mcp__codegraph__codegraph_explore FIRST'))
  })

  check('indexed workspaces with no visible MCP tools fall back explicitly', () => {
    const text = policyText({ dir: nested, root: indexed, toolNames: ['read', 'grep'] })
    assert.match(text, /CodeGraph index found, but its MCP tools are not active/)
    assert.match(text, /not active for this agent/)
    assert.match(text, /look code up with read, grep, glob, and bash/)
    assert.ok(!text.includes('call mcp__codegraph__codegraph_explore FIRST'))
    assert.ok(text.includes('Do not try to start or reconfigure the MCP server yourself.'))
  })

  check('unknown tool visibility keeps the legacy fallback instruction', () => {
    const text = policyText({ dir: nested, root: indexed })
    assert.match(text, /Code lookup: this workspace has a CodeGraph index/)
    assert.match(text, /If the codegraph tools are missing from your tool list/)
  })

  check('unindexed workspaces never steer to CodeGraph, active MCP or not', () => {
    const active = policyText({ dir: plain, root: null, toolNames: ['mcp__codegraph__codegraph_explore'] })
    assert.match(active, /CodeGraph MCP server is active for this session, but do not call its tools/)
    assert.match(active, /codegraph init/)

    const inactive = policyText({ dir: plain, root: null, toolNames: [] })
    assert.match(inactive, /CodeGraph MCP server is not active for this session/)
    assert.match(inactive, /so its tools cannot be called/)
  })

  check('codegraphStatus reports the index, MCP state, and policy decision', () => {
    const active = codegraphStatus({ dir: nested, toolNames: ['mcp__codegraph__codegraph_explore'] })
    assert.equal(active.indexRoot, indexed)
    assert.deepEqual(active.mcp, {
      serverName: 'codegraph',
      state: 'active',
      tools: ['codegraph_explore'],
    })
    assert.equal(active.willCallCodegraph, true)

    const inactive = codegraphStatus({ dir: indexed, toolNames: ['read'] })
    assert.equal(inactive.indexRoot, indexed)
    assert.equal(inactive.willCallCodegraph, false)

    const unindexed = codegraphStatus({ dir: plain, toolNames: ['mcp__codegraph__codegraph_explore'] })
    assert.equal(unindexed.indexRoot, null)
    assert.equal(unindexed.willCallCodegraph, false)

    assert.equal(codegraphStatus({ dir: indexed }).willCallCodegraph, true)
  })

  check('the prompt parser round-trips every policy branch', () => {
    const indexedActive = policyText({
      dir: nested,
      root: indexed,
      toolNames: ['mcp__codegraph__codegraph_status', 'mcp__codegraph__codegraph_explore'],
    })
    assert.deepEqual(parsePolicyStatus(indexedActive), {
      checked: true,
      detected: true,
      mcp: 'active',
      indexed: true,
      tools: 2,
      willCall: true,
    })

    assert.deepEqual(parsePolicyStatus(policyText({ dir: nested, root: indexed, toolNames: [] })), {
      checked: true,
      detected: true,
      mcp: 'inactive',
      indexed: true,
      tools: 0,
      willCall: false,
    })

    assert.deepEqual(parsePolicyStatus(policyText({ dir: nested, root: indexed })), {
      checked: true,
      detected: true,
      mcp: 'unknown',
      indexed: true,
      tools: 0,
      willCall: true,
    })

    assert.deepEqual(
      parsePolicyStatus(policyText({
        dir: plain,
        root: null,
        toolNames: ['mcp__codegraph__codegraph_explore'],
      })),
      { checked: true, detected: true, mcp: 'active', indexed: false, tools: 0, willCall: false },
    )
    assert.deepEqual(parsePolicyStatus(policyText({ dir: plain, root: null, toolNames: [] })), {
      checked: true,
      detected: true,
      mcp: 'inactive',
      indexed: false,
      tools: 0,
      willCall: false,
    })
    assert.deepEqual(parsePolicyStatus(policyText({ dir: plain, root: null })), {
      checked: true,
      detected: true,
      mcp: 'unknown',
      indexed: false,
      tools: 0,
      willCall: false,
    })
  })

  check('the prompt parser distinguishes an unchecked prompt from a filtered policy', () => {
    const unchecked = { checked: false, detected: false, mcp: 'unknown', indexed: false, tools: 0, willCall: false }
    assert.deepEqual(parsePolicyStatus(''), unchecked)
    assert.deepEqual(parsePolicyStatus(null), unchecked)

    const filtered = { checked: true, detected: false, mcp: 'unknown', indexed: false, tools: 0, willCall: false }
    assert.deepEqual(parsePolicyStatus('## Other\n\nThe CodeGraph MCP server is active for this session.'), filtered)
    assert.deepEqual(parsePolicyStatus('## Code lookup: a future heading\n\nbody'), filtered)
  })

  check('apply registers the global section, projection, and live status route', () => {
    const effects = []
    let section
    let projection
    let route
    const fakeTools = { schemas: (agent) => agent.visibleTools.map((name) => ({ name })) }
    const ctx = {
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') effects.push(cleanup)
        return cleanup
      },
      get(name) {
        return name === 'tools' ? fakeTools : undefined
      },
      systemPrompt: {
        section(entry) {
          section = entry
          return () => {}
        },
      },
      inject(names, callback) {
        if (names.length === 1 && names[0] === 'sessionProjections') {
          callback({
            sessionProjections: {
              register(definition) {
                projection = definition
                return () => {}
              },
            },
          })
          return
        }
        if (names.length === 1 && names[0] === 'connection') {
          callback({
            effect(fn) {
              return fn()
            },
            connection: {
              fetch: {
                register(definition) {
                  route = definition
                  return async () => {}
                },
              },
            },
          })
          return
        }
        assert.fail(`unexpected optional services: ${names.join(', ')}`)
      },
    }

    apply(ctx, { serverName: 'codegraph' })
    assert.ok(section)
    assert.equal(section.name, 'codegraph:code-lookup-policy')
    assert.equal(section.interpolate, false)
    assert.equal(typeof section.text, 'function')
    assert.ok(projection)
    assert.equal(projection.key, 'codegraphStatus')
    assert.equal(projection.stateVersion, 2)
    assert.ok(route)
    assert.equal(route.path, LIVE_STATUS_PATH)
    assert.deepEqual(route.methods, ['GET'])
    assert.equal(route.requestBody, 'buffered')
    assert.equal(typeof route.fetch, 'function')

    const agent = {
      session: { id: 'test-agent', header: { cwd: indexed } },
      visibleTools: ['read', 'mcp__codegraph__codegraph_explore'],
    }
    assert.match(section.text({ agent }), /CodeGraph MCP server is active for this session/)
    assert.equal(section.text({}), '')

    agent.visibleTools = ['read']
    assert.match(section.text({ agent }), /CodeGraph index found, but its MCP tools are not active/)

    agent.session.header.cwd = plain
    assert.match(section.text({ agent }), /no CodeGraph index here/)
    assert.match(section.text({ agent }), /CodeGraph MCP server is not active for this session/)

    for (const cleanup of effects) cleanup()
  })

  check('the status projection follows the latest rendered prompt', () => {
    // Capture the definition through apply so this exercises the same wiring
    // the Host uses, not a separately exported copy.
    let projection
    const ctx = {
      effect(fn) {
        return fn()
      },
      get() {
        return undefined
      },
      systemPrompt: {
        section() {
          return () => {}
        },
      },
      inject(names, callback) {
        if (names.length === 1 && names[0] === 'sessionProjections') {
          callback({
            sessionProjections: {
              register(definition) {
                projection = definition
                return () => {}
              },
            },
          })
          return
        }
        if (names.length === 1 && names[0] === 'connection') {
          callback({
            effect(fn) {
              return fn()
            },
            connection: {
              fetch: {
                register() {
                  return async () => {}
                },
              },
            },
          })
          return
        }
        assert.fail(`unexpected optional services: ${names.join(', ')}`)
      },
    }
    apply(ctx)
    assert.ok(projection)

    const agent = {
      session: { id: 'test-agent', header: { cwd: indexed } },
      visibleTools: ['mcp__codegraph__codegraph_explore', 'mcp__codegraph__codegraph_node'],
    }
    const initial = projection.init()
    assert.deepEqual(initial, {
      checked: false,
      detected: false,
      mcp: 'unknown',
      indexed: false,
      tools: 0,
      willCall: false,
    })
    assert.equal(projection.wire.viewSchema.parse(initial), initial)
    assert.throws(
      () => projection.stateSchema.parse({ checked: true, detected: 'yes' }),
      /invalid CodeGraph status projection/,
    )

    const ignored = projection.apply(initial, { type: 'user/message' })
    assert.equal(ignored, initial)

    const activeText = policyText({
      dir: indexed,
      root: indexed,
      toolNames: agent.visibleTools,
    })
    const active = projection.apply(initial, {
      type: 'system/message',
      data: { message: { content: [{ type: 'text', text: activeText }] } },
    })
    assert.deepEqual(active, {
      checked: true,
      detected: true,
      mcp: 'active',
      indexed: true,
      tools: 2,
      willCall: true,
    })
    assert.equal(projection.wire.view(active), active)

    assert.equal(projection.apply(active, {
      type: 'system/message',
      data: { message: { content: [{ type: 'text', text: activeText }] } },
    }), active)

    assert.equal(projection.apply(active, {
      type: 'system/message',
      data: { message: { content: [] } },
    }), active)

    const inactiveText = policyText({ dir: indexed, root: indexed, toolNames: [] })
    const inactive = projection.apply(active, {
      type: 'system/message',
      data: { message: { content: inactiveText } },
    })
    assert.deepEqual(inactive, {
      checked: true,
      detected: true,
      mcp: 'inactive',
      indexed: true,
      tools: 0,
      willCall: false,
    })

    const filtered = projection.apply(inactive, {
      type: 'system/message',
      data: { message: { content: [{ type: 'text', text: '## Persona\n\nOnly the persona remains.' }] } },
    })
    assert.deepEqual(filtered, {
      checked: true,
      detected: false,
      mcp: 'unknown',
      indexed: false,
      tools: 0,
      willCall: false,
    })
  })

  check('live Host status distinguishes visible, registered, inactive, and unknown tools', () => {
    const session = {
      id: 'live-session',
      header: { cwd: indexed },
      requestHeader: () => ({ tools: [{ name: 'mcp__codegraph__codegraph_explore' }] }),
    }
    const agent = { session }
    const registeredTools = [
      'read',
      'mcp__codegraph__codegraph_explore',
      'mcp__codegraph__codegraph_node',
    ]
    let visibleTools = [
      'read',
      'mcp__codegraph__codegraph_explore',
      'mcp__codegraph__codegraph_node',
    ]
    let header = { tools: [{ name: 'mcp__codegraph__codegraph_explore' }] }
    let liveAgent = agent
    let currentDir = indexed
    let toolsAvailable = true
    const ctx = {
      get(name) {
        if (name === 'tools') {
          if (!toolsAvailable) return undefined
          return {
            schemas(scope) {
              const names = scope ? visibleTools : registeredTools
              return names.map((toolName) => ({ name: toolName }))
            },
          }
        }
        if (name === 'agents') return { get: (id) => (id === session.id ? liveAgent : undefined) }
        if (name === 'sessions') return { get: (id) => (id === session.id ? session : undefined) }
        if (name === 'workingDirectory') return { get: () => currentDir }
        return undefined
      },
    }
    session.requestHeader = () => header

    assert.deepEqual(codegraphLiveStatus(ctx, session.id), {
      version: 1,
      sessionId: session.id,
      agent: true,
      mcp: {
        serverName: 'codegraph',
        state: 'active',
        registered: true,
        visible: true,
        wire: true,
        tools: 2,
        registeredTools: 2,
      },
      indexed: true,
    })

    visibleTools = ['read']
    header = { tools: [] }
    assert.deepEqual(codegraphLiveStatus(ctx, session.id), {
      version: 1,
      sessionId: session.id,
      agent: true,
      mcp: {
        serverName: 'codegraph',
        state: 'registered',
        registered: true,
        visible: false,
        wire: false,
        tools: 0,
        registeredTools: 2,
      },
      indexed: true,
    })

    liveAgent = undefined
    header = undefined
    assert.deepEqual(codegraphLiveStatus(ctx, session.id), {
      version: 1,
      sessionId: session.id,
      agent: false,
      mcp: {
        serverName: 'codegraph',
        state: 'registered',
        registered: true,
        visible: null,
        wire: null,
        tools: null,
        registeredTools: 2,
      },
      indexed: true,
    })

    liveAgent = agent
    visibleTools = ['read']
    registeredTools.length = 0
    header = { tools: [] }
    currentDir = plain
    const inactive = codegraphLiveStatus(ctx, session.id)
    assert.equal(inactive.mcp.state, 'inactive')
    assert.equal(inactive.mcp.registered, false)
    assert.equal(inactive.mcp.visible, false)
    assert.equal(inactive.mcp.wire, false)
    assert.equal(inactive.indexed, false)

    toolsAvailable = false
    const unreadable = codegraphLiveStatus(ctx, session.id)
    assert.equal(unreadable.mcp.state, 'unknown')
    assert.equal(unreadable.mcp.registered, null)
    assert.equal(unreadable.mcp.visible, null)
    assert.equal(unreadable.mcp.tools, null)
    assert.equal(unreadable.mcp.registeredTools, null)

    assert.equal(codegraphLiveStatus(ctx, 'missing-session'), null)
  })

  await checkAsync('the live status route serves live JSON and rejects missing or cold sessions', async () => {
    const session = {
      id: 'route-session',
      header: { cwd: indexed },
      requestHeader: () => ({ tools: [{ name: 'mcp__codegraph__codegraph_explore' }] }),
    }
    const agent = { session }
    let route
    const ctx = {
      effect(fn) {
        return fn()
      },
      get(name) {
        if (name === 'tools') {
          return {
            schemas() {
              return [{ name: 'mcp__codegraph__codegraph_explore' }]
            },
          }
        }
        if (name === 'agents') return { get: (id) => (id === session.id ? agent : undefined) }
        if (name === 'sessions') return { get: (id) => (id === session.id ? session : undefined) }
        if (name === 'workingDirectory') return { get: () => indexed }
        return undefined
      },
      systemPrompt: {
        section() {
          return () => {}
        },
      },
      inject(names, callback) {
        if (names.length === 1 && names[0] === 'sessionProjections') {
          callback({
            sessionProjections: {
              register() {
                return () => {}
              },
            },
          })
          return
        }
        if (names.length === 1 && names[0] === 'connection') {
          callback({
            effect(fn) {
              return fn()
            },
            connection: {
              fetch: {
                register(definition) {
                  route = definition
                  return async () => {}
                },
              },
            },
          })
          return
        }
        assert.fail(`unexpected optional services: ${names.join(', ')}`)
      },
    }
    apply(ctx)
    assert.ok(route)

    const base = 'http://127.0.0.1:3080/api/codegraph.status'
    const missing = await route.fetch({ url: base })
    assert.equal(missing.status, 400)
    assert.equal(missing.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await missing.json(), { version: 1, error: 'missing-session-id' })

    const cold = await route.fetch({ url: `${base}?sessionId=missing-session` })
    assert.equal(cold.status, 404)
    assert.equal(cold.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await cold.json(), { version: 1, error: 'session-not-live' })

    const live = await route.fetch({ url: `${base}?sessionId=${session.id}` })
    assert.equal(live.status, 200)
    assert.equal(live.headers.get('cache-control'), 'no-store')
    const body = await live.json()
    assert.equal(body.version, 1)
    assert.equal(body.sessionId, session.id)
    assert.equal(body.agent, true)
    assert.equal(body.mcp.state, 'active')
    assert.equal(body.mcp.tools, 1)
    assert.equal(body.mcp.wire, true)
    assert.equal(body.indexed, true)
  })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

check('the manifest declares this bundle and its runtime files', () => {
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  for (const file of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'README.md', 'LICENSE']) {
    assert.ok(existsSync(join(packageDir, file)), `missing ${file}`)
  }
  for (const pattern of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md', 'LICENSE']) {
    assert.ok(manifest.files.includes(pattern), `files is missing ${pattern}`)
  }
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['.'], './index.js')
})

check('the manifest declares a Web client that waits for its UI and locale peers', () => {
  assert.equal(manifest.exports['./client'], './client.js')
  const client = manifest.dsh.client
  assert.ok(client, 'dsh.client is missing')
  assert.equal(client.platform, 'web')
  assert.equal(client.immediately, true)
  assert.ok(client.inject.includes('@deepseek-ai/dsh-client-locale'))
  assert.ok(client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
})

check('the patch inserts both rows under names the manifest owns', () => {
  const patch = readFileSync(join(packageDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id: mcp-codegraph/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-mcp-client'/)
  assert.match(patch, /id: codegraph-code-lookup-policy/)
  assert.ok(patch.includes(`name: '${manifest.name}'`))
  assert.match(patch, /serverName: codegraph/)
  assert.match(patch, /args: \['serve', '--mcp'\]/)
  assert.match(patch, /CODEGRAPH_MCP_TOOLS:/)
})

check('both locales describe the plugin and its MCP status detection', () => {
  for (const locale of ['en', 'zh']) {
    const { meta } = JSON.parse(readFileSync(join(packageDir, `locale/${locale}.json`), 'utf8'))
    assert.ok(meta.title && meta.description, `${locale} locale lacks meta text`)
    assert.match(meta.description, /MCP/)
  }
})

check('the client factory registers the composer pill and maps every status', () => {
  const source = readFileSync(join(packageDir, 'client.js'), 'utf8')
  let loaded
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useEffect() {},
    useState(value) {
      return [typeof value === 'function' ? value() : value, () => {}]
    },
  }
  runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(definition) {
          loaded = definition
        },
      },
    },
  })
  assert.ok(loaded)
  assert.equal(loaded.id, manifest.name)
  assert.ok(source.includes(`'${LIVE_STATUS_PATH}'`), 'the browser polls the Host live-status route')
  const client = loaded.factory((name) => {
    assert.equal(name, 'react')
    return fakeReact
  })
  assert.deepEqual([...client.inject], ['slots', 'locale'])

  let dictionaries
  let registration
  let injectedSlot
  const ctx = {
    effect(fn) {
      return fn()
    },
    locale: {
      register(namespace, values) {
        assert.equal(namespace, 'codegraph')
        dictionaries = values
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        injectedSlot = name
        callback()
      },
      register(options, component) {
        registration = { options, component }
        return () => {}
      },
    },
  }
  client.apply(ctx)
  assert.equal(injectedSlot, 'conversation.composer.dock')
  assert.equal(registration.options.name, 'conversation.composer.dock')
  assert.equal(registration.options.id, 'codegraph-mcp-status')
  assert.equal(registration.options.locale, 'codegraph')
  assert.ok(dictionaries.en['status.checking'])
  assert.ok(dictionaries.zh['status.checking'])
  assert.ok(dictionaries.en['status.decision.policyNotApplied'])
  assert.ok(dictionaries.zh['status.decision.policyNotApplied'])
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())

  const translate = (locale) => (key, params = {}) =>
    String(dictionaries[locale][key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))

  const textOf = (node) => {
    if (typeof node === 'string') return node
    if (!node) return ''
    return (node.children ?? []).map(textOf).join('')
  }

  const statusView = registration.component.statusView
  assert.equal(typeof statusView, 'function')
  const renderStatus = (live, policy, checking = false, locale = 'en') =>
    statusView({ live, policy, checking, t: translate(locale) })

  const appliedActive = {
    checked: true,
    detected: true,
    mcp: 'active',
    indexed: true,
    tools: 2,
    willCall: true,
  }
  const omitted = {
    checked: true,
    detected: false,
    mcp: 'unknown',
    indexed: false,
    tools: 0,
    willCall: false,
  }
  const unchecked = {
    checked: false,
    detected: false,
    mcp: 'unknown',
    indexed: false,
    tools: 0,
    willCall: false,
  }
  const liveStatus = (
    state,
    {
      agent = true,
      indexed = true,
      wire = true,
      tools = state === 'active' ? 2 : null,
      registeredTools = 2,
    } = {},
  ) => ({
    version: 1,
    sessionId: 'test-session',
    agent,
    mcp: {
      serverName: 'codegraph',
      state,
      registered: state === 'active' || state === 'registered',
      visible: state === 'active',
      wire,
      tools,
      registeredTools,
    },
    indexed,
  })

  const active = renderStatus(liveStatus('active'), appliedActive)
  assert.equal(active.key, 'active.willCall')
  assert.equal(active.label, 'CodeGraph MCP active · will call')
  assert.match(active.tooltip, /2 CodeGraph MCP tool\(s\) visible/)
  assert.match(active.tooltip, /A CodeGraph index covers this workspace/)
  assert.match(active.tooltip, /wire tool list includes CodeGraph MCP tools/)
  assert.match(active.tooltip, /steers the model to call CodeGraph first/)
  assert.equal(active.dot, 'var(--dsw-alias-state-success-primary)')

  assert.equal(
    renderStatus(liveStatus('active', { indexed: false }), { ...appliedActive, indexed: false, willCall: false }).label,
    "CodeGraph MCP active · won't call",
  )
  assert.equal(
    renderStatus(
      liveStatus('inactive', { wire: false, tools: 0, registeredTools: 0 }),
      { checked: true, detected: true, mcp: 'inactive', indexed: true, tools: 0, willCall: false },
    ).label,
    "CodeGraph MCP inactive · won't call",
  )
  assert.equal(
    renderStatus(
      liveStatus('unknown', { wire: null, tools: null, registeredTools: null }),
      { checked: true, detected: true, mcp: 'unknown', indexed: true, tools: 0, willCall: true },
    ).label,
    'CodeGraph MCP unknown · may call',
  )
  assert.equal(
    renderStatus(
      liveStatus('unknown', { wire: null, tools: null, registeredTools: null, indexed: false }),
      { checked: true, detected: true, mcp: 'unknown', indexed: false, tools: 0, willCall: false },
    ).label,
    "CodeGraph MCP unknown · won't call",
  )

  const fallback = renderStatus(null, appliedActive)
  assert.equal(fallback.key, 'active.willCall')
  assert.match(fallback.tooltip, /Live Host status is unavailable/)

  const minimal = renderStatus(liveStatus('active'), omitted)
  assert.equal(minimal.key, 'active.policyNotApplied')
  assert.equal(minimal.label, 'CodeGraph MCP active · policy not applied')
  assert.match(minimal.tooltip, /this mode filters it/)
  assert.equal(minimal.dot, 'var(--dsw-alias-state-warn-primary)')

  const paged = renderStatus(liveStatus('registered', { wire: false, tools: 0 }), omitted)
  assert.equal(paged.key, 'registered.policyNotApplied')
  assert.equal(paged.label, 'CodeGraph MCP registered · policy not applied')
  assert.match(paged.tooltip, /not visible to this agent/)

  const noAgent = renderStatus(
    liveStatus('registered', { agent: false, wire: null, tools: null }),
    omitted,
  )
  assert.match(noAgent.tooltip, /No live agent is attached to this session/)

  assert.equal(renderStatus(liveStatus('active'), unchecked).label, 'CodeGraph MCP active · prompt not checked')

  const stale = renderStatus(liveStatus('inactive', { wire: false, tools: 0 }), appliedActive)
  assert.equal(stale.key, 'inactive.stale')
  assert.equal(stale.label, 'CodeGraph MCP inactive · prompt needs refresh')
  assert.match(stale.tooltip, /computed before the current MCP or index state changed/)

  const staleTools = renderStatus(liveStatus('active', { tools: 1 }), appliedActive)
  assert.equal(staleTools.key, 'active.stale')
  assert.equal(staleTools.label, 'CodeGraph MCP active · prompt needs refresh')

  const staleIndex = renderStatus(liveStatus('active', { indexed: false }), appliedActive)
  assert.equal(staleIndex.key, 'active.stale')
  assert.equal(staleIndex.label, 'CodeGraph MCP active · prompt needs refresh')

  assert.equal(renderStatus(null, undefined, true).label, 'Checking CodeGraph MCP…')
  assert.equal(renderStatus(liveStatus('active'), appliedActive, false, 'zh').label, 'CodeGraph MCP 已激活 · 会调用')

  const initial = registration.component({
    sessionId: 'test-session',
    useProjection: (key) => {
      assert.equal(key, 'codegraphStatus')
      return undefined
    },
    t: translate('en'),
  })
  assert.equal(initial.props['data-codegraph-status'], 'checking')
  assert.equal(textOf(initial), 'Checking CodeGraph MCP…')

  const noSession = registration.component({
    sessionId: undefined,
    useProjection: () => appliedActive,
    t: translate('en'),
  })
  assert.equal(noSession.props['data-codegraph-status'], 'active.willCall')
  assert.equal(textOf(noSession), 'CodeGraph MCP active · will call')
})

check('the icon is a readable SVG within the size limit', () => {
  const icon = join(packageDir, 'icon.svg')
  assert.ok(statSync(icon).size < 256 * 1024)
  assert.match(readFileSync(icon, 'utf8'), /^<svg[\s>]/)
})

const workspaceRoot = findIndexRoot(process.cwd())
console.log(`\n${checks.length} checks passed`)
console.log(workspaceRoot ? `this directory is indexed at ${workspaceRoot}` : 'this directory has no CodeGraph index')
