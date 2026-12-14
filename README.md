# dsh-plugin-codegraph-index

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin bundle that makes code lookup in a DSH profile **CodeGraph-first**:

- When the session's working directory — or any directory above it — holds a CodeGraph index (`.codegraph/codegraph.db`), the model is told to call `mcp__codegraph__codegraph_explore` before reading or grepping code.
- When there is no such index, the model is told to use `read` / `grep` / `glob` / `bash` and not to call the CodeGraph tools at all.

The decision is made **per agent, from that agent's current working directory, on every prompt assembly**. A session that changes directory takes effect at the next turn; each subagent decides for itself.

## What gets installed

| Row | Package | Role |
|---|---|---|
| `mcp-codegraph` | `@deepseek-ai/dsh-mcp-client` | Runs `codegraph serve --mcp` over stdio and exposes `mcp__codegraph__codegraph_{explore,node,search,callers,callees,impact,files,status}`. |
| `codegraph-code-lookup-policy` | `dsh-plugin-codegraph-index` | Registers the system-prompt section `codegraph:code-lookup-policy` at order 1050 (after the bash documentation, before `read`/`glob`/`grep`). |

CodeGraph's own MCP server instructions are still injected by the MCP client at order 3100; this bundle's section comes first and answers the one question those instructions cannot — *is the workspace I am working in indexed right now?*

## Requirements

- The `codegraph` CLI on the PATH of the process that boots the Harness (this bundle runs `codegraph serve --mcp`). If the Harness is started from an environment without it, point `command` at an absolute path in the `mcp-codegraph` row.
- An index per project: run `codegraph init` in the project. The plugin never indexes anything and never runs `codegraph init` — indexing is the user's decision.

## Install

The bundle is installed into one DSH profile's bundle stack; it needs no dependencies and no build step.

1. Open the Web UI's **Plugins** page and install a bundle from the absolute directory of this package.
2. Start a **new session** — the model-facing tool set is fixed when a session starts.
3. Confirm the composition: `dsh --profile <name> --dump-config | grep -A 12 mcp-codegraph`.

If your deployment exposes the `plugin_manager` tool (Creator mode or an explicitly enabled `tool-plugin-manager` row), installing the same absolute directory through it is equivalent.

Profiles whose `tool-plugin-manager` row is disabled everywhere (the shipped `web` profile is one) can only be installed from the Plugins page.

## Configure

Both knobs live on the `codegraph-code-lookup-policy` row and are read from the row's `config`; the plugin declares no schema, so anything you leave out uses the default shown here:

```yaml
- id: codegraph-code-lookup-policy
  name: 'dsh-plugin-codegraph-index'
  config:
    serverName: codegraph   # must match the MCP row's serverName; becomes mcp__<serverName>__…
    sectionOrder: 1050      # prompt section order; TOOL_BASH=1000, TOOL_READ=1100
```

The MCP row carries the transport settings: `command`, `args`, `env`, `toolCallTimeoutMs`. To narrow the tool surface to `codegraph_explore` alone (CodeGraph's own default), replace `CODEGRAPH_MCP_TOOLS` with `explore`.

## Verify

Offline, no Harness and no index required:

```
node test/check.mjs
```

It checks the directory-resolution and text branches against temporary fixtures, plus the manifest, patch, locales, and icon. It reports whether the current directory happens to be indexed.

After installing and starting a session, the session log confirms the model-facing side:

```
zstd -dc ~/.dsh/sessions/<escaped-cwd>/session-*/session.v4.jsonl.zstd | grep -o 'Code lookup: [^"]*'
```

An indexed workspace logs `Code lookup: this workspace has a CodeGraph index`; elsewhere the `no CodeGraph index here` variant appears, and no `mcp__codegraph__*` call should follow.

## Uninstall

Remove the bundle from the Plugins page. The two rows and the `dsh.profile.bundles` entry go with it; no other profile state is touched.

## 中文说明

安装后按**每个会话的当前工作目录**判定：目录及其任一级父目录存在 `.codegraph/codegraph.db` 时，模型被要求在读代码前先调 `mcp__codegraph__codegraph_explore`（并显式传 `projectPath`）；没有索引时明确要求改用 `read/grep/glob/bash`、不要调用 codegraph 工具。索引本身由 `codegraph init` 建立，插件不会自动索引。安装后需**新开 session** 才生效。
