# Anchor Phase 4：丝滑流式输出、实时引用去哈希与研报阅读质感精修 (`03-tasks.md`)

* **目标仓库**：`Anchor`（`/Users/oolong/workspace/fintech/Anchor`，基线分支 `main` @ `2b6939e`）
* **目标体验**：
  1. 后端 40ms 批量聚合 `agent.delta` + 前端流式正文与事件日志解耦 + `rAF` 60fps 渲染，彻底消除流式卡顿。
  2. 流式阶段实时把 `[ev_xxxxxxxx]` 映射为可点击的 `[1][2]` 上标胶囊，彻底消除机器哈希 ID 裸露。
  3. 严格单活跃阶段状态机，彻底消除「量化与多维分析」与「交叉核验与撰写」同时转圈及收尾割裂感。
  4. 移除报告顶部横排参考来源卡片（改为标题行极简来源入口 + 底部折叠区/右侧抽屉），所有来源名彻底业务中文化，并升级 `[1]` 悬停预览与机构研报排版质感。

## 任务看板（Wave 1 · 2 路零冲突并发）

| Task ID | Wave | 目标仓库 | 任务标题与改动文件范围 | 指派角色 | 验收命令 | 当前状态 |
| :--- | :---: | :---: | :--- | :---: | :--- | :---: |
| **P4-T1.1** | Wave 1 | Anchor | **后端 `agent.delta` 40ms 批量聚合节流**<br>`apps/bridge/src/orchestrator/run-manager.ts`<br>`apps/bridge/test/run-manager.test.ts` | `dev-pro` | `pnpm --filter @anchor/bridge typecheck && pnpm vitest run apps/bridge/test/run-manager.test.ts` | `DONE` |
| **P4-T1.2** | Wave 1 | Anchor | **前端 60fps 流式 + 实时 `[1][2]` + 单活跃阶段状态机 + 研报排版与来源中文化**<br>`apps/web/src/composables/useBridgeClient.ts`<br>`apps/web/src/components/ConversationTurn.vue`<br>`apps/web/src/components/DeepResearchProgress.vue`<br>`apps/web/src/components/StageTimeline.vue`<br>`apps/web/src/components/ReportReader.vue`<br>`apps/web/src/components/ReportReferences.vue`<br>`apps/web/src/components/CitationReference.vue`<br>`apps/web/src/components/ResearchMarkdown.vue`<br>`apps/web/test/live-streaming-settings.test.ts` | `dev-lite` | `pnpm --filter @anchor/web typecheck && pnpm --filter @anchor/web build && pnpm vitest run apps/web/test/live-streaming-settings.test.ts apps/web/test/use-bridge-client.test.ts` | `DONE` |
