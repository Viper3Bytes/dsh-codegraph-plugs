#!/usr/bin/env node
/**
 * Offline checks: the policy decides correctly from a directory alone, the
 * prompt and projection parser agree, the client status mapping is wired, and
 * the bundle manifest, locales, patch, and icon are well formed. No Harness,
 * no CodeGraph binary, no profile state — run with `node test/check.mjs`.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import {
  apply,
  codegraphStatus,
  findIndexRoot,
  inject,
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
      detected: true,
      mcp: 'active',
      indexed: true,
      tools: 2,
      willCall: true,
    })

    assert.deepEqual(parsePolicyStatus(policyText({ dir: nested, root: indexed, toolNames: [] })), {
      detected: true,
      mcp: 'inactive',
      indexed: true,
      tools: 0,
      willCall: false,
    })

    assert.deepEqual(parsePolicyStatus(policyText({ dir: nested, root: indexed })), {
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
      { detected: true, mcp: 'active', indexed: false, tools: 0, willCall: false },
    )
    assert.deepEqual(parsePolicyStatus(policyText({ dir: plain, root: null, toolNames: [] })), {
      detected: true,
      mcp: 'inactive',
      indexed: false,
      tools: 0,
      willCall: false,
    })
    assert.deepEqual(parsePolicyStatus(policyText({ dir: plain, root: null })), {
      detected: true,
      mcp: 'unknown',
      indexed: false,
      tools: 0,
      willCall: false,
    })
  })

  check('the prompt parser ignores prompts without the policy section', () => {
    const notDetected = { detected: false, mcp: 'unknown', indexed: false, tools: 0, willCall: false }
    assert.deepEqual(parsePolicyStatus(''), notDetected)
    assert.deepEqual(parsePolicyStatus(null), notDetected)
    assert.deepEqual(parsePolicyStatus('## Other\n\nThe CodeGraph MCP server is active for this session.'), notDetected)
  })

  check('apply registers one global section and the Host status projection', () => {
    const effects = []
    let section
    let projection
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
        assert.deepEqual(names, ['sessionProjections'])
        callback({
          sessionProjections: {
            register(definition) {
              projection = definition
              return () => {}
            },
          },
        })
      },
    }

    apply(ctx, { serverName: 'codegraph' })
    assert.ok(section)
    assert.equal(section.name, 'codegraph:code-lookup-policy')
    assert.equal(section.interpolate, false)
    assert.equal(typeof section.text, 'function')
    assert.ok(projection)
    assert.equal(projection.key, 'codegraphStatus')
    assert.equal(projection.stateVersion, 1)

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
      inject(_names, callback) {
        callback({
          sessionProjections: {
            register(definition) {
              projection = definition
              return () => {}
            },
          },
        })
      },
    }
    apply(ctx)
    assert.ok(projection)

    const agent = {
      session: { id: 'test-agent', header: { cwd: indexed } },
      visibleTools: ['mcp__codegraph__codegraph_explore', 'mcp__codegraph__codegraph_node'],
    }
    const initial = projection.init()
    assert.deepEqual(initial, { detected: false, mcp: 'unknown', indexed: false, tools: 0, willCall: false })
    assert.equal(projection.wire.viewSchema.parse(initial), initial)
    assert.throws(() => projection.stateSchema.parse({ detected: 'yes' }), /invalid CodeGraph status projection/)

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
      detected: true,
      mcp: 'inactive',
      indexed: true,
      tools: 0,
      willCall: false,
    })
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
  assert.ok(dictionaries.en['status.notDetected'])
  assert.ok(dictionaries.zh['status.notDetected'])
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())

  const translate = (locale) => (key, params = {}) =>
    String(dictionaries[locale][key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))

  const textOf = (node) => {
    if (typeof node === 'string') return node
    if (!node) return ''
    return (node.children ?? []).map(textOf).join('')
  }

  const render = (status, locale = 'en') => registration.component({
    useProjection: (key) => {
      assert.equal(key, 'codegraphStatus')
      return status
    },
    t: translate(locale),
  })

  const active = render({ detected: true, mcp: 'active', indexed: true, tools: 2, willCall: true })
  assert.equal(active.props['data-codegraph-status'], 'active.willCall')
  assert.match(active.props.title, /2 visible CodeGraph MCP tools/)
  assert.equal(textOf(active), 'CodeGraph MCP active · will call')

  assert.equal(
    textOf(render({ detected: true, mcp: 'active', indexed: false, tools: 0, willCall: false })),
    "CodeGraph MCP active · won't call",
  )
  assert.equal(
    textOf(render({ detected: true, mcp: 'inactive', indexed: true, tools: 0, willCall: false })),
    "CodeGraph MCP inactive · won't call",
  )
  assert.equal(
    textOf(render({ detected: true, mcp: 'unknown', indexed: true, tools: 0, willCall: true })),
    'CodeGraph MCP unknown · may call',
  )
  assert.equal(
    textOf(render({ detected: true, mcp: 'unknown', indexed: false, tools: 0, willCall: false })),
    "CodeGraph MCP unknown · won't call",
  )
  assert.equal(textOf(render(undefined)), 'CodeGraph MCP not checked')
  assert.equal(
    textOf(render({ detected: true, mcp: 'active', indexed: true, tools: 1, willCall: true }, 'zh')),
    'CodeGraph MCP 已激活 · 会调用',
  )
})

check('the icon is a readable SVG within the size limit', () => {
  const icon = join(packageDir, 'icon.svg')
  assert.ok(statSync(icon).size < 256 * 1024)
  assert.match(readFileSync(icon, 'utf8'), /^<svg[\s>]/)
})

const workspaceRoot = findIndexRoot(process.cwd())
console.log(`\n${checks.length} checks passed`)
console.log(workspaceRoot ? `this directory is indexed at ${workspaceRoot}` : 'this directory has no CodeGraph index')
