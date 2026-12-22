# dsh-plugin-codegraph-index

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin bundle that makes code lookup in a DSH profile **CodeGraph-first**:

- When the session's working directory — or any directory above it — holds a CodeGraph index (`.codegraph/codegraph.db`), the model is told to call `mcp__codegraph__codegraph_explore` before reading or grepping code.
- When there is no such index, the model is told to use `read` / `grep` / `glob` / `bash` and not to call the CodeGraph tools at all.
- Independently of the index, the plugin checks on every prompt assembly whether the CodeGraph MCP tools are actually visible to that agent. Active tools are named, unavailable tools are never promised, and an indexed workspace whose MCP server is inactive is sent to the built-in tools instead.

The index and MCP decisions are made **per agent, from that agent's current working directory and tool scope, on every prompt assembly**. A session that changes directory takes effect at the next turn; each subagent decides for itself.

## What gets installed

| Row | Package | Role |
|---|---|---|
| `mcp-codegraph` | `@deepseek-ai/dsh-mcp-client` | Runs `codegraph serve --mcp` over stdio and exposes `mcp__codegraph__codegraph_{explore,node,search,callers,callees,impact,files,status}`. |
| `codegraph-code-lookup-policy` | `dsh-plugin-codegraph-index` | Registers the system-prompt section `codegraph:code-lookup-policy` at order 1050 (after the bash documentation, before `read`/`glob`/`grep`). |

CodeGraph's own MCP server instructions are still injected by the MCP client at order 3100; this bundle's section comes first and answers the one question those instructions cannot — *is the workspace I am working in indexed right now, and is the MCP server actually usable here?*

## MCP status detection

The MCP client registers a server's tools on the harness tool registry only after the connection's initial tool discovery succeeds, and removes them when reconnection gives up. On every assembly the plugin reads the registry through the agent's scope and filters tool names by `mcp__<serverName>__`:

| Status | Evidence | Prompt behavior |
|---|---|---|
| **active** | at least one `mcp__<serverName>__*` tool is visible to that agent | The index branch names the MCP server, lists only the CodeGraph tools actually present, and calls `codegraph_explore` first when it exists. If `codegraph_explore` is hidden (for example with `CODEGRAPH_MCP_TOOLS=status`), it tells the model what is available instead of naming a missing tool. |
| **inactive** | the registry answered, but none of the server's tools is visible | An indexed workspace is told the MCP server is inactive and to use `read` / `grep` / `glob` / `bash`; an unindexed workspace is told its tools cannot be called. |
| **unknown** | the tool registry could not be read (no `tools` service, older Harness, or a failed read) | The original prompt text is kept, including its "if the codegraph tools are missing…" fallback. |

Visibility is resolved in the agent's scope, so per-agent tool restrictions are respected: one agent can see the tools while another cannot. PTC mode is handled for free because the registry still knows the CodeGraph tools are visible even when the model reaches them through `run_code`; the generated SDK section describes the transport.

"Active" tracks tool registration, which is the public signal the Harness offers. During a temporary reconnect outage the MCP client keeps the last known tools listed while calls fail; the plugin cannot distinguish that outage from a healthy connection. Once reconnection is exhausted (or the plugin reloads), the tools are removed and the next assembly switches to **inactive**.

The detection is also exported for tests and other plugins: `mcpStatus(toolNames, serverName)` returns `{ state, tools }`, and `codegraphStatus({ dir, toolNames, serverName })` adds `indexRoot` and `willCallCodegraph` — the policy's instruction, not a guarantee of model behavior.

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

It checks the directory-resolution and text branches against temporary fixtures, the three MCP states (active / inactive / unknown), the per-agent wiring, plus the manifest, patch, locales, and icon. It reports whether the current directory happens to be indexed.

After installing and starting a session, the session log confirms the model-facing side:

```
zstd -dc ~/.dsh/sessions/<escaped-cwd>/session-*/session.v4.jsonl.zstd | grep -o 'Code lookup: [^"]*'
```

An indexed workspace with visible CodeGraph tools logs `Code lookup: this workspace has a CodeGraph index` together with the active MCP server and its visible tools; an indexed workspace without them logs `Code lookup: CodeGraph index found, but its MCP tools are not active`; elsewhere the `no CodeGraph index here` variant appears, and no `mcp__codegraph__*` call should follow.

## Uninstall

Remove the bundle from the Plugins page. The two rows and the `dsh.profile.bundles` entry go with it; no other profile state is touched.

## 中文说明

安装后同时按**每个会话的当前工作目录**和**每个 agent 当前可见的工具**判定：

- 有索引且 `mcp__<serverName>__*` 工具对该 agent 可见（MCP 已激活）：要求读代码前先调 `mcp__codegraph__codegraph_explore`（并显式传 `projectPath`），只列出实际存在的 codegraph 工具；若 `codegraph_explore` 不可见，会明确说明并改用其余可用工具。
- 有索引但 MCP 未激活（工具不可见）：明确告知 agent MCP 未激活，改用 `read/grep/glob/bash`，不要调用不存在的工具。
- 没有索引：无论 MCP 是否激活都改用 `read/grep/glob/bash`，不要调用 codegraph 工具。
- 无法读取工具注册表（旧版 Harness 等）：保留原有兜底提示。

"已激活"以工具注册表为准（MCP 客户端连接并完成工具发现后才注册工具）；按 agent scope 解析，因此单个 agent 的工具限制也会被尊重。索引本身由 `codegraph init` 建立，插件不会自动索引。安装后需**新开 session** 才生效。
