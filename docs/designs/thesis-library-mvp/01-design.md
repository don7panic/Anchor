# P3 · 个人投研资产库 MVP（Thesis Library）技术设计文档

- **Feature Slug**: `thesis-library-mvp`
- **基线仓库**: `Anchor`（分支 `main`，基于 `SCHEMA_USER_VERSION = 6`）
- **状态**: Stage 2 · Design Review (1/1) 修订定稿
- **约束基线**: 严格遵循 `Anchor/AGENTS.md`（Monorepo DAG、SQLite WAL/FK、回环鉴权/CSRF、XSS 清洗、币种严格隔离、零新增第三方依赖、禁用 Pinia、面向用户零底层黑话）

---

## 1. 背景与目标

当前 Anchor 已具备完整的单次/多轮研报生成、证据账本冻结与自选观察能力，但研报读完即止，缺少「投研资产沉淀 → 逻辑持续跟踪 → AI 复核验证 → 归档复盘闭环」。

本 MVP 目标（最小闭环、零过度设计）：
1. **研报一键沉淀 Thesis Card**：从已完成非 Plan 研报自动提取标的、评级、核心逻辑、关键假设、失效红线及研判基准价/币种/时点，允许用户微调并保存至本地 SQLite，并可选同步加入自选观察。
2. **自选股旁克制跟踪**：在 `WatchlistPanel` 每只自选股旁克制展示最近更新的 1 条活跃逻辑卡评级徽标及「研判至今涨跌幅」（严格同币种校验），点击直达该标的逻辑卡。
3. **独立投研逻辑库视图（`/theses`）**：
   - 左栏：活跃 / 已归档筛选 + 标的/逻辑检索；
   - 右栏：「当时 vs 现在」行情与涨跌幅对照 + 逐条假设状态切换（`验证中 / 已兑现 / 受挑战 / 已证伪`）+ 失效红线展示 + **一键 AI 复核**（发起携带原逻辑与假设状态的新研究会话）+ **归档并复盘**（归因分类 + 复盘教训）。

### 非目标（Out of Scope）
- 不改造 ACP / MCP 协议与后端 Agent 工具集；
- 不将自选股（`localStorage`）迁移至 SQLite；
- 不引入多用户同步、云端存储、跨币种汇率换算或第三方依赖。

---

## 2. 共享契约设计（`packages/shared`）

遵守 Monorepo DAG，`packages/shared` 仅依赖 `zod`。新增 `packages/shared/src/thesis.ts` 并在 `packages/shared/src/index.ts` 导出 `export * from "./thesis.js";`。

### 2.1 枚举与基础校验

```ts
// packages/shared/src/thesis.ts
import { z } from "zod";
import { marketCurrencySchema, marketSymbolSchema } from "./market.js";

// 去除控制字符（保留 \n 用于多行文本，单行文本去除所有控制字符）
const CONTROL_CHARS_SINGLE_LINE = /[\u0000-\u001f\u007f]/g;
const CONTROL_CHARS_MULTI_LINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function sanitizeSingleLine(value: string): string {
  return value.replace(CONTROL_CHARS_SINGLE_LINE, " ").replace(/\s+/g, " ").trim();
}

export function sanitizeMultiLine(value: string): string {
  return value.replace(CONTROL_CHARS_MULTI_LINE, "").trim();
}

const singleLineText = (max: number) =>
  z.string().transform(sanitizeSingleLine).pipe(z.string().min(1).max(max));

const optionalSingleLineText = (max: number) =>
  z
    .string()
    .transform(sanitizeSingleLine)
    .pipe(z.string().max(max))
    .transform((v) => (v.length > 0 ? v : null));

const multiLineText = (max: number) =>
  z.string().transform(sanitizeMultiLine).pipe(z.string().min(1).max(max));

const optionalMultiLineText = (max: number) =>
  z
    .string()
    .transform(sanitizeMultiLine)
    .pipe(z.string().max(max))
    .transform((v) => (v.length > 0 ? v : null));

export const thesisRatingSchema = z.enum(["buy", "hold", "avoid", "neutral"]);
export type ThesisRating = z.infer<typeof thesisRatingSchema>;

export const thesisStatusSchema = z.enum(["active", "archived"]);
export type ThesisStatus = z.infer<typeof thesisStatusSchema>;

export const thesisAssumptionStatusSchema = z.enum([
  "pending",     // 验证中
  "confirmed",   // 已兑现
  "challenged",  // 受挑战
  "invalidated", // 已证伪
]);
export type ThesisAssumptionStatus = z.infer<typeof thesisAssumptionStatusSchema>;

export const thesisReviewOutcomeSchema = z.enum([
  "right_logic_profit", // 逻辑对赚钱
  "lucky_profit",       // 运气好赚钱
  "wrong_logic_loss",   // 逻辑错亏钱
  "discipline_breach",  // 纪律未执行
]);
export type ThesisReviewOutcome = z.infer<typeof thesisReviewOutcomeSchema>;

export const thesisAssumptionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    text: singleLineText(300),
    status: thesisAssumptionStatusSchema.default("pending"),
    note: optionalSingleLineText(300).nullable().optional(),
  })
  .strict();
export type ThesisAssumption = z.infer<typeof thesisAssumptionSchema>;
```

### 2.2 核心实体与 API 请求/响应 Schema

```ts
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(date);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  }, "日期格式无效");

// 与 packages/shared/src/evidence.ts 的 observationTime 保持一致，兼容纯日期 YYYY-MM-DD 与带时区 RFC3339 时间戳
export const thesisBaselineAtSchema = z.union([dateOnly, z.string().datetime({ offset: true })]);

export const thesisSymbolSchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(marketSymbolSchema);

export const thesisSchema = z
  .object({
    id: z.string().min(1).max(64),
    symbol: marketSymbolSchema,
    name: z.string().min(1).max(200).nullable(),
    rating: thesisRatingSchema,
    coreClaim: z.string().min(1).max(1000),
    assumptions: z.array(thesisAssumptionSchema).max(10),
    killCriteria: z.array(z.string().min(1).max(300)).max(10),
    baselinePrice: z.number().finite().positive().nullable(),
    baselineCurrency: marketCurrencySchema.nullable(),
    baselineAt: thesisBaselineAtSchema.nullable(),
    sourceSessionId: z.string().min(1).max(128).nullable(),
    sourceTurnId: z.string().min(1).max(128).nullable(),
    status: thesisStatusSchema,
    reviewOutcome: thesisReviewOutcomeSchema.nullable(),
    reviewNote: z.string().max(2000).nullable(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
export type ThesisRecord = z.infer<typeof thesisSchema>;

export const createThesisRequestSchema = z
  .object({
    symbol: thesisSymbolSchema,
    name: optionalSingleLineText(200).nullable().optional(),
    rating: thesisRatingSchema,
    coreClaim: multiLineText(1000),
    assumptions: z.array(thesisAssumptionSchema).max(10).default([]),
    killCriteria: z.array(singleLineText(300)).max(10).default([]),
    baselinePrice: z.number().finite().positive().nullable().optional(),
    baselineCurrency: marketCurrencySchema.nullable().optional(),
    baselineAt: thesisBaselineAtSchema.nullable().optional(),
    sourceSessionId: z.string().trim().min(1).max(128).nullable().optional(),
    sourceTurnId: z.string().trim().min(1).max(128).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasPrice = data.baselinePrice !== undefined && data.baselinePrice !== null;
    const hasCurrency = data.baselineCurrency !== undefined && data.baselineCurrency !== null;
    if (hasPrice !== hasCurrency) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "基准价与基准币种必须同时提供或同时为空",
        path: [hasPrice ? "baselineCurrency" : "baselinePrice"],
      });
    }
    const ids = new Set<string>();
    for (const item of data.assumptions) {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "假设 ID 不得重复",
          path: ["assumptions"],
        });
        break;
      }
      ids.add(item.id);
    }
  });
export type CreateThesisRequest = z.infer<typeof createThesisRequestSchema>;

export const updateThesisRequestSchema = z
  .object({
    name: optionalSingleLineText(200).nullable().optional(),
    rating: thesisRatingSchema.optional(),
    coreClaim: multiLineText(1000).optional(),
    assumptions: z.array(thesisAssumptionSchema).max(10).optional(),
    killCriteria: z.array(singleLineText(300)).max(10).optional(),
    status: thesisStatusSchema.optional(),
    reviewOutcome: thesisReviewOutcomeSchema.nullable().optional(),
    reviewNote: optionalMultiLineText(2000).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Object.values(data).every((v) => v === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "至少需要提供一个更新字段",
      });
    }
    if (data.assumptions) {
      const ids = new Set<string>();
      for (const item of data.assumptions) {
        if (ids.has(item.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "假设 ID 不得重复",
            path: ["assumptions"],
          });
          break;
        }
        ids.add(item.id);
      }
    }
  });
export type UpdateThesisRequest = z.infer<typeof updateThesisRequestSchema>;

export const listThesesResponseSchema = z
  .object({
    theses: z.array(thesisSchema),
  })
  .strict();
export type ListThesesResponse = z.infer<typeof listThesesResponseSchema>;

export const thesisResponseSchema = z
  .object({
    thesis: thesisSchema,
  })
  .strict();
export type ThesisResponse = z.infer<typeof thesisResponseSchema>;

export const deleteThesisResponseSchema = z
  .object({
    id: z.string().min(1),
    deleted: z.boolean(),
  })
  .strict();
export type DeleteThesisResponse = z.infer<typeof deleteThesisResponseSchema>;
```

---

## 3. 后端持久化与平滑迁移（`apps/bridge/src/db/`）

### 3.1 Schema 升级（`apps/bridge/src/db/schema.ts`）

- 将 `SCHEMA_USER_VERSION` 从 `6` 升级为 `7`。
- 在 `SCHEMA_DDL` 末尾追加 `theses` 表及索引（`CREATE TABLE IF NOT EXISTS`）：

```sql
CREATE TABLE IF NOT EXISTS theses (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT,
  rating TEXT NOT NULL CHECK(rating IN ('buy','hold','avoid','neutral')),
  core_claim TEXT NOT NULL,
  assumptions_json TEXT NOT NULL DEFAULT '[]',
  kill_criteria_json TEXT NOT NULL DEFAULT '[]',
  baseline_price REAL,
  baseline_currency TEXT,
  baseline_at TEXT,
  source_session_id TEXT REFERENCES research_sessions(id) ON DELETE SET NULL,
  source_turn_id TEXT REFERENCES session_turns(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  review_outcome TEXT CHECK(review_outcome IS NULL OR review_outcome IN ('right_logic_profit','lucky_profit','wrong_logic_loss','discipline_breach')),
  review_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_theses_status_updated
  ON theses (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_theses_symbol_status_updated
  ON theses (symbol, status, updated_at DESC);
```

### 3.2 零破坏性迁移策略（修复 Stage 1 排雷发现）

在 `initDatabase()`（`apps/bridge/src/db/schema.ts:297`）拆分迁移门槛，同时将 `migrateV5ToV6(db)` 内部（`schema.ts:222`）显式固定为 `db.pragma("user_version = 6")`（避免 v1..v5 迁移时直接跳到 `SCHEMA_USER_VERSION` 跳过后续步骤）：

```ts
// migrateV5ToV6(db) 内部：
db.pragma("user_version = 6");

// initDatabase() 末尾：
if (currentVersion > 0 && currentVersion < 6) {
  migrateV5ToV6(db);
}
if (currentVersion > 0 && currentVersion < SCHEMA_USER_VERSION) {
  // SCHEMA_DDL 已幂等创建 theses 表及索引，此处仅提升版本并校验外键完整性
  db.pragma(`user_version = ${SCHEMA_USER_VERSION}`);
  const fkViolations = db.pragma("foreign_key_check") as unknown[];
  if (fkViolations.length > 0) {
    throw new Error(`Foreign key check failed after v7 migration: ${JSON.stringify(fkViolations)}`);
  }
}
```

迁移兼容性保证：
- **v0 新库**：直接执行 `SCHEMA_DDL`（含 `theses`）并设 `user_version = 7`；
- **v1..v5 旧库**：按原路径先升至 v6，再无缝执行 `< 7` 步升至 v7；
- **v6 既有 `~/.anchor/anchor.db`**：跳过 `migrateV5ToV6`（不重建任何旧表），仅幂等建 `theses` 表及索引、设 `user_version = 7` 并执行 `PRAGMA foreign_key_check`；
- **`> 7` 未来版本**：继续抛出 `Unsupported database schema user_version` 并安全关闭句柄。

### 3.3 Repository 接口（`apps/bridge/src/db/repository.ts`）

在 `AnchorRepository` 中新增方法（保持分支覆盖率 >= 85%）：
- `listTheses(filters?: { status?: ThesisStatus; symbol?: string }): ThesisRecord[]`
  - 默认按 `updated_at DESC, created_at DESC` 排序；
  - 支持按 `status`（`active`/`archived`）与 `symbol`（精确大写匹配）可选过滤。
- `getThesis(id: string): ThesisRecord | null`
- `createThesis(input: CreateThesisInput): ThesisRecord`
  - ID 生成：`thesis_${randomUUID().replace(/-/g, "").slice(0, 12)}`；
  - 孤儿会话容错：
    - 若传入 `sourceSessionId` 但 `research_sessions` 中不存在，则将 `sourceSessionId` 与 `sourceTurnId` **一并置为 `null`**；
    - 若 `sourceSessionId` 为 `null`/`undefined`，无论是否传入 `sourceTurnId` 均将 `sourceTurnId` 强制置为 `null`；
    - 若 `sourceSessionId` 有效但 `sourceTurnId` 在 `session_turns` 中不存在或不属于该 `sourceSessionId`，将 `sourceTurnId` 置为 `null`（避免 FK 违反或跨会话错挂）；
  - 当 `baselinePrice` 与 `baselineCurrency` 有效且未传 `baselineAt` 时，默认回填 `now()`。
- `updateThesis(id: string, patch: UpdateThesisRequest, now?: string): ThesisRecord | null`
  - 若目标不存在返回 `null`；
  - 状态联动规则：
    - `status: "archived"`：若原本非 `archived`，写入 `archived_at = now`；
    - `status: "active"`：重新激活时清空 `archived_at = null`（保留历史 `review_outcome` / `review_note` 或按 patch 更新）；
  - 每次更新均刷新 `updated_at = now`。
- `deleteThesis(id: string): boolean`
  - 返回 `changes > 0`。
- 行反序列化容错：`assumptions_json` / `kill_criteria_json` 解析时通过 Zod 校验，异常 JSON 安全降级为 `[]`，防止脏数据阻塞列表加载。

---

## 4. HTTP REST API 设计（`apps/bridge/src/server/http-ws-server.ts`）

所有路由注册在 `handleApiRequest` 鉴权门禁（`http-ws-server.ts:723-734`）之后，自动继承：
- 严格回环 `Host: 127.0.0.1:<port>`；
- `POST` / `PATCH` / `DELETE` 强制校验同源 `Origin`（防跨站 CSRF）；
- `HttpOnly; SameSite=Strict` 会话 Cookie 校验（未登录返回 `401 + X-Anchor-Auth: session-required`）；
- 响应头统一 `Cache-Control: no-store`；
- JSON 请求体上限 1 MiB（`readJsonBody`）。

### 4.1 端点明细

| 方法与路径 | 查询/请求体 | 响应 | 错误码 |
|---|---|---|---|
| `GET /api/theses` | 可选 `?status=active\|archived&symbol=AAPL` | `200` `{ theses: ThesisRecord[] }` | `400` 非法查询参数 |
| `POST /api/theses` | `CreateThesisRequest`（Zod 严格校验） | `201` `{ thesis: ThesisRecord }` | `400` 校验失败 / `413` 体积超限 |
| `PATCH /api/theses/:id` | `UpdateThesisRequest`（Zod 严格校验） | `200` `{ thesis: ThesisRecord }` | `400` 路径或字段非法 / `404` 逻辑卡不存在 |
| `DELETE /api/theses/:id` | 无 | `200` `{ id, deleted: true }` | `400` 路径非法 / `404` 逻辑卡不存在 |

- 仅允许上述 HTTP 方法，其余返回 `405 Method Not Allowed` 并附带标准 `Allow` 响应头（`/api/theses` 返回 `Allow: GET, POST`；`/api/theses/:id` 返回 `Allow: PATCH, DELETE`）。
- 路由匹配：
  - `pathname === "/api/theses"` → `GET` / `POST`
  - `/^\/api\/theses\/([^/]+)$/.exec(pathname)` → `PATCH` / `DELETE`（使用 `decodePathParam` 解码 `:id`）
- Zod 校验失败统一返回 `400 { error: <简洁中文原因> }`，不泄露内部堆栈或 SQL 错误。

---

## 5. 前端架构与交互设计（`apps/web`）

严格遵循 Vue 3 (`<script setup lang="ts">`) + Tailwind CSS + shadcn-vue + 纯 Composition API Composable（**严禁引入 Pinia**）。

### 5.1 路由与视图切换（`apps/web/src/router.ts` & `apps/web/src/App.vue`）

- 在 `router.ts` 新增路由：
  - `{ path: "/theses", name: "theses", component: EmptyView }`
  - `{ path: "/theses/:id", name: "thesis-detail", component: EmptyView }`
- 兼容无 Router 测试环境（`useOptionalRouter()`，与 `isSettingsPage` 同构）：
  - `isThesesPage = computed(() => (route ? route.name === "theses" || route.name === "thesis-detail" : thesesViewOpen.value))`
  - `activeThesisId` 优先读取 `route.params.id`，无路由时读本地 `selectedThesisId` ref。
- `App.vue` 布局：
  - 进入 `/theses` 时**保留左侧 `SidebarNav`**（桌面端可随时切换回任意历史研究或自选股，移动端通过顶部汉堡菜单打开侧边栏），主工作区渲染 `<ThesisLibraryView />`。

### 5.2 状态管理与 API 封装（`apps/web/src/composables/useBridgeClient.ts`）

- 在 `BridgeClient` 新增响应式状态与方法：
  - `theses: Ref<ThesisRecord[]>`（按 `updatedAt` 降序维护）
  - `listTheses(options?: { status?: ThesisStatus; symbol?: string; silent?: boolean }): Promise<ThesisRecord[]>`
  - `createThesis(req: CreateThesisRequest): Promise<ThesisRecord>`
  - `updateThesis(id: string, req: UpdateThesisRequest): Promise<ThesisRecord>`
  - `deleteThesis(id: string): Promise<DeleteThesisResponse>`
- **静默拉取防污染红线**：
  - `requestJson()` 增加可选参数 `silent?: boolean`（默认 `false`），当 `silent: true` 时同时跳过 `pendingRequests`/`isLoading` 计数变更与 `apiError.value` 清空/写入，彻底避免后台静默拉取干扰前台主流程加载态与错误提示；
  - `App.vue` 在 `onMounted` 中调用 `void bridge.listTheses({ silent: true }).catch(() => [])`，确保既有未 stub `/api/theses` 的 UI 单测不会因 `apiError` 或 `isLoading` 被污染而误报失败。

### 5.3 研报一键提取器（`apps/web/src/utils/thesis-extractor.ts`）

纯函数 `extractThesisDraftFromReport(input: { bundle: ReportBundle; session?: ResearchSession | null; turnId?: string | null; fallbackQuote?: MarketQuote | null }): ThesisDraft`：

> **长度与条数封顶不变量（防一键保存 400）**：由于 `evidence.ts` 中 `verdict.summary` / `claim.text` 上限为 2000 字符、`claims` 上限为 20 条，提取器在返回前**必须**对全部提取字段执行 `sanitizeSingleLine`/`sanitizeMultiLine` 清洗、按字符安全截断并封顶条数：
> - `name`：单行清洗 + 截断 `<= 200`；
> - `coreClaim`：多行清洗 + 截断 `<= 1000`；
> - `assumptions`：过滤空项后最多保留 `10` 条，每条 `text` 单行清洗 + 截断 `<= 300`；
> - `killCriteria`：过滤空项后最多保留 `10` 条，每条单行清洗 + 截断 `<= 300`。

1. **symbol & name**：
   - 优先取 `bundle.marketSnapshots` 中 `kind === "quote"` 且匹配 `session.ticker` 的项（若无匹配取首个 `quote`）；
   - 其次取 `session?.ticker`（经 `normalizeSymbol` 规范化）；
   - `name` 取自匹配的 `quote.name ?? null`（清洗截断至 200 字内）。
2. **rating**：
   - 取 `bundle.researchOverview?.verdict?.rating ?? "neutral"`。
3. **coreClaim**：
   - 优先取 `bundle.researchOverview?.verdict?.summary`；
   - 回退至 `extractQuickSummary(bundle.markdown)?.headline`；
   - 再回退至 `bundle.title` 或 `""`（由用户填写）；最终多行清洗并截断至 1000 字内。
4. **assumptions**：
   - 从 `bundle.researchOverview?.verdict?.theses` 提取（最多 10 条，每条单行清洗截断至 300 字内，生成 `id: "a1".."aN"`、`status: "pending"`）；
   - 若无 `verdict.theses`，可从 `bundle.researchOverview?.debate?.bullCase` 前 3 条回退提取（同样清洗截断）。
5. **killCriteria**：
   - 优先取 `bundle.researchOverview?.verdict?.thesisKillers` 的 `text[]`（最多 10 条，每条单行清洗截断至 300 字内）；
   - 若为空，回退取 `bundle.researchOverview?.verdict?.risks` 前 3 条 `text[]`（同样清洗截断）。
6. **baselinePrice / baselineCurrency / baselineAt**：
   - 优先取匹配 `symbol` 的冻结 `quote` snapshot（`quote.price`、`currency`、`asOf`）；
   - 次选匹配 `symbol` 的冻结 `history` snapshot 最新收盘价（`series.at(-1)?.close`、`currency`、`marketDate ?? asOf`，兼容 `YYYY-MM-DD` 与 RFC3339）；
   - 再次选 `fallbackQuote`（当前自选实时/冻结报价，须同 `symbol`）；
   - 若均缺失，则三项均置 `null`（允许无基准价沉淀，后续可仅跟踪逻辑假设）。

### 5.4 同币种涨跌幅计算工具（`apps/web/src/utils/thesis-metrics.ts`）

纯函数 `computeThesisPerformance(thesis: ThesisRecord, currentQuote: MarketQuote | null)`:
```ts
export interface ThesisPerformance {
  available: boolean;
  returnPct: number | null; // 百分比数值，如 12.34 表示 +12.34%
  reason?: "no_baseline" | "no_quote" | "currency_mismatch";
}
```
- **严格校验不变量**：
  - `thesis.baselinePrice === null || !Number.isFinite(thesis.baselinePrice) || thesis.baselinePrice <= 0 || !thesis.baselineCurrency` → `{ available: false, returnPct: null, reason: "no_baseline" }`；
  - `!currentQuote || !Number.isFinite(currentQuote.price) || currentQuote.price <= 0` → `{ available: false, returnPct: null, reason: "no_quote" }`；
  - `thesis.baselineCurrency !== currentQuote.currency` → `{ available: false, returnPct: null, reason: "currency_mismatch" }`（如 `USDT` 与 `USD` 严格隔离，绝不跨币种计算）；
  - 全部通过：`returnPct = ((currentQuote.price - thesis.baselinePrice) / thesis.baselinePrice) * 100`。

### 5.5 一键 AI 复核 Prompt 构造（`apps/web/src/utils/thesis-review-prompt.ts`）

纯函数 `buildThesisReviewPrompt(thesis: ThesisRecord, currentQuote: MarketQuote | null): string`：
- 生成面向投研分析师的中文结构化复核指令，包含：
  - 标的与名称、原研判时间、原评级、原基准价/币种（及同币种下的现价与研判至今涨跌幅，若可用）；
  - 原核心逻辑（`coreClaim`）；
  - 逐条关键假设及其当前人工标注状态（`验证中 / 已兑现 / 受挑战 / 已证伪`）；
  - 预设失效红线（`killCriteria`）；
  - 明确复核任务：拉取最新行情、财报与新闻，逐条核验每条假设是否兑现/受挑战/已证伪、检查是否触及失效红线，并给出维持/上调/下调评级建议。
- 点击「按最新数据一键复核」后，调用 `App.vue` 既有新建会话流程（`createSession({ ticker: thesis.symbol, title: `${thesis.symbol} 逻辑复核`, prompt, agentId, ... })`），自动跳转至新研究会话页。

### 5.6 新增与改动前端组件清单

1. **新增 `apps/web/src/components/SaveThesisDialog.vue`**：
   - 基于 `components/ui/dialog` 的可编辑确认弹窗；
   - 字段：标的（大写代码，必填）、名称（可选，maxlength 200）、评级选择（`买入 / 持有 / 中性 / 回避`）、核心逻辑（textarea，必填，maxlength 1000 并实时显示字数计数）、关键假设列表（支持增/删/编辑，每条 maxlength 300、上限 10 条并显示条数提示）、失效红线列表（支持增/删/编辑，每条 maxlength 300、上限 10 条并显示条数提示）、基准价/币种只读提示（若研报未含行情则提示「无基准价，仅跟踪逻辑假设」）；
   - 底部选项：`[x] 同步加入自选观察`（若标的尚未在自选股中则默认勾选，已在自选中则显示「已在自选观察中」）；
   - 提交后调用 `bridge.createThesis()`，可选触发 `watchlist.add(symbol)`，弹出 `sonner` toast 并提供「查看逻辑库」快捷操作。
2. **新增 `apps/web/src/components/ThesisLibraryView.vue`**：
   - **左栏（列表区）**：
     - 状态筛选 Segmented Tabs：`活跃中 (N)` / `已归档 (M)`；
     - 搜索框（按标的、名称或核心逻辑过滤）；
     - 逻辑卡列表项：标的代码、评级色块徽标、核心逻辑单行截断、假设状态进度摘要（如 `1/3 已兑现`）、同币种研判至今涨跌幅（或「币种不同」/省略）；
     - 空态引导：提示用户可在任意完成的研究报告顶部点击「沉淀逻辑卡」。
   - **右栏（详情区）**：
     - 顶部元信息：标的 + 名称 + 评级徽标 + 状态徽标 + 来源研报跳转链接（若 `sourceSessionId` 存在且在 `sessions` 中可点击回跳原研报；若已删除则优雅显示「原研报已移除」）；
     - **「当时 vs 现在」对照卡**：
       - 当时：研判时间、基准价 + 币种；
       - 现在：实时/冻结行情价 + 币种 + 截止时间（支持点按刷新报价）；
       - 研判至今涨跌幅：同币种下高亮展示（沿用 `text-bull` / `text-bear` 语义色）；币种不一致时明确提示「币种不一致，不计算涨跌幅」；
     - **核心逻辑块** + **逐条假设列表**：每条假设支持直接点击切换状态胶囊（`验证中 / 已兑现 / 受挑战 / 已证伪`），乐观更新并调用 `PATCH /api/theses/:id`（失败回滚 + toast 提示）；
     - **失效红线块**（警示色调展示 `killCriteria`）；
     - **操作区**：
       - 主按钮：`按最新数据一键复核`（调用 `emit('reviewThesis', thesis)` 发起复核会话）；
       - 次按钮：`归档并复盘`（活跃态展开归档复盘表单：必选归因分类 `逻辑对赚钱 / 运气好赚钱 / 逻辑错亏钱 / 纪律未执行` + 选填复盘教训 textarea；已归档态展示只读复盘结果并支持「重新激活」或「删除」）。
3. **改动 `apps/web/src/components/SidebarNav.vue`**：
   - 在顶部操作区（`新建研究`、`搜索标的与研报 ⌘K` 下方）新增克制的「投研逻辑库」入口按钮（`data-testid="open-thesis-library-btn"`），带活跃逻辑数量徽标（仅 `> 0` 时显示），激活态高亮。
4. **改动 `apps/web/src/components/WatchlistPanel.vue`**：
   - 新增可选 prop `thesesBySymbol?: ReadonlyMap<string, ThesisRecord>`（默认空 Map，保证向后兼容）；
   - 新增 emit `openThesis: [thesisId: string]`（直接传目标逻辑卡 ID，点击直达 `/theses/:id`）；
   - **DOM 层级红线（防嵌套 `<button>` 与 hover 遮挡）**：
     - 将 `<li>` 改为 `flex flex-col` 容器；
     - 顶部第一行为 `<div class="group relative flex items-center overflow-hidden rounded-xl ...">`，内部完整保留既有行情 `<button>`（**绝不修改 `[title="当日涨跌幅"]` span**）与 `absolute inset-y-0 right-0` 悬浮操作层（仅作用于行情主行，不遮挡次行逻辑卡）；
     - 若 `thesesBySymbol.get(item.symbol)` 存在，则在 `<li>` 第二行渲染独立的兄弟 `<button type="button">` 逻辑卡胶囊：展示评级短签（`买/持/中/避`）+ 同币种「研判至今涨跌幅」（带 `title="研判至今涨跌幅"`），点击触发 `emit('openThesis', thesis.id)` 直达 `/theses/:id`。
5. **改动 `apps/web/src/components/ReportReader.vue`、`apps/web/src/components/ConversationTurn.vue` & `apps/web/src/App.vue`**：
   - `App.vue` `conversation-header` 的 `header-report-actions`（`App.vue:2488`）：当 `latestCompletedTurn && latestCompletedTurn.mode !== 'plan'` 时新增「沉淀逻辑卡」按钮（`data-testid="header-save-thesis-btn"`）；
   - `ReportReader.vue` 底部 `report-toolbar`：当 `!plan` 时新增「沉淀逻辑卡」按钮（`data-testid="report-save-thesis-btn"`），emit `saveThesis`；
   - `ConversationTurn.vue`：在渲染 `<ReportReader>` 处透传 `@save-thesis="emit('saveThesis', { turnId: turn.id, bundle: turn.report })"` 至 `App.vue`，支持沉淀多轮会话中任意非 Plan 研报轮次。

---

## 6. 安全与工程红线核查

| 红线项 | 落实措施 |
|---|---|
| Monorepo DAG | `packages/shared/src/thesis.ts` 仅依赖 `zod`；`apps/web` 零导入 `@anchor/bridge` |
| SQLite WAL & FK | `theses` 外键采用 `ON DELETE SET NULL`，迁移后执行 `PRAGMA foreign_key_check` |
| 回环鉴权 & CSRF | `/api/theses*` 全部置于 `handleApiRequest` 鉴权与同源 `Origin` 门禁之后 |
| XSS & 输入边界 | Zod 清洗控制字符 + 严格长度/数组上限 + 有限正数校验；前端全部采用 Vue 文本插值与 `sanitizeDisplayText`，禁用 `v-html` |
| 币种严格隔离 | 仅当 `baselineCurrency === currentQuote.currency` 时计算研判至今涨跌幅 |
| 零底层黑话 | 全界面使用「投研逻辑库 / 沉淀逻辑卡 / 按最新数据一键复核 / 归档并复盘」，不出现 ACP/MCP/SQLite 等术语 |
| 文档同步 | Stage 4 交付前同步更新 `Anchor/AGENTS.md`（若需记录 v7 schema）与 `docs/designs/acp-financial-workbench-design.md` |
