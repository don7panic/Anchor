# P3 · 个人投研资产库 MVP 任务拆解与波次进度表（03-tasks.md）

- **目标仓库**: `Anchor`（`/Users/oolong/workspace/fintech/Anchor`）
- **集成基线分支**: `main`（功能分支建议：`feat/thesis-library-mvp`）
- **设计规格**: [01-design.md](./01-design.md) · [02-test-cases.md](./02-test-cases.md)
- **并发约束**: 同一 Wave 内各任务的修改文件清单**严格互斥（零交集）**，支持基于 `git worktree` 并发派单。

---

## Wave 1 · 共享契约底座

| Task ID | 目标仓库 | 任务内容与涉及文件 | 前置依赖 | 指派角色 | 验收命令（仓库根执行） | 状态 |
|---|---|---|---|---|---|---|
| **T1** | `Anchor` | 新增 `packages/shared/src/thesis.ts`（枚举、单/多行清洗、`thesisBaselineAtSchema`、`create/update/list/delete` Zod 契约）、在 `packages/shared/src/index.ts` 导出，并新增 `packages/shared/test/thesis.test.ts`（TC-SH-01..05） | 无 | `dev-lite` | `pnpm --filter @anchor/shared build && pnpm exec vitest run packages/shared/test/thesis.test.ts` | `DONE` |

---

## Wave 2 · 后端持久化 + 前端工具与客户端（3 路并发，零文件冲突）

| Task ID | 目标仓库 | 任务内容与涉及文件 | 前置依赖 | 指派角色 | 验收命令（仓库根执行） | 状态 |
|---|---|---|---|---|---|---|
| **T2** | `Anchor` | 升级 `apps/bridge/src/db/schema.ts` 至 `SCHEMA_USER_VERSION = 7`（新增 `theses` 表与索引、`migrateV5ToV6` 固定设 `user_version = 6`、拆分 `< 6` 与 `< 7` 迁移 + `foreign_key_check`）；在 `apps/bridge/src/db/repository.ts` 实现 `listTheses`/`getThesis`/`createThesis`（含孤儿与跨会话 `sourceTurnId` 置空容错）/`updateThesis`/`deleteThesis`；更新并扩充 `apps/bridge/test/repository.test.ts`（TC-DB-01..07） | `T1` | `dev-pro` | `pnpm exec vitest run apps/bridge/test/repository.test.ts && pnpm --filter @anchor/bridge typecheck` | `DONE` |
| **T3** | `Anchor` | 新增前端纯函数工具层：`apps/web/src/utils/thesis-extractor.ts`（含清洗/截断/条数封顶与纯日期 `asOf` 兼容）、`apps/web/src/utils/thesis-metrics.ts`（严格同币种涨跌幅计算）、`apps/web/src/utils/thesis-review-prompt.ts`（中文结构化复核 Prompt 构造），并新增 `apps/web/test/thesis-utils.test.ts`（TC-FE-U1..U4） | `T1` | `dev-lite` | `pnpm exec vitest run apps/web/test/thesis-utils.test.ts` | `DONE` |
| **T4** | `Anchor` | 扩展 `apps/web/src/composables/useBridgeClient.ts`（新增 `theses` ref 与 `listTheses`/`createThesis`/`updateThesis`/`deleteThesis`，`requestJson` 支持 `silent: true` 跳过 `pendingRequests`/`isLoading` 与 `apiError` 清空/写入）；更新 `apps/web/src/router.ts` 新增 `/theses` 与 `/theses/:id` 路由；扩充 `apps/web/test/use-bridge-client.test.ts` | `T1` | `dev-lite` | `pnpm exec vitest run apps/web/test/use-bridge-client.test.ts` | `DONE` |

---

## Wave 3 · HTTP API + 前端视图与入口组件（3 路并发，零文件冲突）

| Task ID | 目标仓库 | 任务内容与涉及文件 | 前置依赖 | 指派角色 | 验收命令（仓库根执行） | 状态 |
|---|---|---|---|---|---|---|
| **T5** | `Anchor` | 在 `apps/bridge/src/server/http-ws-server.ts` 鉴权门禁后注册 `GET/POST /api/theses` 与 `PATCH/DELETE /api/theses/:id`（严格 Zod 校验、405 附带标准 `Allow` 头、`no-store`）；新增 `apps/bridge/test/thesis-api.test.ts`（TC-API-01..05） | `T1`, `T2` | `dev-pro` | `pnpm exec vitest run apps/bridge/test/thesis-api.test.ts apps/bridge/test/http-ws-security.test.ts` | `DONE` |
| **T6** | `Anchor` | 新增独立组件 `apps/web/src/components/SaveThesisDialog.vue`（预填编辑、字数/条数上限提示、同步加入自选）与 `apps/web/src/components/ThesisLibraryView.vue`（左列表筛选检索 + 右详情「当时 vs 现在」对照、假设状态乐观切换、失效红线、一键 AI 复核、归档复盘表单、孤儿研报容错与移动端自适应） | `T1`, `T3` | `dev-pro` | `pnpm --filter @anchor/web typecheck` | `DONE` |
| **T7** | `Anchor` | 改造既有入口组件：`apps/web/src/components/SidebarNav.vue`（新增「投研逻辑库」入口与活跃计数徽标）、`apps/web/src/components/WatchlistPanel.vue`（`flex-col` 双行独立兄弟 `<button>` 防嵌套与 hover 遮挡、保留 `[title="当日涨跌幅"]`、`openThesis(thesis.id)`）、`apps/web/src/components/ReportReader.vue`（非 Plan 研报底部工具栏新增「沉淀逻辑卡」按钮）、`apps/web/src/components/ConversationTurn.vue`（透传 `@save-thesis`） | `T1`, `T3` | `dev-lite` | `pnpm exec vitest run apps/web/test/watchlist-ui.test.ts apps/web/test/report-reader.test.ts` | `DONE` |

---

## Wave 4 · 主视图装配、全量测试、E2E 与文档收口

| Task ID | 目标仓库 | 任务内容与涉及文件 | 前置依赖 | 指派角色 | 验收命令（仓库根执行） | 状态 |
|---|---|---|---|---|---|---|
| **T8** | `Anchor` | 在 `apps/web/src/App.vue` 装配 `/theses` 视图切换（兼容 `useOptionalRouter()`）、`onMounted` 静默拉取 `listTheses({ silent: true })`、`conversation-header`「沉淀逻辑卡」按钮、`SaveThesisDialog` 联调与「一键 AI 复核」新建会话流；新增 `apps/web/test/thesis-ui.test.ts`（TC-FE-C1..C6）；在 `e2e/workbench.spec.ts` 新增 TC-E2E-01..02；同步更新 `Anchor/AGENTS.md` 与 `docs/designs/acp-financial-workbench-design.md` | `T4`, `T5`, `T6`, `T7` | `dev-pro` | `pnpm typecheck && pnpm build && pnpm lint && pnpm test && pnpm test:coverage && pnpm test:e2e` | `DONE` |

---

## 最终交付门禁（Definition of Done）

所有 Task 进入 `DONE` 后，必须在合并前确认：
1. `pnpm typecheck && pnpm build && pnpm lint` 零错误零告警；
2. `pnpm test` 全量通过；`pnpm test:coverage` 核心安全与数据模块（含 `repository.ts`）分支覆盖率 **>= 85%**；
3. `pnpm test:e2e`（Playwright + Mock ACP）全量通过，含 `TC-E2E-01` 与 `TC-E2E-02`；
4. 零新增第三方依赖、零底层协议黑话。
