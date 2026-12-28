# Dao Nebula Memory 宣传站点

零构建的静态单页站点，源码全部在 `site/`，可直接托管在任意静态服务器或 GitHub Pages。页面节奏参考 memorybear.ai，但所有功能描述与数字都来自本仓库的真实实现和 `nebula-graph-test` 测试库。

## 本地预览

```bash
python3 -m http.server 8137 --directory site
# 打开 http://127.0.0.1:8137/
```

## 目录

| 路径 | 作用 |
| --- | --- |
| `index.html` | 单页结构：Hero + 3D 星云、指标、核心价值、能力网格、工作流、自动记忆插件、接入方式、管理页、使用场景、隐私与脱敏、快速开始、边界与页脚 |
| `assets/styles.css` | 全部样式（含响应式与 `prefers-reduced-motion`） |
| `assets/site.js` | 导航、复制命令、统计数字回填、星云初始化的少量胶水代码 |
| `assets/nebula.js` | 复制自 `packages/web/public/nebula.js`，与 dashboard 共用同一套 3D 星云渲染器；通过 `embed: true` 启用嵌入模式 |
| `assets/graph-data.js` | 由 `scripts/snapshot-graph.mjs` 生成的 graph-only 数据快照，不含记录正文、详情或原始 metadata |
| `assets/logo.svg` | 从 `packages/web/public/logo.svg` 复制 |
| `scripts/snapshot-graph.mjs` | 从本地存储生成上述快照 |

## 星云嵌入模式

`window.createNebulaGalaxy({ embed: true, canvas, tooltip, loading, spinSpeed, autoSpin })` 只保留星云本身：

- 自动旋转、拖拽旋转、滚轮缩放、双击复位；
- 鼠标悬停节点只显示标签（record 标题、`#tag` 或 session 标签）；
- 点击节点不会选中、聚焦或打开详情；`R` / `F` / `Esc` 快捷键、过滤面板、速度滑块、详情面板、时间回放与搜索均不参与；
- 按 `spinSpeed` 控制旋转速度、`autoSpin` 控制是否自动旋转；
- dashboard 不传 `embed` 时行为与之前完全一致。

主页右侧的星云与 dashboard 默认视图一致，隐藏 `sensitivity: private` 条目（graph-test 快照中有 25 条）。

## 更新星云渲染器或数据

```bash
# 1. 若修改了渲染器，重新构建并复制到站点
pnpm build
cp packages/web/public/nebula.js site/assets/nebula.js
cp packages/web/public/logo.svg site/assets/logo.svg

# 2. 从任意本地记忆库重新生成 graph-only 快照
node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs /path/to/store [name]
# 默认示例：graph-test 库
node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs /path/to/nebula-graph-test/.dao-nebula nebula-graph-test
```

快照脚本只保留星云布局、渲染与标签需要的字段：`id`、`type`、`label`、`kind`、`status`、`importance`、`pinned`、`sensitivity`、`tags`、`created_at`、`valid_from`、`valid_to`，以及边和统计。不会复制 `detail`、记录正文或个人绝对路径。请不要把本机路径写进 `site/` 下的任何文件。

## 部署到 GitHub Pages

仓库内已提供 `.github/workflows/pages.yml`：在 `site/**` 或工作流文件变更推送到 `main` 时，以及手动 `workflow_dispatch` 时，构建静态产物并部署。

首次使用前需要在 GitHub 仓库中启用 Pages：

1. 打开仓库 **Settings → Pages**；
2. **Build and deployment → Source** 选择 **GitHub Actions**；
3. 重新运行 `Deploy promo site to GitHub Pages` 工作流，或再推送一次 `site/` 变更。

站点在 `https://daosrc.github.io/dao-nebula-memory/` 发布。若 Pages 尚未启用，工作流会给出 notice 并跳过部署，不会让 `main` 出现失败检查。
