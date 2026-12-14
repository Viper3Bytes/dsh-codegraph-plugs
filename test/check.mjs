#!/usr/bin/env node
/**
 * Offline checks: the policy decides correctly from a directory alone, and the
 * bundle manifest, locales, patch, and icon are well formed. No Harness, no
 * CodeGraph binary, no profile state — run with `node test/check.mjs`.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, findIndexRoot, inject, policyText } from '../index.js'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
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
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))

check('the manifest declares this bundle and its runtime files', () => {
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  for (const file of ['index.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'README.md', 'LICENSE']) {
    assert.ok(existsSync(join(packageDir, file)), `missing ${file}`)
  }
  for (const pattern of ['index.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md', 'LICENSE']) {
    assert.ok(manifest.files.includes(pattern), `files is missing ${pattern}`)
  }
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['.'], './index.js')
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

check('both locales describe the plugin', () => {
  for (const locale of ['en', 'zh']) {
    const { meta } = JSON.parse(readFileSync(join(packageDir, `locale/${locale}.json`), 'utf8'))
    assert.ok(meta.title && meta.description, `${locale} locale lacks meta text`)
  }
})

check('the icon is a readable SVG within the size limit', () => {
  const icon = join(packageDir, 'icon.svg')
  assert.ok(statSync(icon).size < 256 * 1024)
  assert.match(readFileSync(icon, 'utf8'), /^<svg[\s>]/)
})

const workspaceRoot = findIndexRoot(process.cwd())
console.log(`\n${checks.length} checks passed`)
console.log(workspaceRoot ? `this directory is indexed at ${workspaceRoot}` : 'this directory has no CodeGraph index')
