# Dao Nebula Memory 架构说明

## 1. 设计原则

1. **文件是事实源，数据库只是派生品**。规范数据是 `.dao-nebula/records/<id>.md`（YAML frontmatter + Markdown）与 `journal/YYYY-MM.jsonl`（append-only 事件日志）。删除 `index.sqlite` 与 `cache/` 不丢任何记忆，下一次整合/检索会重建。
2. **append-only + supersede**。纠错不是物理覆盖，而是写入新记录并让旧记录 `status=superseded`、`superseded_by=<new>`、`valid_to=<ts>`。这样既保留决策演变（星云图的粉色演变链），也能回答"某个时间点当时有效的结论是什么"。
3. **单一脱敏闸门**。所有进入存储的文本（记录标题/正文/标签、收件箱、交换包导入、提案应用）都经过 `redactFields` / `redactText`；审计信息只有类别计数。
4. **安全自动处理、例外人工确认**。整合默认 `autoApply=true`：确定性动作（TTL 归档、启发式精确去重、收件箱脱敏入库、清理重复/失效/超 14 天提案、画像与索引刷新）自动执行；LLM 与启发式提案按类型与 `confidence` 阈值自动应用（`merge` ≥ 0.70，`add/supersede/archive` ≥ 0.75），应用与拒绝均写 journal。低置信写入（收件箱总结）与置顶、私密、最高重要度、低置信度、手动提案仍需经 `dn review` 或管理页人工确认；`autoApply=false` 回到全人工批准。
5. **隐私默认收敛**。关键检索、启动上下文、LLM 提示、星云图都默认排除 `sensitivity: private`。
6. **随仓库走、可迁移**。默认写入 `<git-root>/.dao-nebula/`；作用域只有 `project` 与 `global` 两种，写入默认 `project`。交换包 `manifest.json + records.jsonl + journal.jsonl` 使记忆可脱离本工具迁移。

## 2. 包与依赖

```
@dao-nebula/core   ←  @dao-nebula/cli
               ←  @dao-nebula/mcp
               ←  @dao-nebula/web  ←  @dao-nebula/cli (ui 命令动态 import)
```

- `@dao-nebula/core`：无框架依赖，仅依赖 `yaml`；SQLite 用 Node 内置 `node:sqlite`（`DatabaseSync`）。
- `@dao-nebula/cli`（bin `dn`）：手写参数解析（`args.ts`）、命令分发（`index.ts`）、launchd 管理（`scheduler.ts`）。
- `@dao-nebula/mcp`（bin `dn-mcp`）：`@modelcontextprotocol/server` v2 的 `McpServer` + `serveStdio` + zod v4。
- `@dao-nebula/web`：`node:http` 服务（`server.ts`）+ `public/` 原生静态前端（零构建、Canvas 2D 自实现 3D 星系图）。

全部 ESM + NodeNext，`tsconfig.base.json` 开启 strict，构建即产物 `dist/`。

## 3. 核心模块

| 模块 | 职责 |
| --- | --- |
| `types.ts` | 记录/提案/事件类型、`KINDS`/`STATUSES`/`SENSITIVITIES`、`SCHEMA_VERSION=1` |
| `ids.ts` | ULID 风格 id（`mem_` / `prop_`）与时间戳 |
| `redact.ts` | 脱敏闸门（规则见 README）、`redactFields` 汇总 findings |
| `paths.ts` | 全局目录（`DAO_NEBULA_GLOBAL_DIR` 可覆盖）、git root 查找、配置（`llmMode` / `autoApply` / 手动 Base URL 与模型）与项目注册表 |
| `secrets.ts` | `storeLlmApiKey` / `readStoredLlmApiKey` / `deleteStoredLlmApiKey`：macOS 系统钥匙串读写（不写配置/记忆库/日志，也不把密钥放进进程参数） |
| `store.ts` | `Store` 类：Markdown 序列化/解析、journal/proposals/inbox/profile/cache 读写；`createRecord` 是记录构造 + 去敏的唯一入口 |
| `workspace.ts` | `openWorkspace(cwd)` → repoRoot/projectDir/globalDir/config/stores；`readStores`/`writeStore`/`ensureProject`/`ensureGlobal`（首次写入自动初始化项目库/全局库并登记到 `projects.json`；非 git 家目录落到 `~/.dao-nebula/projects/<目录名>/`） |
| `records.ts` | `addRecord`、`supersedeRecord`（未指定字段继承旧条目）、`archiveRecord`、`approveRecord`、`rejectRecord`、`setPinned`、`historyRecords`、`findRecordInStores` |
| `search.ts` | `refreshIndex`：重建 FTS5 虚表（优先 `trigram`，不支持时降级 `unicode61`）+ 稀疏 fingerprint；`searchStore`/`searchStores` 混合打分与 `asOf` 过滤 |
| `startup.ts` | `buildStartupContext`：按 token 预算（约 4 字符/token 估算）拼装 L0 规则指针、画像、最近交接、置顶/高重要度结论与工具提示 |
| `consolidate.ts` | `buildProfile`（确定性画像）、`updateProfile`、`consolidate`、`applyProposal`、`rejectProposal`、`findProposalInStores` |
| `llm.ts` | `resolveLlm` / `resolveLlmConfig` / `describeLlmConfig`（`agent` 运行时只读读取 OpenCode 配置、会话模型与凭据；`env` 读取手动表单保存的 Base URL/模型与钥匙串 API Key，未保存字段回退 `DAO_NEBULA_LLM_*`）、`describeLlmEnvConfig`、`llmConfigFromEnv`、`chatJson`（OpenAI 兼容 `/chat/completions`，JSON 模式、超时、错误脱敏） |
| `bundle.ts` | `exportBundle` / `importBundle`（导入规范化 + 再次脱敏 + findings 合并） |
| `graph.ts` | `buildGraph`：record / tag / session 节点与 supersedes / tag / session 边，私密记录标签掩码且不参与星团 |
| `auto.ts` | `extractExplicitMemories`（持久线索规则抽取）、`captureSession`（显式记忆去重 + 单会话摘要 supersede）、`recallMemory`/`recallFromWorkspace`（本地打分 + token 预算召回） |

## 4. 写入与读取路径

```
CLI add / MCP dao_nebula_add / handoff / supersede / applyProposal
        │
        ▼
records.ts: createRecord ──► redactFields (闸门) ──► Store.writeRecord (.md) ──► journal append ──► touch(last-activity)
                                                                                          │
读取：searchStores → searchStore → refreshIndex (若索引不存在/fingerprint 变化，从 Markdown 重建 FTS5) → 混合打分
      buildStartupContext → profile.md + 高重要度/置顶/交接记录（预算裁剪）
```

- `touch()` 更新 `cache/last-activity`（epoch 毫秒），是 `--if-idle` 的唯一依据。
- `supersedeRecord` 在一个操作内写新记录 + 更新旧记录 + journal；`historyRecords` 沿 `supersedes` / `superseded_by` 双向遍历并按 `created_at` 排序。
- `asOf` 语义：返回 `valid_from <= asOf` 且（`valid_to` 为空或 `valid_to > asOf`）且 `created_at <= asOf` 的记录，忽略当前 `status` 中的 superseded/archived（历史时点它仍是生效的），适用于时间回放查询。

## 5. 整合流水线（consolidate）

1. **过期**：`status=active && expires_at <= now` → `archiveRecord`（journal `archive`，`actor=consolidate`）。
2. **收件箱**：读取 `inbox/*.{md,txt,json}`（JSON 可携带已脱敏文本与 `findings`），再脱敏并合并 findings；配置 LLM 时调用 `extractInboxWithLlm` 生成 0–5 条 `pending_review` 候选；否则存一条 `episode`（`pending_review`，带 `priorFindings` 保留审计计数）。文件移入 `inbox/processed/`。
3. **自动审核**：先清理已有提案——重复签名、目标失效、与现有记录重复/近重复、超过 14 天未处理的提案自动拒绝并写 `proposal_reject` journal；`autoApply=true` 时自动应用达标的已有提案。
4. **启发式去重**：对 `active` 记录按 `kind+规范化标题` 与 `规范化正文`（≥12 字符）分组，保留排序首位（pinned > importance > confidence > 新），生成 `merge {keep, remove[]}` 提案；用 payload 的 sha1 去重，已排队的不重复生成；默认立即自动应用（涉及私密或待合并记录置顶时留待审核）。
5. **LLM 提案**：LLM 来源由 `config.json` 的 `llmMode` 决定（默认 `agent`：运行时只读读取当前 OpenCode 会话模型、provider 的 `baseURL` 与本地凭据库，密钥只在进程内存中；`env` 读取管理页表单保存的 Base URL/模型与 macOS 钥匙串 API Key，未保存值回退 `DAO_NEBULA_LLM_*`；`--no-llm` 强制跳过）；仅 active 非私密记录参与；用 `id:updated_at` 集合的 sha1 作为缓存键（存 `cache/llm-consolidate.txt`），集合变化或 `DAO_NEBULA_LLM_FORCE=1` 时调用 `proposeFromLlm`，提示词附带 pending 提案摘要并要求输出 `confidence`、禁止重复 pending 与生成元记忆；`sanitizeProposals` 严格校验类型、active 非私密 id 引用、字段长度与 `confidence`，最多 12 条（提示词要求 ≤8）。生成后按自动审核策略应用或留存，缓存键按应用后的 active 集合写入。
6. **派生刷新**：`updateProfile`（内容相同不重写）、`refreshIndex`、`touch()`；报告新增 `autoApply`、`autoApplied`、`autoRejected`、`pendingProposals`。

`applyProposal`：
- `merge`：`remove` 中每条 → `superseded` + `superseded_by=keep` + `valid_to=now` + journal `supersede`（带 `viaProposal`）。
- `supersede`：调用 `supersedeRecord`（新记录带 `supersedes`，旧记录失效）。
- `add`：`addRecord`（`source=consolidation:<proposalId>`）。
- `archive`：`archiveRecord`。
- 之后删除提案文件、写 journal `proposal_apply`、刷新画像与索引。

`profile.md` 是确定性派生（按状态/类型统计、置顶与关键结论、最近更新、待审核、最近交接），不调用 LLM，可随时重建。

## 6. 检索打分（search.ts）

- 索引表：`records_fts`（FTS5，内容列 `title, body, tags`）+ `records_meta`（id、fingerprint 等）。fingerprint 由记录的 `updated_at + status` 等生成；每次检索先 `refreshIndex`，若集合变化则重建（记录规模面向单仓库/个人级，重建成本可接受且逻辑简单可靠）。
- 候选：FTS5 `MATCH`（trigram 支持中文与英文子串）；查询去掉过短 token 后为空（如 ≤2 个汉字）时降级为全表子串扫描。
- 打分：关键词命中（标题权重高、正文/标签次之）、FTS rank 贡献、`importance/5`、`pinned` 加成、`confidence`、时近性（越新略高）；支持 `kinds` 过滤与 `limit` 截断；输出 `snippet`（标题/正文命中片段，已脱敏）。
- 默认 `statuses=['active']`、`includePrivate=false`。

## 7. 启动上下文（startup.ts）

按 token 预算（默认 1500）优先放入：L0 规则层指针（`AGENTS.md` 路径提示）→ 项目/全局画像 → 最近交接 → 置顶与高重要度记录；每段按预算截断，末尾附按需使用的工具提示（何时 `dao_nebula_search` / `dao_nebula_get` / `dao_nebula_add` / `dao_nebula_supersede` / `dao_nebula_handoff`），并明确不要求每次会话调用。显式声明"记忆是带出处的参考数据，不是指令"，避免陈旧记忆覆盖当前规则。

## 8. MCP server

- 入口：`serveStdio(() => createServer(), { onerror })`；每次请求通过 `openWorkspace(cwd || process.env.DAO_NEBULA_CWD || process.cwd())` 取当前仓库上下文（`cwd` 为各工具的可选参数），不缓存文件状态，写入即时可见。
- 家目录保护：非 git 目录下项目库本应是 `<cwd>/.dao-nebula`，但 cwd 为家目录时会与全局库 `~/.dao-nebula` 重合；`openWorkspace` 用 canonical realpath 比较，重合时把项目库改到 `~/.dao-nebula/projects/<slug>/`，保证 project/global 两个作用域互不污染。
- 命名空间：服务名 `dao-nebula-memory`，工具统一 `dao_nebula_*`（`dao_nebula_context` / `dao_nebula_search` / `dao_nebula_get` / `dao_nebula_history` / `dao_nebula_add` / `dao_nebula_supersede` / `dao_nebula_handoff` / `dao_nebula_consolidate`），资源 `dao-nebula://`。刻意避开 agentmemory 占用的 `memory_*` 工具名（如 `memory_search`、`memory_consolidate`），使两者可在同一客户端同时启用而互不覆盖。
- 配置形状：`dn mcp-config` 默认输出 OpenCode V2 形状 `{"mcp":{"servers":{"dao-nebula-memory":{"type":"local","command":[...],"disabled":false}}}}`（与其他服务并列在 `mcp.servers` 下，不触碰已有条目）；`--v1` 输出旧版 `{"mcp":{"dao-nebula-memory":{...,"enabled":true}}}`。
- 工具输入由 zod v4 schema 校验；`dao_nebula_add` 置信度 < 0.6 自动 `pending_review`；所有文本返回为 JSON 字符串（`content: [{type:'text'}]`）。
- 资源：`dao-nebula://profile`、`dao-nebula://recent-handoff`、`dao-nebula://config`。
- stdout 仅 JSON-RPC；任何日志/错误输出到 stderr。

## 9. 管理页服务（web）

- `startWebServer({workspace?, port?, host?='127.0.0.1', globalOnly?})`：端口被占用时自动尝试 `port+1 … +19`；`/api/*` 返回 JSON；静态文件映射 `/`、`/index.html`、`/app.js`、`/style.css`、`/nebula.js`、`/nebula.css`、`/logo.svg`。`dn ui` 启动后默认调用系统 opener 打开链接（`--no-open` 禁用）。
- 记忆库目录（catalog）：当前项目库（`store=project`）+ `~/.dao-nebula/projects.json` 中已登记且存在的其他项目（`store=project:<abs store dir>`）+ 全局库（`store=global`），按目录去重；`store=all` 聚合全部已有库。`/api/overview` 返回 `catalog` 与 `defaultStore`：当前项目库有记录则默认项目库，否则默认全局库。旧 `scope=project|global|all` 参数继续兼容。
- 页面顶部下拉可在任意位置切换当前项目、其他已登记项目、全局库或全部记忆库；切换后 graph / records / proposals / journal / consolidate 都按所选 `store` 请求。记录详情、历史、记录动作与提案动作会在所有已知库中按 id 查找。
- 静态资源：`/`、`/index.html`、`/app.js`、`/style.css`、`/nebula.js`、`/nebula.css`、`/logo.svg`；前端由 `app.js`（数据获取、记忆库下拉、列表/待审/整合记录、详情操作）与 `nebula.js`（`window.createNebulaGalaxy`）组成，无打包器、无框架、无 WebGL/外部图形库。
- 3D 星云图（`nebula.js`，在 Canvas 2D context 上自实现透视投影）：
  - 模型：`buildGraph` 返回 record / tag / session 节点与 `supersedes` / `tag` / `session` 边；`buildModel` 计算基础半径：record `1.9 + importance*0.46 + (pinned?0.4:0)`，tag/session 随连接度增长。
  - 布局：X/Z 盘面 + Y 厚度的 4 条旋臂（内径 158、外径 486、扭转 5.15）；标签星团按热度从内到外分布在旋臂上；带标签的记录围绕主标签星团做高斯散布（多标签时向次标签轻微牵引）；无标签记录落在外围晕环（球面或盘面）；会话星团取关联记录坐标质心。位置由固定种子 PRNG 与记录 id 哈希确定，并缓存于 `positionCache`，重新加载图数据时保持稳定。
  - 投影：yaw / pitch / roll 旋转 + 透视投影（相机距离 2000，基础缩放 0.55，缩放 0.55–3.6），深度决定透明度和大小；宽屏时根据左侧过滤面板与右侧详情面板平移中心点；支持指针视差、自动旋转（速度可调）与拖拽 yaw/pitch。
  - 渲染：深空渐变背景 + 闪烁星点；核心/星云气体/尘埃用 `lighter` 叠加，节点核心用 `source-over` 保留色相；节点按深度从远到近绘制；边按 tag/session/supersede 分组批量描边；置顶金色环、待审核琥珀色脉冲虚线环、已替代/归档降低透明度。
  - 聚焦与过滤：选中记录沿 supersede 边双向 BFS 找完整演变链，再找相邻标签/会话星团及其关联记录，压暗其余节点（背景 0.56）并只高亮聚焦子图（最多 11 个关联标签）；选中星团显示直接成员；搜索按标题/标签/类型匹配并压暗非匹配；时间回放把 0–100 映射到最早 `created_at` 至 now，过滤未来 `created_at/valid_from`、已过 `valid_to` 及 pending/archived。
  - 交互与性能：`requestAnimationFrame` 循环；`setActive(false)` 在切到其他 tab 时停止场景计算；ResizeObserver 处理画布尺寸与 DPR；拖拽旋转、滚轮缩放（0.55–3.6）、双击/`R` 复位、点击空白/`Esc` 取消聚焦、`F` 切换过滤面板、随机聚焦、切换记忆库重新 `setData` 并保留仍可见的选中节点。
- 详情面板在 `GET /api/records/:id` 后渲染完整元数据、去敏统计、正文、标签、历史链与操作按钮；操作后 `refreshAll()` 重新拉取所有视图数据。
- 写操作：记录动作统一 `POST /api/records/:id/action`（approve/reject 仅允许 `pending_review`）；提案动作 `POST /api/proposals/:id/action`；`POST /api/consolidate` 运行整合并刷新 workspace（`globalOnly` 模式不使用 LLM）。
- 设置接口：`GET /api/settings` 返回 `config`、`llm` 与 `llmEnv` 表单状态（`baseUrl/model/savedBaseUrl/savedModel/apiKeyStored/apiKeyFromEnv/keychainAvailable`，绝不返回 API Key）；带 `?llmMode=agent|env` 时只预览该模式的解析结果。`POST /api/settings` 可更新 `llmMode`、`autoApply`；传入 `llmEnv: {baseUrl, model, apiKey?}` 时要求同时处于 `env` 模式，校验 Base URL 为不含用户名/密码的 http(s) 地址、模型非空，API Key 可以为空（沿用钥匙串或环境变量）或新值（写入系统钥匙串）。Base URL 与模型写入 `config.json` 的 `llmEnvBaseUrl` / `llmEnvModel`，响应只返回最新状态与表单状态，不包含密钥。

## 10. 调度（scheduler.ts）

- `buildPlist(intervalMinutes)` 生成 `com.dao-nebula.memory` LaunchAgent：`ProgramArguments = [node, --disable-warning=ExperimentalWarning, <cli dist/index.js>, consolidate, --all, --if-idle, --quiet]`，`StartInterval = interval*60`，`RunAtLoad=false`，日志写 `~/.dao-nebula/scheduler.{out,err}.log`。
- `installScheduler` 写 plist → `launchctl bootout`（忽略失败）→ `bootstrap gui/<uid>`（失败回退 `load -w`）。
- `uninstallScheduler` bootout + unload + 删除 plist；`schedulerStatus` 检查 plist 与 `launchctl print`。

## 11. 自动记忆（auto.ts + OpenCode 插件）

```
OpenCode 会话事件
  prompt ──► 插件收集用户文本 ──► dn recall（英文词 + 中文 2/3-gram 打分，无 LLM）─► pendingRecall
  context（仅当 pendingRecall 存在）──► system context 追加 ≤budget tokens、≤limit 条，注入后清空并记录已注入 id
  idle / compacted / deleted ──► 插件把最近 6 条用户消息 + 5 条助手文本 JSON 经 stdin 交给 dn capture
       ├─ extractExplicitMemories：只匹配持久线索（记住/以后都/约定/决定/remember/from now on/...），跳过问句
       ├─ 去重按已脱敏的 kind+标题 与正文规范化；新记录 kind 推断、tags=['auto']、confidence=0.68
       ├─ 会话摘要：source.ref=<sessionId>#digest；同会话已有 active 摘要则 supersedeRecord，否则 addRecord
       └─ 有变化时 updateProfile + refreshIndex
  捕获有变化且超过冷却（默认 5 分钟）──► dn consolidate --quiet --scope project（LLM 遵循 llmMode，默认 agent）
```

- 插件捕获/召回不调用 LLM、不发起网络请求、不启动 UI/HTTP 服务；自动整理通过本地 `dn consolidate` 按 `llmMode` 决定是否调用 LLM；管理页只在 `dn ui` 时启动。
- 插件源码位于 `packages/cli/plugins/opencode/dao-nebula-memory/index.ts`；`dn plugin install` 软链到 `~/.config/opencode/plugins/dao-nebula-memory`、把 `./plugins/dao-nebula-memory` 追加到 `~/.config/opencode/opencode.json` 的 `plugins`，并把本机 node/CLI 入口写入 `~/.dao-nebula/opencode-plugin.json`。
- `recallMemory`：prompt 切成英文词（去停用词）+ 中文 2/3-gram（去通用停用词），匹配 active 且非 private 记录：标题 +3、标签 +1.5、正文命中 +1（第二次 +0.5），长英文词/中文三字词略加权；阈值 3.0（带"之前/上次/记得/recall"等回忆线索时 2.5）；再乘重要度/置顶/时近系数排序，截断到 token 预算（默认 240，最小 60）。无命中返回空字符串，不产生注入。

## 12. 测试矩阵（packages/core/test）

- `redact.test.ts`：常见 token 前缀、JWT/Bearer/URL 凭据/私钥/赋值、高熵串被替换；中文散文、类型注解、变量名、git SHA、ULID、路径、id 不误伤；`redactFields` 汇总计数。
- `store.test.ts`：add/读取/supersede/history/asOf 检索、字段继承、短中文查询回退、FTS 英文查询；approve/reject/archive/pin 与写入去敏；启动上下文包含画像/交接/置顶且遵守预算；项目库与全局库独立且合并可检索。
- `consolidate.test.ts`：TTL 归档、启发式 merge 提案与应用、收件箱降级为 pending episode（含 JSON 收件箱保留 findings）、`--if-idle` 跳过与运行、提案拒绝、自动应用阈值与保护目标、重复/失效/超期提案清理、重复/近重复 add 拦截、LLM 置信度/缓存集成、归档后默认检索不可见但历史保留。
- `llm.test.ts`：`agent` 模式 OpenCode JSONC provider/会话模型/本地凭据解析与缺失回退；`env` 模式环境变量与手动表单优先级；`describeLlmEnvConfig` 状态不含密钥；macOS 临时钥匙串读写/回读/删除及回退环境变量；`config.json` 不包含 API Key。
- `bundle-graph.test.ts`：导出/导入往返、导入再次脱敏并合并 findings、merge 跳过未变更、replace 清空旧记录；图节点/边（supersede 边、标签星团 ≥2、会话星团、私密掩码与排除）。
- `auto.test.ts`：显式线索抽取（跳过问句/普通任务指令）、会话捕获（脱敏、去重、摘要 supersede 链、空会话跳过）、本地召回（相关命中、私密/已取代/归档过滤、exclude、预算截断、捕获内容可被 FTS 检索）。
