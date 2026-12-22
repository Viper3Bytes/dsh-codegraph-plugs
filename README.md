# dsh-plugin-codegraph-index

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin bundle that makes code lookup in a DSH profile **CodeGraph-first**:

- When the session's working directory — or any directory above it — holds a CodeGraph index (`.codegraph/codegraph.db`), the model is told to call `mcp__codegraph__codegraph_explore` before reading or grepping code.
- When there is no such index, the model is told to use `read` / `grep` / `glob` / `bash` and not to call the CodeGraph tools at all.
- Independently of the index, the plugin checks on every prompt assembly whether the CodeGraph MCP tools are actually visible to that agent. Active tools are named, unavailable tools are never promised, and an indexed workspace whose MCP server is inactive is sent to the built-in tools instead.
- The session's Web UI shows a compact status pill below the composer: whether the CodeGraph MCP server is active, whether the workspace has an index, and whether the latest prompt tells the model to use CodeGraph.

The index and MCP decisions are made **per agent, from that agent's current working directory and tool scope, on every prompt assembly**. A session that changes directory takes effect at the next turn; each subagent decides for itself. The prompt section is registered globally, so an agent that already exists when this package is installed or reloaded receives it at its next assembly.

## What gets installed

| Row | Package | Role |
|---|---|---|
| `mcp-codegraph` | `@deepseek-ai/dsh-mcp-client` | Runs `codegraph serve --mcp` over stdio and exposes `mcp__codegraph__codegraph_{explore,node,search,callers,callees,impact,files,status}`. |
| `codegraph-code-lookup-policy` | `dsh-plugin-codegraph-index` | Registers the system-prompt section `codegraph:code-lookup-policy` at order 1050 (after the bash documentation, before `read`/`glob`/`grep`) and publishes the `codegraphStatus` session projection used by the Web UI. |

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

The detection is also exported for tests and other plugins: `mcpStatus(toolNames, serverName)` returns `{ state, tools }`, `codegraphStatus({ dir, toolNames, serverName })` adds `indexRoot` and `willCallCodegraph` — the policy's instruction, not a guarantee of model behavior — and `parsePolicyStatus(promptText)` extracts the status carried by one rendered prompt.

## Session status indicator

The package ships a Host entry (`index.js`) and a browser entry (`client.js`). The manifest declares the browser entry through `exports["./client"]`, `files`, and `dsh.client`; no extra npm dependency or build step is involved.

The Host registers a session projection keyed `codegraphStatus` whenever the `sessionProjections` service is available. It folds `system/message` events and parses the plugin's own `## Code lookup:` section from the latest nonempty rendered prompt. Empty system-message replacements are ignored, so an emptied later prompt node does not hide an earlier prompt that is still effective. The browser entry subscribes with `useProjection('codegraphStatus')` and registers a compact pill in the conversation composer dock (`conversation.composer.dock`).

The pill is derived from the logged prompt, not from a live filesystem or MCP poll:

| Field | Meaning |
|---|---|
| `detected` | whether the latest prompt contained the plugin's policy section |
| `mcp` | `active`, `inactive`, or `unknown` as resolved during that prompt assembly |
| `indexed` | whether that workspace had a CodeGraph index |
| `tools` | number of visible CodeGraph MCP tools when `active` and indexed; otherwise `0` |
| `willCall` | whether the policy steers to CodeGraph: an index exists and the MCP state is not `inactive` |

The UI labels (English; localized in `zh`) are:

| Label | Condition |
|---|---|
| **CodeGraph MCP active · will call** | MCP tools visible, index present |
| **CodeGraph MCP active · won't call** | MCP tools visible, no index |
| **CodeGraph MCP inactive · won't call** | no CodeGraph tools visible; the tooltip says whether an index is present |
| **CodeGraph MCP unknown · may call** | tool registry unreadable, index present; the prompt keeps the legacy CodeGraph fallback |
| **CodeGraph MCP unknown · won't call** | tool registry unreadable, no index |
| **CodeGraph MCP not checked** | the latest prompt has no policy section yet |

Hovering the pill shows the reason, the visible tool count when known, and the index state; the dot is green for active + will call, blue for active without an index, gray for inactive or not checked, and amber for unknown. `willCall` is the prompt's instruction, not observed model behavior; the unknown state is shown as "may call" because tool visibility could not be read. Other plugins can read the same collection with `useProjection('codegraphStatus')`.

Because the status comes from logged prompts, an existing session whose latest prompt predates this version shows **not checked** until its next prompt is committed; once a prompt has contained the section, the pill keeps showing that recorded result. The global prompt section means that next prompt does not require a new session, though a fresh session remains the cleanest way to verify a fresh install. The browser half is discovered from the package's `dsh.client` metadata. DSH caches that metadata, including the negative "no client entry" answer, until the Host process restarts. Adding the browser half to a bundle that was already installed therefore requires a full DSH Web Host restart: reinstalling the same package, opening a new session, or refreshing the page alone does not reread the manifest. After the restart, refresh the page so the tab loads the new client graph.

The optional browser half requires a Web UI build that provides session projections and the `conversation.composer.dock` slot. The Host prompt policy still works when those services are absent.

## Requirements

- The `codegraph` CLI on the PATH of the process that boots the Harness (this bundle runs `codegraph serve --mcp`). If the Harness is started from an environment without it, point `command` at an absolute path in the `mcp-codegraph` row.
- An index per project: run `codegraph init` in the project. The plugin never indexes anything and never runs `codegraph init` — indexing is the user's decision.

## Install

The bundle is installed into one DSH profile's bundle stack; it needs no dependencies and no build step.

1. Open the Web UI's **Plugins** page and install a bundle from the absolute directory of this package.
2. The prompt section is global; existing sessions receive it at their next prompt. A new session is still the simplest clean check after a fresh install. The status pill appears only after the Web client loads the new browser entry. If this bundle was already installed before its client half was added, restart the DSH Web Host once and refresh the page.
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

It checks the directory-resolution and text branches against temporary fixtures, the three MCP states (active / inactive / unknown), prompt-to-status parsing, the global section and projection wiring, the browser status mapping, plus the manifest, patch, locales, client entry, and icon. It reports whether the current directory happens to be indexed.

After installing and starting a session, the session log confirms the model-facing side:

```
zstd -dc ~/.dsh/sessions/<escaped-cwd>/session-*/session.v4.jsonl.zstd | grep -o 'Code lookup: [^"]*'
```

An indexed workspace with visible CodeGraph tools logs `Code lookup: this workspace has a CodeGraph index` together with the active MCP server and its visible tools; an indexed workspace without them logs `Code lookup: CodeGraph index found, but its MCP tools are not active`; elsewhere the `no CodeGraph index here` variant appears, and no `mcp__codegraph__*` call should follow.

In the Web UI, the pill below the composer should show the matching label after a prompt is committed. Hovering it should show the tool count/index explanation. The pill is not expected before the first prompt of a session; it shows **not checked** then.

## Uninstall

Remove the bundle from the Plugins page. The two rows and the `dsh.profile.bundles` entry go with it; the status pill disappears with the client entry. No other profile state is touched.

## 中文说明

安装后同时按**每个会话的当前工作目录**和**每个 agent 当前可见的工具**判定：

- 有索引且 `mcp__<serverName>__*` 工具对该 agent 可见（MCP 已激活）：要求读代码前先调 `mcp__codegraph__codegraph_explore`（并显式传 `projectPath`），只列出实际存在的 codegraph 工具；若 `codegraph_explore` 不可见，会明确说明并改用其余可用工具。
- 有索引但 MCP 未激活（工具不可见）：明确告知 agent MCP 未激活，改用 `read/grep/glob/bash`，不要调用不存在的工具。
- 没有索引：无论 MCP 是否激活都改用 `read/grep/glob/bash`，不要调用 codegraph 工具。
- 无法读取工具注册表（旧版 Harness 等）：保留原有兜底提示。

“已激活”以工具注册表为准（MCP 客户端连接并完成工具发现后才注册工具）；按 agent scope 解析，因此单个 agent 的工具限制也会被尊重。索引本身由 `codegraph init` 建立，插件不会自动索引。

同时，插件在会话输入框下方显示一个状态标签，直接读取 Host 计算出的 `codegraphStatus` projection（来自最近一次已记录的非空系统提示词，而不是浏览器里的实时文件检查）：

| 标签 | 条件 |
|---|---|
| **CodeGraph MCP 已激活 · 会调用** | MCP 工具可见且有索引 |
| **CodeGraph MCP 已激活 · 不调用** | MCP 工具可见但没有索引 |
| **CodeGraph MCP 未激活 · 不调用** | 没有可见的 CodeGraph 工具；悬停可看是否有索引 |
| **CodeGraph MCP 状态未知 · 可能会调用** | 无法读取工具注册表但工作区有索引，保留旧兜底提示 |
| **CodeGraph MCP 状态未知 · 不调用** | 无法读取工具注册表且没有索引 |
| **CodeGraph MCP 未检测** | 最近一次提示词中还没有本插件的策略段落 |

悬停标签会显示判断依据、可见工具数量（已知时）和索引状态。prompt 段落已改为**全局注册**，因此插件安装或重载后，已有会话在下一次请求时即可获得策略，不必重新开会话。浏览器端入口来自 package 的 `dsh.client` manifest；DSH 会把该 manifest 的解析结果（包括“没有客户端入口”的否定结果）缓存到 Host 进程重启。因此，给一个已安装的 bundle 后补 `client.js` 后，必须完整重启一次 DSH Web Host 进程；重装同一个包、新建会话或只刷新页面都不会重新读取 manifest。重启后再刷新页面，让标签页加载新的客户端模块图。新开 session 仍是最干净的验证方式，第一条 prompt 提交前标签会显示“未检测”。

其他插件也可以用 `useProjection('codegraphStatus')` 读取同一份状态；状态字段为 `{ detected, mcp, indexed, tools, willCall }`。
