# 迭代路线图 · 0.3.1 之后

产品主线：从节点开启研究会话，授权写入指定子树，在大纲或导图里审核结果，同时保留自己后补的内容。跨文档反链、模板和全局命令面板暂列下一轮，优先完成保存与审阅闭环。

|优先级|问题|实现与验收|状态|
|---|---|---|---|
|P0|切换文档时遇到 409 可能丢最后一段输入|依据最新修订三方合并并限制重试；使用完整保存包的 UTF-8 字节估算 keepalive|并发保存单测通过|
|P0|备份缺页仍可尝试恢复；恢复失败影响原库|校验快照完整性，再进行交换；恢复失败保留原数据和隔离文件|存储故障注入单测通过|
|P0|撤回 AI 新增分支可能删掉随后移入的人工节点|保护混入人工或已采纳内容的分支；拒绝时保留必要路径|AI 留痕单测通过|
|P1|拖拽归组和批量导入遇错时反馈不准确|保持原始拖拽来源、固定导入目标，区分成功、失败和部分成功|文档逻辑单测通过|
|P1|剪切失败仍删除，聚焦或合并行时破坏结构|剪贴板失败时保留原行；约束聚焦范围，保留备注、任务和会话|单测及剪切拒绝 E2E 通过|
|P2|读取后的修改可能过期或越出指定子树|原子写入检查可选的 ifRevision 和子树范围，失败不部分落盘|单测与工具入口 E2E 通过|
|P2|大量 AI 变更难审阅，过期决定可能覆盖新变更|分页按项显示修改前后，检测过期决策并支持撤销|第 31 项、过期决策及撤销 E2E 通过|
|P3|大图首次打开挂载全量节点|首屏先裁剪、减少重复测量；覆盖 100/500/1000/5000 节点|[三轮浏览器对照](performance.md)通过|

## 调研依据与取舍

|参考|证据|本轮取舍|
|---|---|---|
|Workflowy、Logseq|[实时镜像](https://workflowy.com/help/mirrors)、[块引用文档](https://docs.logseq.com/)|已有 `mindmap://` 和会话绑定。跨文档活引用需要定义移动、删除和权限语义，延后。|
|Dynalist、Obsidian|[子树聚焦](https://help.dynalist.io/article/56-zoom-in-a-list)、[标题级导航与重排](https://obsidian.md/help/plugins/outline)|优先保证聚焦时的回车、移动和合并留在目标树内，保留大纲与导图共用节点。|
|MindNode、幕布|[同步视图](https://www.mindnode.com/support/guides/outlining)、[双视图快捷键](https://mubu.com/help/14)、[格式转换](https://mubu.com/help/30)|维持单一数据源，按视图分配 Tab、Esc 等编辑操作；以 Markdown/OPML 无损往返优先。|
|Xmind|[发行记录](https://xmind.com/changelog)记录重试后未应用的编辑显示为完成|把已应用、待审和过期决策区分开，避免旧面板被当成最新状态。|
|Mind Elixir|[剪贴板事件 #367](https://github.com/SSShooter/mind-elixir-core/pull/367)、[退出编辑易找回节点 #370](https://github.com/SSShooter/mind-elixir-core/pull/370)|用本仓库回归测试验证剪切失败保留原行，并维持可预测的键盘焦点。|
|Markmap、SimpleMindMap|[Markdown 导图](https://markmap.js.org/docs/introduction)、[可视区域渲染](https://wanglin2.github.io/mind-map-docs/en/api/constructor/constructor-options.html)|不替换现有渲染器。先修首帧，保留原生文档与布局，跑四档实测。|
|DeepSeek Harness|[官方插件架构](https://github.com/deepseek-ai/deepseek-harness)|沿用 DSH 工具、会话和侧栏，不引入独立模型服务或账号。|

## 验收范围与后续

- Windows 隔离副本：类型检查、127 项单测、构建、打包检查和 26 项 Chrome E2E 通过。E2E 使用真实插件路由，DSH 插槽由本地测试页模拟。
- 实际 DSH Web 宿主 0.3.0-rc.1：用隔离 profile 加载插件，确认空库可读、能创建合成文档且再次读取能找到；没有在日常 profile 验证右侧栏或调用真实模型。
- 连续断网、系统强退或冲突超出重试预算仍可能丢失未落盘的草稿。离线草稿持久化、跨进程写入竞态、真实输入法及实机双侧栏切换留待单独验证。
- 不自动安装到日常 DSH 配置，不修改文档数据，不发 npm、不推送标签。
