---
id: mem_01MAP6H0JJHQ5FVFXVDSM2TY60
schema: 1
kind: handoff
scope: project:dao-nebula-memory
status: active
title: Dao Nebula Memory 当前进度与使用方式
tags:
  - handoff
  - status
  - dao-nebula-memory
created_at: 2026-12-25T08:54:19.986Z
updated_at: 2026-12-25T08:54:19.986Z
valid_from: 2026-12-25T08:54:19.986Z
valid_to: null
supersedes: []
superseded_by: null
confidence: 0.85
importance: 4
pinned: false
source:
  type: session
  ref: dao-nebula-memory-summary-2026-12-25
expires_at: null
sensitivity: internal
redaction:
  redacted: false
  findings: {}
---

## 当前状态
- 系统：面向编码 agent 的低消耗跨会话长期记忆（独立于 agentmemory），包含 CLI、MCP（8 个工具）、星云图管理页、OpenCode 自动记忆插件、macOS 闲时整理任务。
- 最新提交：95e340c（自动建库与去掉手动 init 提示），前一提交 cf2ead0（自动记忆/召回/整理/插件）；测试 22/22 通过，未 push。

## 已完成能力
- 自动捕获：OpenCode 插件在会话空闲/压缩/删除时本地运行 dn capture，仅用规则抽取显式持久线索（记住、以后都、约定、决定、remember、from now on、we decided 等），跳过问句与普通任务指令；同会话维护单条 episode 摘要并 supersede；全程不调用 LLM。
- 自动召回：每次 prompt 本地运行 dn recall（FTS + 中文 2/3-gram 打分，无 LLM）；仅命中时在下一轮 system context 注入，默认预算 240 tokens、最多 3 条，排除本会话已注入 id，注入后清空。
- 自动整理：捕获变化后冷却 5 分钟运行 dn consolidate --no-llm --quiet --scope project；LauncherAgent 闲时运行 dn consolidate --all --if-idle --quiet；LLM 只产生待审核提案，不静默覆盖。
- 管理页：仅执行 dn ui 时临时启动，监听 127.0.0.1:4173，不随插件/定时器运行。
- 所有写入经过统一脱敏（密钥/token 不落盘）；项目库 .dao-nebula/ 随 git 提交，全局库 ~/.dao-nebula/。

## 自动初始化与使用
- 项目库：首次写入自动创建（包括插件首次空闲自动捕获）并登记到 ~/.dao-nebula/projects.json；无需 dn init。
- 全局库：首次全局作用域写入自动创建；dn plugin install 与 dn scheduler install 也会预创建。
- 家目录/非 git 目录的项目库落到 ~/.dao-nebula/projects/<目录名>/，与全局库隔离。
- 只读命令在尚无记忆库时返回空结果/空上下文，不再提示运行 dn init。
- 日常：正常开 OpenCode 会话即可；说“记住：/以后都/约定：/决定：”会自动捕获；按需 dn recall/search/context/consolidate/review/ui。

## 本机状态与注意
- OpenCode 插件 dao-nebula-memory 已安装并出现在 opencode plugin list；scheduler 已安装并加载；当前无 UI 常驻进程。
- OpenCode 命令行曾缓存旧插件状态，恢复插件软链并重启 CLI service（--service）后正常；如插件未加载先查软链与 service。
- MCP 服务运行中的进程可能仍是旧构建，提示文案更新需重启 OpenCode 后生效，工具功能不受影响。
- ~/.dao-nebula/projects.json 可能残留测试用临时路径（/private/tmp/dn-plugin-harness-...），可清理。
- 涉及密钥/凭据不写入记忆；~/.npmrc 等不要读取或输出。
