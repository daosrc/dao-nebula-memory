# Dao Nebula Memory 宣传站点

零构建的静态双语站点，源码全部在 `site/`（中文首页 `index.html`，英文版 `en/index.html`），可直接托管在任意静态服务器或 GitHub Pages。页面节奏参考 memorybear.ai，但所有功能描述与数字都来自本仓库的真实实现和 `dao-graph-test` 测试库。品牌副标题统一为 `Dao 长期记忆云` / `Dao Long-Term Memory Cloud`，演示数据来源统一标注为 `dao-graph-test`（首屏 HUD 为 `数据 · dao-graph-test` / `DATA · dao-graph-test`）。页眉的语言切换在桌面端直接显示，窄屏下收进导航菜单；两版共用同一套样式、脚本与星云渲染器，仅文案和少量界面提示按页面 `lang` 属性区分。

## 本地预览

```bash
python3 -m http.server 8137 --directory site
# 打开 http://127.0.0.1:8137/
```

## 目录

| 路径 | 作用 |
| --- | --- |
| `index.html` | 中文单页结构：Hero + 3D 星云、指标、核心价值、能力网格、工作流、自动记忆插件、接入方式、管理页、使用场景、隐私与脱敏、快速开始、边界与页脚 |
| `en/index.html` | 英文版单页，与中文版共用 `assets/` 资源（脚本与样式通过 `../assets/` 引用） |
| `assets/styles.css` | 全部样式（含响应式、英文版字号适配、语言切换与 `prefers-reduced-motion`） |
| `assets/site.js` | 导航、复制命令、统计数字回填、星云初始化，以及星云交互区事件转发、说明条显隐；界面提示按页面语言切换 |
| `assets/nebula.js` | 复制自 `packages/web/public/nebula.js`，与 dashboard 共用同一套 3D 星云渲染器；通过 `embed: true` 启用嵌入模式 |
| `assets/graph-data.js` | 由 `scripts/snapshot-graph.mjs` 生成的脱敏 graph-only 数据快照，不含真实标题、标签名、会话名、时间戳、正文或原始 metadata |
| `assets/logo.svg` | 从 `packages/web/public/logo.svg` 复制 |
| `scripts/snapshot-graph.mjs` | 从本地存储生成上述快照 |

## 星云嵌入模式

`window.createNebulaGalaxy({ embed: true, canvas, tooltip, loading, spinSpeed, autoSpin, basePitch, roll, zoomFactor, centerX, centerY })` 只保留星云本身：

- 自动旋转、拖拽旋转、滚轮缩放、双击复位；
- 鼠标悬停节点显示完整信息：标题（脱敏后的 record 标题、`#标签` 或会话标签）与元信息行（类型、状态、私密标记、重要度、前 3 个标签；标签 / 会话节点显示关联记忆数）；不再显示「点击聚焦」提示；
- 可选 `labels` 参数用于本地化类型、状态、重要度、私密标记与关联记忆数等文案（英文宣传页传入英文映射）；
- 点击节点不会选中、聚焦或打开详情；`R` / `F` / `Esc` 快捷键、过滤面板、速度滑块、详情面板、时间回放与搜索均不参与；
- 按 `spinSpeed` 控制旋转速度、`autoSpin` 控制是否自动旋转；
- `basePitch` / `roll` / `zoomFactor` / `centerX` / `centerY` 为可选的嵌入相机参数，用于设置初始的宽幅倾斜星系盘面与落点；不传时使用原有默认值；
- dashboard 不传 `embed` 时仅移除了 tooltip 底部的点击提示，其余行为与之前一致。

宣传站首屏的星云 canvas 铺满整屏作为背景，但只有右侧交互区（`#promo-nebula-hit`）会把悬停 / 拖拽 / 滚轮 / 双击转发给渲染器；左侧文案区域不触发星云交互。星云上方（`LIVE · 3D 星云视图 / 数据`）与下方（统计与操作提示）的说明条默认隐藏，在交互区悬停、触摸或键盘聚焦时显示，离开 / 失焦后隐藏。

星云默认隐藏 `sensitivity: private` 条目（dao-graph-test 快照中有 25 条）。展示用数据已脱敏：记录 ID、标题、标签名、会话名与时间戳均被匿名化或移除，仅保留星云布局、颜色、状态与统计需要的字段。

## 更新星云渲染器或数据

```bash
# 1. 若修改了渲染器，重新构建并复制到站点
pnpm build
cp packages/web/public/nebula.js site/assets/nebula.js
cp packages/web/public/logo.svg site/assets/logo.svg

# 2. 从任意本地记忆库重新生成 graph-only 快照
node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs /path/to/store [name]
# 默认示例：dao-graph-test 库
node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs /path/to/dao-graph-test/.dao-nebula dao-graph-test
```

快照脚本只保留星云布局、渲染与标签需要的字段：匿名 `id`、`type`、匿名 `label`、`kind`、`status`、`importance`、`pinned`、`sensitivity`、映射后的 `tags`、边与聚合统计。不会复制 `detail`、记录正文、时间戳、真实标签名、会话名、个人绝对路径或原始 metadata；写出前会校验原始标题 / ID / 标签 / 会话名没有泄漏，并拒绝疑似密钥字符串。请不要把本机路径写进 `site/` 下的任何文件。

## 部署到 GitHub Pages

仓库内已提供 `.github/workflows/pages.yml`：在 `site/**` 或工作流文件变更推送到 `main` 时，以及手动 `workflow_dispatch` 时，构建静态产物（中文首页、`en/` 英文版与 `assets/`）并部署。

首次使用前需要在 GitHub 仓库中启用 Pages：

1. 打开仓库 **Settings → Pages**；
2. **Build and deployment → Source** 选择 **GitHub Actions**；
3. 重新运行 `Deploy promo site to GitHub Pages` 工作流，或再推送一次 `site/` 变更。

站点在 `https://daosrc.github.io/dao-nebula-memory/` 发布。若 Pages 尚未启用，工作流会给出 notice 并跳过部署，不会让 `main` 出现失败检查。
