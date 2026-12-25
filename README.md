# Dao Nebula Memory · 星云记忆

面向编码 agent 的**跨会话长期记忆系统**：独立 CLI + MCP server + 带星云图的管理页 + 闲时自动整理 + 低消耗自动记忆（OpenCode 插件）。

- **文件优先、随仓库走**：默认写入当前 git 仓库的 `.dao-nebula/`，记录是 Markdown（YAML frontmatter）+ append-only JSONL 事件日志，`index.sqlite` 只是可随时重建的检索派生品。
- **保留时序**：结论过时用 `supersede` 而不是覆盖，旧条目保留并记录失效时间；可以按时间点回放"当时有效的记忆"。
- **强去敏**：CLI / MCP / 收件箱 / 导入 / 后台整合的所有写入都经过同一个脱敏闸门，密钥、token、私密条目默认不进入检索、启动上下文和 LLM 总结。
- **闲时自动整理**：过期归档、收件箱总结、启发式去重、LLM 提案（只提议不静默覆盖）、画像刷新、索引重建。
- **星云图**：节点 = 记忆条目，边 = supersede 演变链 / 共享标签 / 同来源会话，支持力导向交互与时间回放。
- **按需调用，不绑会话**：记忆不会强制注入每次对话；由 CLI、MCP 工具、闲时任务或可选的自动记忆插件在需要时读取与写入。工具统一用 `dao_nebula_*` 命名，可与 `agentmemory` 等其他 MCP 同时启用。
- **低消耗自动记忆（OpenCode 插件）**：会话空闲/压缩/结束时用**本地规则**捕获显式约定（"记住 / 以后都 / 约定 / decided..."）并维护一条会话摘要；每次 prompt 本地召回少量相关记忆（默认预算 240 tokens、≤3 条，只有命中才注入）；整理默认 `--no-llm` 冷却触发。插件不调用 LLM，也不启动任何 Web 服务。

> 不依赖任何外部服务；唯一可选的外部依赖是任意 OpenAI 兼容的 LLM 接口（通过环境变量配置）。

---

## 快速开始

环境要求：Node.js ≥ 22.5（`node:sqlite`），pnpm。已在 macOS + Node 24.5 上验证。

```bash
git clone https://github.com/daosrc/dao-nebula-memory.git
cd dao-nebula-memory
pnpm install
pnpm build

# 在任意 git 仓库中运行（下面用别名演示；也可以全局 link，见下）
alias dn="node --disable-warning=ExperimentalWarning $PWD/packages/cli/dist/index.js"

cd /path/to/your/repo
# 无需手动初始化：首次写入（或 OpenCode 会话自动捕获）会自动创建 <repo>/.dao-nebula/
dn add "登录态改用 httpOnly cookie，有效期 7 天。" --kind decision --title "登录态存储" --tags auth,cookie --importance 4
dn search "登录态"
dn context                                # 按需查看上下文包
dn plugin install                         # 可选：启用 OpenCode 自动记忆插件（重启 OpenCode 后生效）
dn ui                                     # 按需启动并在浏览器打开星云图管理页 http://127.0.0.1:4173（不随插件/服务自动启动）
```

让 `dn` 在任意目录可用（二选一）：

```bash
pnpm --dir packages/cli link --global     # 或 npm link ./packages/cli
# 如果 pnpm 的 global bin 目录不在 PATH，可加一行 alias（把路径换成实际 clone 位置）
alias dn="node --disable-warning=ExperimentalWarning /path/to/dao-nebula-memory/packages/cli/dist/index.js"
```

首次写入会自动初始化项目库并把仓库注册到 `~/.dao-nebula/projects.json`（供 `--all` 扫描）；OpenCode 插件在会话首次空闲自动捕获时也会完成同样的初始化。全局库在首次全局作用域写入（`--scope global` / MCP `scope: "global"`）时自动创建，`dn plugin install` 与 `dn scheduler install` 也会顺带预创建全局库。只读命令在尚无记忆库时按空结果处理，不会要求先运行 `dn init`；`dn init [--global]` 仅用于提前手动预创建空库。

## 接入 MCP

```bash
dn mcp-config            # OpenCode V2 形状（默认）：mcp.servers.dao-nebula-memory
dn mcp-config --v1       # 旧版形状：mcp.dao-nebula-memory（enabled: true）
```

默认输出（纯 JSON，合并进 `opencode.json` 的 `mcp.servers`，**不要删除已有服务**）：

```json
{
  "mcp": {
    "servers": {
      "dao-nebula-memory": {
        "type": "local",
        "command": [
          "/path/to/node",
          "--disable-warning=ExperimentalWarning",
          "/path/to/dao-nebula-memory/packages/mcp/dist/index.js"
        ],
        "disabled": false
      }
    }
  }
}
```

- 服务名 `dao-nebula-memory` 独立；所有工具以 `dao_nebula_*` 命名、资源以 `dao-nebula://` 命名，**不与 agentmemory 等其他同类 MCP 的 `memory_*` 工具重名**，可同时启用；配置写在 `mcp.servers` 下与其他服务并列，不会覆盖已有条目。
- 每个工具都支持可选的 `cwd` 参数指定目标仓库/工作目录（默认取 MCP 进程 cwd，可用 `DAO_NEBULA_CWD` 覆盖）。当客户端从家目录等非仓库目录启动 MCP 时，传入目标仓库路径即可让记忆跟随该仓库的 `.dao-nebula/`；不传 `cwd` 且 cwd 是家目录时，项目库会自动落到 `~/.dao-nebula/projects/<目录名>/`，不会与全局库 `~/.dao-nebula/` 重合。
- MCP stdout 只承载 JSON-RPC，日志一律走 stderr。

工具与资源：

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| tool | `dao_nebula_context` | 按需获取的上下文包：规则层指针 + 记忆画像 + 最近交接 + 置顶/高重要度记忆（受 `budget` token 预算限制，默认 1500）；不需要时可完全不调用 |
| tool | `dao_nebula_search` | 混合检索（FTS5 trigram 候选 + 关键词/时近/重要度打分），支持 `kinds`、`asOf`、`limit`、`scope`；私密默认不返回 |
| tool | `dao_nebula_get` | 按 id 读取全文、来源、去敏摘要与演变历史 |
| tool | `dao_nebula_history` | 查看完整 supersede 链 |
| tool | `dao_nebula_add` | 写入记忆（自动去敏）；`confidence < 0.6` 默认进入 `pending_review` |
| tool | `dao_nebula_supersede` | 新结论取代旧结论，旧条目失效但保留历史 |
| tool | `dao_nebula_handoff` | 写入会话交接摘要（供之后按需加载） |
| tool | `dao_nebula_consolidate` | 运行整合（可 `ifIdle` / `useLlm:false`） |
| resource | `dao-nebula://profile` | 项目与全局记忆画像 |
| resource | `dao-nebula://recent-handoff` | 最近一条生效交接 |
| resource | `dao-nebula://config` | 当前作用域、路径、配置与 LLM 是否已配置（不含密钥） |

工作目录决定作用域：工具参数 `cwd` → 环境变量 `DAO_NEBULA_CWD` → MCP 进程 `process.cwd()`，取所在 git 仓库的 `.dao-nebula/`；`scope: "global"` 才写 `~/.dao-nebula/`。在 OpenCode 中如果 MCP 进程 cwd 不是当前项目（例如从家目录启动），调用工具时传 `cwd: "/path/to/repo"` 即可。

使用建议（**按需调用，不强制每次会话调用**；不需要把下面步骤写死到会话流程里）：

- 需要回忆项目约定、历史决策或继续之前的工作时：`dao_nebula_context`（概览）或 `dao_nebula_search` → `dao_nebula_get` / `dao_nebula_history`（细节）。
- 得到值得跨会话保留的结论时：`dao_nebula_add`；结论过时或冲突时：`dao_nebula_supersede`（不要重复 add 冲突条目）。
- 需要留下交接上下文时：`dao_nebula_handoff`。
- 整理记忆可交给闲时定时任务，或在需要时调用 `dao_nebula_consolidate` / `dn consolidate`。

## 低消耗自动记忆、整理与召回（OpenCode 插件）

插件源码在 [`packages/cli/plugins/opencode/dao-nebula-memory/`](packages/cli/plugins/opencode/dao-nebula-memory/README.md)，通过 OpenCode V2 的事件订阅与 `prompt` / `context` hook 工作；**不调用 LLM、不启动 HTTP 服务**。

```bash
dn plugin install       # 软链到 ~/.config/opencode/plugins/dao-nebula-memory + 登记 plugins + 写运行时配置
dn plugin status        # 查看是否已安装（--json 可脚本读取）
dn plugin uninstall     # 移除链接与 plugins 登记（不改动其他插件）
# 重启 OpenCode 后生效
```

| 能力 | 触发 | 开销与行为 |
| --- | --- | --- |
| 自动捕获 | 会话 `idle` / `compacted` / `deleted` | 本地规则抽取显式约定（只认"记住 / 以后都 / 约定 / 决定 / remember / from now on / we decided"等持久线索，跳过问句与普通任务指令）；同时生成/更新该会话的唯一 `episode` 摘要（同一会话再次摘要走 `supersede`，不重复堆积）。不调用 LLM；仅把最近 6 条用户消息与 5 条助手文本截断后经 stdin 交给 CLI，最终写入前统一经过脱敏闸门 |
| 自动召回 | 每次用户 prompt | 本地调用 `dn recall`（规则/子串打分，无 LLM）；**只有命中**才在下一个 system context 注入一小段，默认 `budget=240` tokens、最多 3 条，并排除本会话已注入过的 id；没有命中时零注入 |
| 自动整理 | 捕获有变化后，默认冷却 5 分钟 | `dn consolidate --no-llm --quiet --scope project`：TTL 归档、启发式去重提案、画像/索引刷新；**不调用 LLM** |
| 闲时整理 | 由 `dn scheduler install` 的 LaunchAgent 负责 | 每 15 分钟检查、空闲超过 10 分钟才运行；配置了 LLM 时才在记录集合变化后发提案（只提议不自动应用） |
| 管理页 | **不自动启动** | 仅在终端执行 `dn ui` 时临时启动本地服务；`Ctrl+C` 即停止 |

手动触发等价命令：

```bash
# 捕获（JSON：sessionId / title / messages，角色为 user|assistant）
echo '{"sessionId":"ses_demo","title":"登录态改造","messages":[{"role":"user","text":"记住：登录态统一用 httpOnly cookie。"},{"role":"assistant","text":"已改为 httpOnly cookie，并补充了相关测试。"}]}' | dn capture --stdin --json

# 召回（本地关键词/2-3gram 打分；无命中输出空，--json 返回 {text,ids,tokens,budget,hits}）
dn recall "之前登录态用什么方案" --budget 240
dn recall "之前登录态用什么方案" --json
```

可调环境变量（作用于插件进程或 OpenCode 启动环境）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DAO_NEBULA_AUTO_CAPTURE` | `1` | 设为 `0` 关闭自动捕获（仍可手动 `dn capture`） |
| `DAO_NEBULA_AUTO_RECALL` | `1` | 设为 `0` 关闭自动召回（MCP/CLI 按需检索不受影响） |
| `DAO_NEBULA_RECALL_BUDGET` | `240` | 单次自动召回注入的最大 token 预算（最小 60） |
| `DAO_NEBULA_RECALL_LIMIT` | `3` | 单次自动召回最多条数（1–10） |
| `DAO_NEBULA_AUTO_CONSOLIDATE_MINUTES` | `5` | 插件触发 `--no-llm` 本地整理的冷却分钟数 |

## 管理页（星云图）

管理页**默认不启动**，也不会随插件、MCP server 或闲时任务运行；只有执行 `dn ui` 时才临时启动本地 HTTP 服务（仅监听 `127.0.0.1`），`Ctrl+C` 即停止并释放端口。

```bash
dn ui                 # 启动并默认打开浏览器 http://127.0.0.1:4173（只监听 127.0.0.1，端口冲突自动顺延）
dn ui --port 8080
dn ui --no-open       # 只打印链接，不自动打开浏览器
dn ui --global        # 只看全局库
```

默认视图与跨项目浏览：

- **默认跟启动目录走**：在某个项目目录执行 `dn ui`，默认浏览该项目的记忆；如果当前项目还没有记忆（未创建或 0 条），默认回落到全局库。
- **任意位置可查其他项目**：页面顶部的记忆库下拉会列出当前项目、`~/.dao-nebula/projects.json` 中已登记且存在的其他项目、全局库，以及“全部记忆库”聚合视图；不管从哪个目录启动 `dn ui` 都可以直接切换查看其他项目的记忆。

零前端构建：`node:http` 本地服务 + `packages/web/public/` 原生静态资源 + Canvas 力导向图。

- **星云图**：节点大小 = 重要度，颜色 = 类型（fact/decision/preference/constraint/pitfall/procedure/handoff/episode/note），置顶节点有金色外环，待审核节点是琥珀色脉冲虚线环；粉色发光边 = supersede 演变链，灰色边 = 共享标签（标签星团），蓝色虚线 = 同来源会话（会话轨迹）。私密条目标题掩码为 `🔒 私密条目`，默认隐藏。
- **交互**：滚轮缩放、拖拽空白平移、拖动节点、双击复位；悬停提示；顶部搜索框高亮匹配并压暗其余节点；点击节点打开右侧详情（全文、元数据、去敏统计、演变历史、批准/拒绝/置顶/归档/复制 ID）；点击标签或会话星团查看关联条目。
- **时间回放**：底部时间滑块按 `created_at` / `valid_from` / `valid_to` 还原任意时间点"当时有效"的记忆。
- **记忆列表**：搜索 / 类型 / 状态筛选，展开全文，直接执行通过、拒绝、置顶、归档。
- **待审核**：整合提案（merge / supersede / add / archive，展示 payload 与原因）与低置信待审记忆，一键批准应用或拒绝。
- **整合记录**：各库 journal 事件流（add / supersede / archive / approve / pin / proposal_apply / import …）。
- **整合按钮**：调用与 `dn consolidate` 相同的逻辑并提示结果。

管理页 API（均为 JSON，仅本机）：

```
GET  /api/overview                        # 工作区、defaultStore 与 catalog（当前项目 / 其他已登记项目 / 全局库）
GET  /api/graph?store=project|global|all|project:<dir>
GET  /api/records?query=&kind=&status=&store=&includePrivate=1&limit=
GET  /api/records/:id                     # 记录 + 历史链（自动在所有已知记忆库中查找）
GET  /api/records/:id/history
POST /api/records/:id/action              # {action: approve|reject|archive|pin|unpin}
GET  /api/proposals?store=
POST /api/proposals/:id/action            # {action: approve|reject, reason?}
POST /api/consolidate?store=              # 立即整合所选记忆库
GET  /api/journal?store=&limit=
```

旧参数 `scope=project|global|all` 仍兼容；`store=project` 指当前项目库，`store=global` 指全局库，其他已登记项目使用 `store=project:<repo>/.dao-nebula`（值经过 URL 编码）。

## CLI 命令速查

```
dn init [--global]                        # 可选：手动预创建记忆库（首次写入自动创建）
dn add <text...> [--kind K] [--title T] [--tags a,b] [--importance 1-5] [--confidence 0-1]
       [--pinned] [--scope project|global] [--source session:<id>|commit:<sha>|url:...]
       [--sensitivity internal|public|private] [--expires-at ISO] [--json]
dn search <query...> [--kind k1,k2] [--as-of ISO] [--limit 8] [--include-private] [--scope all|project|global] [--json]
dn get <id> [--json]
dn history <id> [--json]
dn supersede <id> <text...> [--reason R] [--title T] [--kind K] [--tags a,b] [--importance N]   # 未给出的字段继承旧条目
dn archive <id> [--reason R]
dn approve <id> / dn reject <id> / dn pin <id> / dn unpin <id>
dn handoff [text...] [--auto] [--stdin] [--title T] [--tags a,b]
dn context [--budget 1500] [--scope all|project|global] [--json]
dn ingest [text...] [--stdin]             # 原始工作记录送入收件箱（先脱敏再落盘，保留去敏计数）
dn capture [--stdin] [--global] [--json]  # 从会话 JSON 捕获显式约定与会话摘要（纯本地规则，无 LLM）
dn recall <query...> [--budget 240] [--limit 3] [--exclude id,id] [--json]  # 本地召回少量相关记忆
dn plugin install|uninstall|status [--force]  # 管理 OpenCode 自动记忆插件（不启动管理页）
dn consolidate [--if-idle] [--all] [--no-llm] [--idle-minutes N] [--quiet] [--json]
dn review list [--json] / dn review approve <id> / dn review reject <id>
dn export -o <dir> [--scope ...]          # 标准交换包 manifest.json + records.jsonl + journal.jsonl
dn import <dir> [--mode merge|replace] [--global]
dn redact check <text...> [--stdin]       # 只输出命中类型计数与脱敏预览
dn profile [--scope all|project|global]   # 查看记忆画像（profile.md 派生视图）
dn config [set idleMinutes 10 | autoArchiveDays N]
dn status [--json]
dn ui [--port 4173] [--no-open] [--global]  # 默认打开浏览器链接；--no-open 只打印地址
dn mcp-config [--quiet]
dn scheduler install [--interval 15] [--idle 10] / uninstall / status
```

文本类参数也支持从管道读取（`... | dn add --stdin`、`dn ingest --stdin`）。

## 存储布局与数据模型

每个记忆库（`<repo>/.dao-nebula/` 或 `~/.dao-nebula/`）：

```
.dao-nebula/
├── manifest.json         # schema 版本、名称、类型（project/global）、创建时间
├── .gitignore            # index.sqlite*、cache/、*.lock、inbox/processed/
├── records/<id>.md       # 规范事实源：YAML frontmatter + Markdown 正文
├── journal/YYYY-MM.jsonl # append-only 事件日志（add/supersede/archive/approve/...）
├── proposals/            # 待审核提案（merge / supersede / add / archive）
├── inbox/                # 收件箱原始记录（已先脱敏；processed/ 存放处理后的归档）
├── cache/                # last-activity、LLM 去重 key 等派生物（忽略提交）
├── profile.md            # 确定性派生画像（可由任意时刻重建）
└── index.sqlite          # FTS5 检索索引（派生，可重建）
```

全局目录 `~/.dao-nebula/` 额外包含 `config.json`（`idleMinutes`、`autoArchiveDays`）和 `projects.json`（已注册仓库列表，用于 `--all`）。

记录 schema（`records/<id>.md` frontmatter）：

| 字段 | 说明 |
| --- | --- |
| `id` | `mem_<ULID 风格>`，全局唯一 |
| `schema` | 当前为 `1` |
| `kind` | `fact \| preference \| decision \| constraint \| pitfall \| procedure \| handoff \| episode \| note` |
| `scope` | `project:<name>` 或 `global` |
| `status` | `active \| superseded \| pending_review \| archived` |
| `title` | 一句话标题（未给出时取正文首行/前 80 字） |
| `tags` | 规范化标签数组 |
| `created_at` / `updated_at` | ISO 时间 |
| `valid_from` / `valid_to` | 生效区间；被取代或归档时写入 `valid_to` |
| `supersedes` | 本条目取代的旧 id 列表 |
| `superseded_by` | 指向新条目的指针 |
| `confidence` | 0–1，默认 0.8；MCP/CLI 写入 < 0.6 时进入待审核 |
| `importance` | 1–5，默认 3 |
| `pinned` | 是否置顶（启动上下文优先展示） |
| `source` | `{type, ref?}`，如 `session:ses_xxx`、`commit:<sha>`、`human:cli`、`agent:mcp`、`inbox`、`consolidation` |
| `expires_at` | 可选 TTL，过期后整合时自动归档 |
| `sensitivity` | `public \| internal \| private`；`private` 默认不参与检索/启动上下文/LLM 总结，星云图掩码 |
| `redaction` | `{redacted, findings: {kind: count}}`，只记类别与计数，不记原文 |

## 生命周期与整合

- **add**：写入 → 脱敏 → 落盘 → journal `add` → 刷新索引。自动初始化项目库并注册仓库。
- **supersede**：新建记录并写入 `supersedes`，旧记录 `status=superseded`、写 `superseded_by`/`valid_to`，并不物理删除；`dn history <id>` 或 `dao_nebula_history` 查看链。对已被替代的条目再次 supersede 会报错，应针对最新条目操作。
- **archive / approve / reject / pin**：归档、通过待审、拒绝待审（移除记录并记 journal）、置顶。
- **search**：FTS5 trigram 取候选（查询不足 3 字符时回退子串扫描），结合关键词覆盖、时近性、重要度、置顶与置信度加权；`--as-of` 返回该时间点有效的记忆；默认只看 `active` 且排除 `private`。
- **consolidate**（手动 `dn consolidate`、管理页按钮或 `dao_nebula_consolidate`）：
  1. 结构性：`expires_at` 已过的 active 记录自动归档。
  2. 收件箱：`inbox/*.{md,txt,json}` 经脱敏后，若配置了 LLM 则提取 0–5 条 `pending_review` 候选；否则（或 LLM 失败）把收件箱内容存为一条 `pending_review` 的 `episode`。处理后移入 `inbox/processed/`。
  3. 启发式去重：同类型同标题或正文完全相同的 active 记录 → `merge` 提案（保留置顶/高重要度/高置信/较新的一条）。已排队的相同提案不重复生成。
  4. LLM 提案（仅当配置了 LLM 且 active 记录集合自上次后发生变化，或 `DAO_NEBULA_LLM_FORCE=1`）：只允许引用输入中存在的 id，输出 `merge / supersede / add / archive` 提案写入 `proposals/`。
  5. 刷新 `profile.md` 与索引。
- **提案审核**：`dn review list` / `dn review approve <id>` / `dn review reject <id>`，或管理页"待审核"页。**LLM 与启发式整合永远不静默覆盖事实**；命题被应用后才写 journal（`proposal_apply`）并更新画像。
- **--if-idle**：依据 `<store>/cache/last-activity` 的 epoch 毫秒时间戳与 `idleMinutes`（默认 10）判断，未空闲则跳过该库；`--all` 扫描 `~/.dao-nebula/projects.json` 注册的所有仓库以及当前库/全局库。
- **handoff --auto**：汇总自上次交接以来的变更、待审核数量和下一步建议，写入 `kind=handoff` 记录并刷新画像。
- **自动捕获（`dn capture` / OpenCode 插件）**：仅从用户消息中抽取带持久线索的显式约定（`fact/constraint/preference/decision/pitfall/procedure`，标签 `auto`），按 `kind+标题` 与脱敏后正文去重后写入 `active`；同一会话维护一条 `episode` 摘要（`source.ref=<sessionId>#digest`），后续摘要通过 `supersede` 更新。所有自动写入仍经过同一脱敏闸门。
- **自动召回（`dn recall`）**：对 active 且非 `private` 的记录按 prompt 的英文词 + 中文 2/3-gram 打分（标题/标签/正文加权、重要度与置顶加权、时近衰减），超过阈值后按 token 预算输出最多 3 条；不调用 LLM，不写任何记录。

## 去敏闸门

统一实现于 `packages/core/src/redact.ts`，规则（`strict` 模式）：

| 类别 | 示例 | 替换 |
| --- | --- | --- |
| `private_key` | `-----BEGIN RSA PRIVATE KEY-----...` 块 | `⟨redacted:private_key⟩` |
| `jwt` | `eyJ...eyJ...sig` 三段式 | `⟨redacted:jwt⟩` |
| `token` | `sk-…`、`ghp_…`、`gho_…`、`github_pat_…`、`AKIA…`、`glpat-…`、`xoxb-…/xoxp-…`、`AIza…`、`npm_…`、`pypi-…`、`hf_…`、`sk_live_…` 等常见前缀 | `⟨redacted:token⟩` |
| `authorization` | `Authorization: Bearer <长串>` / `Basic <长串>` | 保留方案名，替换为 `⟨redacted:authorization⟩` |
| `url_credentials` | `postgres://user:pass@host/...` | 凭据部分替换为 `⟨redacted:url_credentials⟩` |
| `credential` | `password=…`、`secret: …`、`API_KEY=…`、`access_token=…` 等带敏感键名的赋值（含 `-`/`_` 与引号形式） | 保留键名，值替换为 `⟨redacted:credential⟩` |
| `high_entropy` | 足够长、大小写字母+数字混合且熵高、非路径/哈希/ID 形式的独立字符串 | `⟨redacted:high_entropy⟩` |

不误伤：普通中文与代码（`token = remember_token`、`const token: string = ...`）、git SHA、`mem_…` / `ses_…` id、文件路径、URL 路径、日期。测试覆盖于 `packages/core/test/redact.test.ts`。

所有写入路径都在写入前调用同一闸门：`createRecord`（CLI/ MCP / supersede / 提案应用）、`importBundle`（导入时再次全量脱敏并把新发现合并进 `redaction.findings`）、`ingest`（先脱敏再写收件箱，收件箱里保存的是已脱敏文本 + 计数 JSON）、整合器处理收件箱时再脱敏一次并合并计数、`handoff --auto`。**原始敏感文本不会落盘**。

`sensitivity: "private"` 是额外的访问控制维度：检索默认排除（`--include-private` / `includePrivate` 显式打开）、启动上下文排除、LLM 提示排除、星云图标题掩码且默认隐藏、导出包仍包含但可被目标端重新脱敏。

## 闲时自动整理（macOS LaunchAgent）

```bash
dn scheduler status
dn scheduler install --interval 15 --idle 10   # 写 ~/Library/LaunchAgents/com.dao-nebula.memory.plist 并 bootstrap 到 launchd
dn scheduler uninstall
```

- 定时任务每 `--interval` 分钟（默认 15）执行：`dn consolidate --all --if-idle --quiet`。
- 只有距 `cache/last-activity` 超过 `idleMinutes`（默认 10，`dn config set idleMinutes N`）的记忆库才会真正运行；最近有写入的仓库自动跳过。
- 日志：`~/.dao-nebula/scheduler.out.log` / `scheduler.err.log`。
- 非 macOS 请用 cron 自行定时运行同一命令。
- 未执行安装前不会修改任何系统计划任务。
- 安装 OpenCode 插件后，插件在会话空闲捕获到新内容时会按冷却时间额外触发一次 `dn consolidate --no-llm --quiet --scope project`（纯本地整理，不启动管理页）。

## LLM 配置（可选）

只读环境变量，不读取也不写入任何配置文件：

```bash
export DAO_NEBULA_LLM_BASE_URL="https://api.example.com/v1"   # OpenAI 兼容的 base URL
export DAO_NEBULA_LLM_API_KEY="..."                          # 仅从环境变量读取；绝不打印或落盘
export DAO_NEBULA_LLM_MODEL="your-model"
export DAO_NEBULA_LLM_FORCE=1                                # 可选：忽略缓存强制重跑 LLM 提案
```

- 未配置时所有功能正常工作，只是整合退化为结构化 + 启发式整理（收件箱 → pending episode）。
- 配置后：收件箱提取与整合提案会调用 `chatJson`（JSON 输出，OpenAI 兼容 `/chat/completions`）。发送前只包含 `active` 且非 `private` 的已脱敏记录。
- LLM 失败不会阻塞整合，错误写入报告的 `errors` 字段。

## 交换包迁移

```bash
dn export -o ./dao-nebula-bundle              # manifest.json + records.jsonl + journal.jsonl
dn import ./dao-nebula-bundle --mode merge    # 合并：同 id 仅当更新更晚才覆盖
dn import ./dao-nebula-bundle --mode replace  # 清空目标库记录后导入
```

- 导入前校验 `manifest.kind` 与 `schema_version`（高于当前版本会拒绝）。
- 每条导入记录都会再次经过脱敏闸门，并保留/合并 `redaction.findings`。
- `merge` 模式按 `updated_at` 决定是否覆盖；相同则跳过。
- `--global` 可导入到全局库。

## 隐私说明

- 默认只监听 `127.0.0.1`；管理页无鉴权，请勿暴露到公网。
- `.dao-nebula/` 默认随 git 提交（记录与 journal 可团队共享）；`index.sqlite*`、`cache/`、`*.lock`、`inbox/processed/` 已在 `.dao-nebula/.gitignore` 中忽略。**私密记录也会提交到 git**（以 `sensitivity: private` 标记 + 掩码展示，正文仍随仓库走）；若需要完全不入库，请使用全局库存放私密内容或自行加密/忽略。
- 不存储任何 API key；`DAO_NEBULA_LLM_API_KEY` 只在进程环境变量中存在。
- 收件箱文件在落盘前已脱敏；`redaction.findings` 只保存类别计数。
- OpenCode 自动记忆插件仅在内存里保留最近几条消息文本用于会话摘要，通过 stdin 交给本地 CLI；写入前统一脱敏，插件自身不调用 LLM、不发送网络请求、不启动 Web 服务。

## 开发与测试

```bash
pnpm install          # 首次如遇到 esbuild build script 提示：pnpm approve-builds（tsx 需要）或直接忽略
pnpm build            # core → mcp / web → cli（按依赖拓扑）
pnpm test             # core 单元测试（node:test + tsx）
```

包结构：

```
packages/
├── core/    # 类型、脱敏、存储、检索(FTS5)、记录操作、整合/画像、LLM、交换包、图数据、自动捕获/召回
├── cli/     # dn 命令行（含 capture/recall/plugin、scheduler 管理；plugins/ 为 OpenCode 插件）
├── mcp/     # dn-mcp：stdio MCP server（@modelcontextprotocol/server v2 + zod v4）
└── web/     # 本地 HTTP 服务 + public/ 静态前端（星云图 Canvas 力导向）
```

设计细节与更多实现说明见 [`docs/architecture.md`](docs/architecture.md)。

## 已知限制

- macOS 以外平台 `dn scheduler install` 会报错并提示使用 cron。
- 星云图与列表一次最多读取 500 条记录（`/api/records?limit=`），超出部分需依赖搜索/过滤；面向单仓库/个人级规模设计。
- 关键词检索基于本地 FTS5 + 打分；中文长词召回依赖 trigram/子串，自动召回（`dn recall`）使用英文词 + 中文 2/3-gram 打分，跨词语义召回不在范围内。
- 自动捕获是保守的规则抽取：只捕获带显式持久线索的语句，不能理解隐含约定；需要精确写入/补全时仍可用 `dn add` 或 MCP 的 `dao_nebula_add`（或配置 LLM 让闲时整合生成待审提案）。
- OpenCode 插件只针对 OpenCode V2 的插件 API；其他客户端可通过 `dn capture` / `dn recall` 自行接入。
- `dn approve/reject` 直接作用于记录；审核提案请用 `dn review approve|reject <id>`。

## 参与贡献

欢迎 issue 和 PR：请先阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md)，并确保 `pnpm build && pnpm test` 通过。

## 许可证

[MIT](LICENSE)

