<div align="center">

<h1>Anchor</h1>

<p><strong>本地运行的开源 AI 金融研究工作台</strong></p>

<p>
  复用你已有的 Codex / Antigravity 订阅 · 零付费金融 API 锁定 · 每个数字都可溯源
</p>

<p>
  <a href="https://www.apache.org/licenses/LICENSE-2.0"><img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" /></a>
  <a href="https://nodejs.org/"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933.svg" /></a>
  <a href="https://vuejs.org/"><img alt="Web" src="https://img.shields.io/badge/Web-Vue%203-42b883.svg" /></a>
</p>

</div>

---

直接输入一个投研问题，Anchor 会自动调度多学科研究员拉取真实行情与宏观数据、用本地量化模型完成计算，并输出一份**每个数据都附带 `[1][2]` 可点击溯源**的结构化研报。

所有研究过程、数据与凭据均保存在你的本机。Anchor 只做研究与分析，**不执行任何实盘交易**。

## 快速开始

**前提**：本机已安装 Node.js `>= 22.13`、`pnpm >= 9`，并已登录至少一个本机 AI 引擎（如 `codex` 或 `agy`）。

```bash
git clone https://github.com/don7panic/Anchor.git && cd Anchor
pnpm install
pnpm dev
```

启动后自动在浏览器打开 **http://127.0.0.1:3847/**，直接输入问题即可开始研究。

> 生产模式运行：`pnpm build && pnpm start`

## 核心亮点

- **零额外算力账单**：直接复用你本机已登录的 Codex 或 Antigravity 订阅额度，无需另买商业 LLM API Key；遇到限流可一键切换引擎从断点续跑。
- **每个数字都可核验**：所有数据与量化计算自动归档，研报中的 `[1][2]` 引用点击即可展开原始数据来源与采集时间，缺失数据与未核验引用会显式提示。
- **拒绝大模型口算**：DCF 估值、收益与最大回撤、VaR/ES、Beta/Alpha、相关矩阵、技术指标与组合优化全部由本地确定性量化引擎计算。
- **像真人分析师一样协作**：支持 **Plan 模式**先审计划再执行；遇到标的或周期不明确时，会主动弹出澄清卡片确认后再继续研究。
- **一键离线分享**：研报支持导出为独立 HTML、Markdown 或打印 PDF，无需依赖本地服务即可直接发给他人审阅。

## 投研团队与方法论

面对简单问题，Anchor 会直接取数回答；面对深度研究，主研究员会按需并行调度 4 位专家协同作业：

| 专家 | 负责领域 |
| :--- | :--- |
| **权益基本面** | 公司业务、财报与公告、盈利预期、估值倍数、同业可比、持仓与新闻 |
| **宏观策略** | 经济增长、通胀与就业、收益率曲线、信用利差、跨资产走势与预测市场赔率 |
| **量化技术** | 历史走势、动量与波动率、相关性、技术指标、因子筛选与组合优化 |
| **风险评估** | 下行与尾部风险、回撤与 Beta、事件与资产负债表隐患 |

在输入框输入 `/` 可随时调用 **16 套内置投研方法论**（支持本地 Markdown 自定义）：

| 类别 | 内置方法论 |
| :--- | :--- |
| **公司研究** | 公司速览 · 财报前瞻 · 财报复盘 · 公告精读 · 深度全分析 |
| **估值建模** | DCF 估值 · 相对估值 · 情景分析（乐观 / 基准 / 悲观） |
| **市场与宏观** | 宏观展望 · 市场简报 · 表现对比 · 行业复盘 · 技术分析 |
| **风险与组合** | 组合体检 · 风险评估 · 逻辑反方检验 |

## 数据源

开箱即用，不依赖任何付费金融数据订阅（内置免费源均采用零额外依赖的受控 HTTPS 域名白名单访问与按市场自动降级路由）：

| 数据源 | 覆盖内容 | 配置要求 |
| :--- | :--- | :--- |
| **Yahoo Finance** | 全球行情、复权历史 K 线（本地缓存）、公司画像、分析师预期、可比估值、持仓与新闻、7 组跨资产市场视图（含 VIX 期限结构） | 免配置 |
| **腾讯行情 / 东方财富** | 沪深京 A 股与港股实时报价、双列复权（不复权 + 后复权）历史 K 线（按源隔离本地缓存）、中文标的检索、A/港股五档主力资金流 | 免配置（自动路由） |
| **新浪财经（美股兜底）** | 美股不复权日线行情（Yahoo 限流或波动时自动降级兜底，诚实标注口径且不用于复权收益计算） | 免配置（自动降级） |
| **OKX / Binance 公开行情** | 加密货币 USDT 现货实时报价与历史 K 线（短超时自动降级至 Yahoo，严格区分 USDT/USD 计价） | 免配置（自动降级） |
| **FRED / BLS / 美财政部** | GDP、非农、初请失业金、核心 PCE/CPI、盈亏平衡通胀、联邦基金利率/SOFR、2s10s 利差、高收益/投资级信用利差、国债收益率曲线 | 免配置（本地缓存） |
| **Polymarket** | 央行议息、宏观与地缘事件的市场隐含赔率 | 免配置 |
| **长桥（Longbridge）** | 港/美/A 股行情、深度、期权链、资金流、财报与公告、个人持仓同步（仅只读，物理屏蔽所有交易写操作） | 可选，在设置页配置 |

## 安全与隐私

- **纯本地运行**：仅监听本机回环地址，所有会话历史与凭证均保存在本地，券商密钥隔离存储，不会暴露给 AI 进程。
- **只读原则**：券商连接器默认仅开放只读查询能力，所有下单、撤单与资金划转能力均被硬性拦截。
- **Codex 权限提示**：Codex 适配器使用本机 `agent-full-access` 模式运行，请在受信任的本地环境中使用。

## 开发与文档

- 架构与设计文档：[docs/designs/acp-financial-workbench-design.md](./docs/designs/acp-financial-workbench-design.md)
- 贡献与工程规范：[AGENTS.md](./AGENTS.md)

```bash
pnpm dev:web        # 独立前端热更新（http://127.0.0.1:5173/）
pnpm typecheck      # 类型检查
pnpm lint           # 代码规范检查
pnpm test:coverage  # 单元测试与覆盖率
pnpm test:e2e       # Playwright 端到端测试
```

<details>
<summary>开发诊断：Codex 模型目录探针（隔离运行，不发起推理）</summary>

```bash
node --input-type=module -e 'import {startAnchorBridge} from "./apps/bridge/dist/index.js"; import {mkdtempSync,rmSync} from "node:fs"; import {tmpdir} from "node:os"; import {join} from "node:path"; const dir=mkdtempSync(join(tmpdir(),"anchor-catalog-")); let b; try { b=await startAnchorBridge({port:0,dbPath:join(dir,"db"),credentialsPath:join(dir,"credentials.json")}); const r=await b.runManager.probeCatalog("dim-oauth/gpt-6.2-sol","medium"); console.log(JSON.stringify(r)); } catch(e){console.error(e.message);process.exitCode=1} finally {await b?.close();rmSync(dir,{recursive:true,force:true});}'
```

</details>

## 致谢与协议

- 采用 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) 协议开源。
- 量化计算内核与部分投研方法论骨架适配自 [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents)（Apache-2.0）。
- **免责声明**：Anchor 仅用于信息整理与研究辅助，不构成任何投资建议。
