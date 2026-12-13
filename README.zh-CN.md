# dsh-mindmap（思维导图）

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的**大纲笔记与思维导图插件**：用键盘快速写多级大纲，一键切换为同一份文档的实时思维导图，数据以本地文件保存，自动保存并定期备份。

**零配置**：安装后在侧边栏打开「思维导图」即可使用，无需账号、Token 或额外服务。

[English](README.md)

| 大纲 | 导图（深色） |
|---|---|
| ![大纲](docs/screenshots/outline.png) | ![导图](docs/screenshots/map-dark.png) |

## 功能

- **大纲**：无限层级；Enter 拆分 / 新建同级，Alt+Enter 换行，Shift+Enter 添加备注，Tab / Shift+Tab 缩进 / 反缩进，Backspace 删除空节点或与上一行合并，Delete 合并下一行，↑/↓ 跨节点移动，Alt+↑/↓ 移动节点，Ctrl+. 折叠，Ctrl+Enter 完成，Alt+→ 聚焦子树（面包屑返回），Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 撤销重做；拖动圆点调整顺序或层级；多行粘贴自动生成层级；行内 Markdown（粗体、斜体、删除线、代码、链接、#标签）与复选框；查找替换（Ctrl+F）、#标签筛选，Esc 进入行选择后可批量缩进 / 移动 / 删除 / 复制；Ctrl+/ 查看全部快捷键；输入法组字期间不拦截按键。
- **导图**：向右（默认）或两侧布局、分支配色、折叠 / 展开、Ctrl+滚轮缩放（20%–300%）、拖动平移、居中 / 适应窗口 / 100%；双击或 F2 编辑，Tab 加子节点，Enter 加同级，方向键切换节点，拖动节点改变父级。
- **文档管理**：新建、重命名、删除到回收站并可恢复、按 DSH 工作区分组（拖到工作区或在工具栏切换）、收藏（Alt+1…9）、排序、最近编辑时间、搜索标题 / 节点 / 备注；回收站 30 天后自动清空。
- **导入导出**：导入 Markdown、OPML；导出 Markdown、OPML、PNG、SVG（整篇或聚焦的子树）。
- **存储**：停止输入 800 ms 后自动保存，切换文档 / 离开页面时立即保存；原子写入；修订号冲突检测；每日自动备份（保留 14 份），可手动备份、下载、原子恢复；其他标签页的修改会自动同步。
- **AI 与会话**：注册 Agent 工具 `mindmap`（list / read / search / apply），模型可读取并修改文档，且全部留痕：新增节点绿条，修改节点黄条（悬停看原文），删除只做标记（红色删除线，子树保留）。可按节点、子树或在待审徽标里一次性接受 / 拒绝，均可撤销。节点菜单「以此节点新建会话」会新建会话并预填节点路径、子树内容和 `mindmap://文档/节点` 引用，同时把会话绑定到节点（💬N 徽标）；「插入到对话」把节点引用到输入框；「复制 AI 引用 / 复制文档文件路径」。右侧栏「思维导图」标签页（会话标题栏按钮打开）让导图和对话并排显示。AI 与其他标签页的修改实时三方合并，不再弹冲突。

### 0.4.0 更新

切换文档时会尝试合并保存冲突；恢复备份前会检查快照完整性。AI 待审项可分页，能看到变更前后的内容。Agent 可用子树引用限定范围，并传入上一次 `read` 返回修订号作为 `ifRevision`；过期或越界的批次会整批拒绝。拒绝 AI 新增的分支时会保留后来移入的人工内容。详见[版本记录](CHANGELOG.md#040)。自动保存不等于离线草稿功能。

## 环境要求

- DSH `>=0.2.2-rc.1 <0.3.0`（声明在 `engines.dsh`，DSH 在安装和启动 profile 时检查）
- 使用 Web 界面（页面是 Web 客户端插件）

## 安装

把 `desktop` 换成你的 profile 名。`dsh plugin --profile <名称> ...` 会把参数转给该 profile 内的 pnpm。

从 npm 安装（npm 包名为 `@huoweifang/dsh-mindmap`，插件本身名为 `dsh-mindmap`）：

```sh
dsh plugin --profile desktop add @huoweifang/dsh-mindmap
```

从 GitHub 安装（固定到 tag；仓库提交了 `lib/`，安装时不需要构建）：

```sh
dsh plugin --profile desktop add github:IsaacHuo/dsh-mindmap#v0.4.0
```

重启 DSH，侧边栏出现「思维导图」。

### 更新

```sh
dsh plugin --profile desktop add @huoweifang/dsh-mindmap@latest          # npm
dsh plugin --profile desktop add github:IsaacHuo/dsh-mindmap#v0.4.0   # GitHub
```

npm 安装的版本也可以在 DSH 插件管理里更新。更新后重启 DSH。

### 卸载

```sh
dsh plugin --profile desktop remove @huoweifang/dsh-mindmap
```

卸载不会删除文档；如需彻底清除，手动删除下面的数据目录。

## 数据与安全

- 数据目录：`~/.dsh/dsh-mindmap/`（或 `$DSH_HOME/dsh-mindmap`，可用 `DSH_MINDMAP_DIR` 覆盖），包含 `library.json`、`docs/<id>.json`、`backups/`。
- 文档是未加密的 JSON 文件，能访问你系统账号的人都能读到，请勿存放机密。
- 插件只在 DSH Web 服务上注册 `/dsh-mindmap/api` 路由，沿用 DSH 自身的访问控制；写请求必须是 `application/json`（挡住简单的跨站表单提交），请求须来自回环地址且 `Origin` 同源，请求体按路由限制（保存 32 MB、恢复 64 MB、其他 1 MB），文档 id 在访问文件系统前校验。
- 注册一个 Agent 工具 `mindmap`，DSH 会话里的模型可调用；只读写数据目录内的文档，从不真正删除节点（删除是标记，需用户接受）。变更通知走同源 SSE `/dsh-mindmap/api/events`。
- 插件自身不发起外部网络请求、无遥测、不调用模型。笔记中的链接只允许 `http(s)`，笔记内容从不作为 HTML 渲染。

## 开发

```sh
npm ci
npm run typecheck   # tsc --noEmit
npm test            # 单元测试（node:test）
npm run build       # lib/index.js（宿主）+ lib/client.js（页面）
npm run pack:check  # 检查 npm 包内容
npm run harness     # 本地测试页：真实宿主路由 + 模拟 DSH 插槽
npm run e2e         # 无头端到端测试（Chromium/Edge，路径用 EDGE_PATH 指定）
```

在 DSH 里试用工作副本：`dsh plugin --profile <名称> add link:<本仓库路径>`。

客户端不打包 React，由 DSH 页面提供。`lib/` 随仓库提交以支持 GitHub 安装；CI 会检查它是否与源码一致，提交前请先 `npm run build`。

## 发布

1. 运行 `npm version <版本> --no-git-tag-version` 同步包版本和 lockfile，更新 `CHANGELOG.md`。执行 `npm run check`、`npm run pack:check` 和 `npm run e2e`，将构建后的 `lib/` 与源码一并提交。
2. 先推送版本提交，再推送与版本一致的标签：`git tag v<版本>` 和 `git push origin v<版本>`。
3. Release 工作流使用 npm Trusted Publishing（OIDC，不需要 npm Token）。正式版发布到 `latest`，预发布版发布到 `next`，并在 GitHub Release 附上安装包。手动运行工作流只检查授权。

## 许可证

[MIT](LICENSE)。与 DeepSeek 及任何大纲笔记产品无隶属关系，不含第三方品牌素材。
