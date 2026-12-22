# dsh-plugin-codegraph-index

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin bundle that makes code lookup in a DSH profile **CodeGraph-first**:

- When the session's working directory — or any directory above it — holds a CodeGraph index (`.codegraph/codegraph.db`), the model is told to call `mcp__codegraph__codegraph_explore` before reading or grepping code.
- When there is no such index, the model is told to use `read` / `grep` / `glob` / `bash` and not to call the CodeGraph tools at all.
- Independently of the index, the plugin checks on every prompt assembly whether the CodeGraph MCP tools are actually visible to that agent. Active tools are named, unavailable tools are never promised, and an indexed workspace whose MCP server is inactive is sent to the built-in tools instead.
- The Web UI shows a compact status pill below the composer. It combines a live Host probe (the MCP registry, this agent's scope, the last request header, and the workspace index) with whether the latest rendered prompt actually carried the policy, so a mode that filters the policy is not mistaken for an inactive MCP server.

The index and MCP decisions are made **per agent, from that agent's current working directory and tool scope, on every prompt assembly**. A session that changes directory takes effect at the next turn; each subagent decides for itself. The prompt section is registered globally, so an agent that already exists when this package is installed or reloaded receives it at its next assembly.

## What gets installed

| Row | Package | Role |
|---|---|---|
| `mcp-codegraph` | `@deepseek-ai/dsh-mcp-client` | Runs `codegraph serve --mcp` over stdio and exposes `mcp__codegraph__codegraph_{explore,node,search,callers,callees,impact,files,status}`. |
| `codegraph-code-lookup-policy` | `dsh-plugin-codegraph-index` | Registers the system-prompt section `codegraph:code-lookup-policy` at order 1050 (after the bash documentation, before `read`/`glob`/`grep`), publishes the `codegraphStatus` prompt-policy projection, and registers the authenticated `/api/codegraph.status` live-status route when the profile has a connection service. |

CodeGraph's own MCP server instructions are still injected by the MCP client at order 3100; this bundle's section comes first and answers the one question those instructions cannot — *is the workspace I am working in indexed right now, and is the MCP server actually usable here?*

## MCP status detection

The MCP client registers a server's tools on the harness tool registry only after the connection's initial tool discovery succeeds, and removes them when reconnection gives up. On every assembly the plugin reads the registry through the agent's scope and filters tool names by `mcp__<serverName>__`:

| Status | Evidence | Prompt behavior |
|---|---|---|
| **active** | at least one `mcp__<serverName>__*` tool is visible to that agent | The index branch names the MCP server, lists only the CodeGraph tools actually present, and calls `codegraph_explore` first when it exists. If `codegraph_explore` is hidden (for example with `CODEGRAPH_MCP_TOOLS=status`), it tells the model what is available instead of naming a missing tool. |
| **inactive** | the registry answered, but none of the server's tools is visible | An indexed workspace is told the MCP server is inactive and to use `read` / `grep` / `glob` / `bash`; an unindexed workspace is told its tools cannot be called. |
| **unknown** | the tool registry could not be read (no `tools` service, older Harness, or a failed read) | The original prompt text is kept, including its "if the codegraph tools are missing…" fallback. |

Visibility is resolved in the agent's scope, so per-agent tool restrictions are respected: one agent can see the tools while another cannot. PTC mode is handled for free because the registry still knows the CodeGraph tools are visible even when the model reaches them through `run_code`; the generated SDK section describes the transport.

These three states describe what the prompt policy can rely on, so it never promises tools the model cannot see. The Web UI's live probe is richer: it also reads the unscoped registry, so it can report `registered` when the CodeGraph server has registered tools that a mode pages or restricts out of the agent's view. The prompt policy still treats that agent as inactive because none of those tools are agent-visible; the pill adds `registered` to show that the server connected and a mode is the reason the tools are hidden. Modes that filter the prompt policy entirely are reported separately, as "policy not applied".

"Active" tracks tool registration, which is the public signal the Harness offers. During a temporary reconnect outage the MCP client keeps the last known tools listed while calls fail; the plugin cannot distinguish that outage from a healthy connection. Once reconnection is exhausted (or the plugin reloads), the tools are removed and the next assembly switches to **inactive**.

The detection is also exported for tests and other plugins: `mcpStatus(toolNames, serverName)` returns `{ state, tools }`, `codegraphStatus({ dir, toolNames, serverName })` adds `indexRoot` and `willCallCodegraph` — the policy's instruction, not a guarantee of model behavior — and `parsePolicyStatus(promptText)` extracts the status carried by one rendered prompt. For the Web UI's live view, `codegraphLiveStatus(ctx, sessionId, serverName)` reads the live services and returns the four-state MCP status, and `LIVE_STATUS_PATH` is the authenticated route path.

## Session status indicator

The package ships a Host entry (`index.js`) and a browser entry (`client.js`). The manifest declares the browser entry through `exports["./client"]`, `files`, and `dsh.client`; no extra npm dependency or build step is involved.

The Host answers two different questions.

**What did the latest prompt actually say?** Whenever the `sessionProjections` service is available, the Host registers a projection keyed `codegraphStatus`. It folds `system/message` events and parses the plugin's own `## Code lookup:` section from the latest nonempty rendered prompt. Empty system-message replacements are ignored, so an emptied later prompt node does not hide an earlier prompt that is still effective. A nonempty prompt without the section records `checked: true, detected: false`; the initial state (and a session with no nonempty prompt yet) records `checked: false`.

| Field | Meaning |
|---|---|
| `checked` | the Host has seen a nonempty rendered system prompt |
| `detected` | that prompt contained the plugin's policy section |
| `mcp` | `active`, `inactive`, or `unknown` as resolved during that prompt assembly |
| `indexed` | whether that prompt's workspace had a CodeGraph index |
| `tools` | number of visible CodeGraph MCP tools when active; otherwise `0` |
| `willCall` | whether the prompt's policy steers to CodeGraph |

**What is true right now?** When the profile has a `connection` service, the Host registers an authenticated exact route `GET /api/codegraph.status?sessionId=<id>`. It reads the live services at request time and returns:

```json
{
  "version": 1,
  "sessionId": "…",
  "agent": true,
  "mcp": {
    "serverName": "codegraph",
    "state": "registered",
    "registered": true,
    "visible": false,
    "wire": false,
    "tools": 0,
    "registeredTools": 8
  },
  "indexed": true
}
```

The route's `mcp.state` is:

| State | Evidence |
|---|---|
| **active** | at least one CodeGraph MCP tool is visible to this agent |
| **registered** | tools are registered globally, but none are visible to this agent (for example, a mode pages or restricts them) |
| **inactive** | the registry answered, but no CodeGraph tools are registered |
| **unknown** | the registry could not be read |

`mcp.registered` and `mcp.visible` are the underlying booleans (`null` when unreadable), `mcp.tools` and `mcp.registeredTools` count CodeGraph tools in the agent and global scopes, and `mcp.wire` reports whether the last request header put any CodeGraph tools on the wire (`null` when there is no header). Under PTC the wire may carry only `run_code` while the tools remain reachable through the SDK. `agent` is false when the session is live but no live agent is attached. `indexed` is resolved from the session's effective working directory. The route returns 400 for a missing `sessionId`, 404 when the session is not live, and 500 if status cannot be read; every response is `cache-control: no-store`. The connection service supplies authentication; the plugin adds no token protocol.

The browser entry subscribes to the projection with `useProjection('codegraphStatus')`, polls the route every 5 seconds while the pill is mounted, and aborts in-flight requests when the session changes or the pill unmounts. It registers the pill in the conversation composer dock (`conversation.composer.dock`). It combines the two sources:

- The base state comes from the live route when available, otherwise from the latest prompt's snapshot.
- The decision suffix comes from the latest prompt's policy, but only after comparing it with the live state. If the prompt's active tool count, MCP state, or index state no longer matches the live state, the suffix is **prompt needs refresh**; the next prompt recomputes the policy.
- If the latest prompt had no policy section but did have a rendered system prompt, the suffix is **policy not applied**. This is the Minimal / liangshen filtering case: the MCP server can be live while the mode never shows the model the policy.
- If no nonempty prompt has been observed, the suffix is **prompt not checked**.
- While the first live request is pending, the pill says **Checking CodeGraph MCP…**. If the route is unavailable (for example a cold session that is not live, or a profile without a connection service), it falls back to the latest prompt's snapshot with a tooltip saying live Host status is unavailable.

The labels (English; localized in `zh`) combine a base and a decision:

| Label | Condition |
|---|---|
| **CodeGraph MCP active · will call** | live tools visible, index present, policy applied and consistent |
| **CodeGraph MCP active · won't call** | live tools visible, no index, policy applied and consistent |
| **CodeGraph MCP registered · won't call** | tools are registered but hidden from this agent, policy applied and consistent |
| **CodeGraph MCP inactive · won't call** | no CodeGraph tools visible, policy applied and consistent |
| **CodeGraph MCP unknown · may call** | registry unreadable, index present, policy applied; the policy keeps the legacy fallback |
| **CodeGraph MCP unknown · won't call** | registry unreadable, no index, policy applied |
| **CodeGraph MCP active · policy not applied** | tools are visible but the mode filtered the policy |
| **CodeGraph MCP registered · policy not applied** | the server registered tools, the agent does not see them, and the mode filtered the policy |
| **CodeGraph MCP active · prompt not checked** | no rendered prompt has been observed yet |
| **CodeGraph MCP inactive · prompt needs refresh** | the prompt's policy was computed before the MCP/index state changed |

Hovering shows the live MCP facts, tool counts, index state, whether the last request's wire tool list carried CodeGraph tools, whether a live agent is attached, and whether the prompt policy was applied, filtered, not checked, or stale. The dot is green for **will call**, blue for a compatible active/registered state that is not steering to CodeGraph, gray for an inactive state with an applied policy, amber for unknown / may call / stale / policy not applied / prompt not checked, and neutral while checking. `willCall` and "will call" are the prompt's instruction, not observed model behavior.

Because the route needs a live session and a live agent, a cold session shows the last recorded prompt snapshot until its next request; after it becomes live, the next poll restores the live view. The projection remains useful for other plugins and as the fallback.

The browser half requires a Web UI build that provides session projections and the `conversation.composer.dock` slot; the live route additionally requires the Host `connection` service. The Host prompt policy and its projection still work without either.

DSH caches the browser manifest metadata, including the negative "no client entry" answer, until the Host process restarts. Upgrading this bundle — or adding `client.js` to an already installed bundle — therefore requires a full DSH Web Host restart; reinstalling the same package, opening a new session, or refreshing the page alone does not reread the manifest or register a new Host route. After the restart, refresh the page so the tab loads the new client graph.

## Requirements

- The `codegraph` CLI on the PATH of the process that boots the Harness (this bundle runs `codegraph serve --mcp`). If the Harness is started from an environment without it, point `command` at an absolute path in the `mcp-codegraph` row.
- An index per project: run `codegraph init` in the project. The plugin never indexes anything and never runs `codegraph init` — indexing is the user's decision.

## Install

The bundle is installed into one DSH profile's bundle stack; it needs no dependencies and no build step.

1. Open the Web UI's **Plugins** page and install a bundle from the absolute directory of this package.
2. The prompt section is global; existing sessions receive it at their next prompt. The status pill appears once the Web client loads the new browser entry, and its live view appears once the Host has registered `/api/codegraph.status`. After installing or upgrading an already-loaded bundle, restart the DSH Web Host once and refresh the page. A new session is still the simplest clean check after a fresh install.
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

It checks the directory-resolution and text branches against temporary fixtures, the prompt policy's three MCP states (active / inactive / unknown), the live Host status's visible / registered / inactive / unknown states and registry/wire/index evidence, prompt-to-status parsing including unchecked versus filtered policies, global section / projection / route wiring, the browser status mapping including policy-not-applied and stale-prompt cases, plus the manifest, patch, locales, client entry, and icon. It reports whether the current directory happens to be indexed.

After installing and starting a session, the session log confirms the model-facing side:

```
zstd -dc ~/.dsh/sessions/<escaped-cwd>/session-*/session.v4.jsonl.zstd | grep -o 'Code lookup: [^"]*'
```

An indexed workspace with visible CodeGraph tools logs `Code lookup: this workspace has a CodeGraph index` together with the active MCP server and its visible tools; an indexed workspace without them logs `Code lookup: CodeGraph index found, but its MCP tools are not active`; elsewhere the `no CodeGraph index here` variant appears, and no `mcp__codegraph__*` call should follow.

In the Web UI, the pill below the composer first says **Checking CodeGraph MCP…**, then shows the live MCP state and policy decision. Hovering shows the tool counts, index state, last-request wire evidence, and why the policy was applied, filtered, not checked, or stale. A cold session that is not live falls back to the last recorded prompt snapshot; the pill no longer waits for a prompt to appear.

## Uninstall

Remove the bundle from the Plugins page. The two rows and the `dsh.profile.bundles` entry go with it; the status pill disappears with the client entry. No other profile state is touched.

## 中文说明

安装后同时按**每个会话的当前工作目录**和**每个 agent 当前可见的工具**判定：

- 有索引且 `mcp__<serverName>__*` 工具对该 agent 可见（MCP 已激活）：要求读代码前先调 `mcp__codegraph__codegraph_explore`（并显式传 `projectPath`），只列出实际存在的 codegraph 工具；若 `codegraph_explore` 不可见，会明确说明并改用其余可用工具。
- 有索引但 MCP 未激活（工具不可见）：明确告知 agent MCP 未激活，改用 `read/grep/glob/bash`，不要调用不存在的工具。
- 没有索引：无论 MCP 是否激活都改用 `read/grep/glob/bash`，不要调用 codegraph 工具。
- 无法读取工具注册表（旧版 Harness 等）：保留原有兜底提示。

“已激活”仍以当前 agent 可见的工具为准（MCP 客户端连接并完成工具发现后才注册工具）；按 agent scope 解析，因此单个 agent 的工具限制也会被尊重。索引本身由 `codegraph init` 建立，插件不会自动索引。

Web 界面的实时探测还会读取全局工具注册表：当服务已注册工具、但当前模式将这些工具分页或限制出该 agent 的视图时，会显示 **已注册**。提示词策略仍按“当前 agent 看不到工具”处理；状态标签同时给出两者，避免把“模式过滤”误判成“MCP 未运行”。

同时，插件在会话输入框下方显示一个状态标签，合并两类证据：

1. Host 的 `codegraphStatus` prompt projection：最近一次已记录的非空系统提示词是否包含本插件策略，以及那次计算时的 `mcp` / `indexed` / `tools` / `willCall` 快照。字段为 `{ checked, detected, mcp, indexed, tools, willCall }`。
2. Host 的实时路由 `GET /api/codegraph.status?sessionId=<id>`（仅在 profile 有 `connection` 服务时注册）：每次请求读取全局工具注册表、当前 agent 工具视图、最近一次请求 header 和工作目录，返回 `{ version, sessionId, agent, mcp: { serverName, state, registered, visible, wire, tools, registeredTools }, indexed }`。实时 `mcp.state` 为 `active`（当前 agent 可见）、`registered`（全局已注册但当前 agent 不可见）、`inactive`（无 CodeGraph 工具）或 `unknown`（无法读取注册表）。路由由 `connection` 服务认证，返回 400（缺少 sessionId）、404（会话不在运行）或 500（状态不可读），所有响应 `cache-control: no-store`。`wire` 表示最近一次请求的工具列表是否包含 CodeGraph；PTC 模式下列表中可能只有 `run_code`，但工具仍通过 SDK 可访问。

浏览器端从 projection 订阅，并在标签挂载期间每 5 秒轮询实时路由；会话切换或卸载时中止请求。标签合并规则：

- 基础状态优先取实时路由，实时不可用时回退到提示词快照。
- 后缀取提示词策略，但在实时状态可用时先与实时状态比较；如果实时工具数量、MCP 或索引与提示词计算时不一致，显示 **策略待刷新**，下一次提示词会重新计算。
- 最近一次系统提示词没有策略段落（`checked: true, detected: false`）时显示 **策略未生效**。这是 Minimal、liangshen 等模式的过滤行为：MCP 可能在线，但模型没有收到策略。
- 尚未观测到非空系统提示词（`checked: false`）时显示 **提示词未检测**。
- 首次实时请求尚未返回时显示 **正在检测 CodeGraph MCP…**。如果路由不可用（例如冷会话没有实时 agent，或 profile 没有 `connection`），则回退到最近一次提示词快照，并在悬停说明实时 Host 状态不可用。

常见组合标签：

| 标签 | 条件 |
|---|---|
| **CodeGraph MCP 已激活 · 会调用** | 实时工具可见、有索引，策略生效且一致 |
| **CodeGraph MCP 已激活 · 不调用** | 实时工具可见、无索引，策略生效且一致 |
| **CodeGraph MCP 已注册 · 不调用** | 工具已注册但当前 agent 不可见，策略生效且一致 |
| **CodeGraph MCP 未激活 · 不调用** | 无 CodeGraph 工具，策略生效且一致 |
| **CodeGraph MCP 状态未知 · 可能会调用 / 不调用** | 无法读取注册表，策略生效；有索引时保留旧兜底，因此可能调用 |
| **CodeGraph MCP 已激活 / 已注册 · 策略未生效** | 实时 MCP 可用，但当前模式过滤了策略 |
| **CodeGraph MCP 已激活 · 提示词未检测** | 还没有非空系统提示词 |
| **CodeGraph MCP 未激活 · 策略待刷新** | 提示词策略计算后 MCP、工具数量或索引状态已变化 |

悬停标签会显示实时 MCP 证据、工具数量、索引状态、最近一次请求的工具列表是否包含 CodeGraph、是否存在实时 agent，以及策略是已生效、已过滤、未检测还是待刷新。标签颜色：会调用为绿色；与策略一致但不引导调用的已激活/已注册为蓝色；策略生效且未激活为灰色；未知、可能会调用、策略未生效、提示词未检测、策略待刷新为琥珀色；检测中为中性色。“会调用”是提示词指令，不是模型行为保证。

实时路由需要会话和 agent 仍在运行；冷会话会一直显示上次提示词快照，直到它再次运行后由下一次轮询恢复实时状态。projection 仍可供其他插件读取，并作为回退来源。

浏览器端还需要 Web UI 提供 session projection 和 `conversation.composer.dock` slot；实时路由还需要 Host 的 `connection` 服务。Host 的提示词策略和 projection 在缺少这两者时仍可工作。

prompt 段落已改为**全局注册**，因此插件安装或重载后，已有会话在下一次请求时即可获得策略，不必重新开会话。浏览器端入口来自 package 的 `dsh.client` manifest；DSH 会把 manifest 解析结果（包括“没有客户端入口”的否定结果）缓存到 Host 进程重启。升级本 bundle 或给已安装的 bundle 后补 `client.js` 后，必须完整重启一次 DSH Web Host 进程；重装同一个包、新建会话或只刷新页面都不会重新读取 manifest 或注册新的 Host 路由。重启后再刷新页面，让标签页加载新的客户端模块图。

其他插件也可以读取 `useProjection('codegraphStatus')` 的 `{ checked, detected, mcp, indexed, tools, willCall }`，或调用实时路由获得当前状态。
