import {
  formatCompact,
  formatDateTime,
  formatMultiple,
  formatNumber,
  formatPercent,
  formatPrice,
  isFiniteNumber,
} from "@/utils/format";

export interface MetricHelp {
  title: string;
  summary: string;
  anchor?: string;
}

const METRIC_GLOSSARY: Record<string, MetricHelp> = {
  市值: {
    title: "总市值 (Market Cap)",
    summary: "公司当前股价乘以总股本，代表市场给这家公司的整体定价体量。",
    anchor: "参考：>2000 亿美元为超大盘巨头，100~2000 亿为大盘股。",
  },
  "市盈率 (TTM)": {
    title: "滚动市盈率 (Trailing P/E)",
    summary: "当前股价除以过去 12 个月每股收益，可粗略理解为“按当前盈利几年回本”。",
    anchor: "参考：成熟蓝筹常见 15×~25×，高成长科技股常在 30× 以上，需结合增速与同行对比。",
  },
  "52周最低 / 最高": {
    title: "52 周价格区间",
    summary: "过去一年内的最低价与最高价，用于快速判断当前股价处于年内高位还是低位。",
  },
  最大回撤: {
    title: "最大回撤 (Max Drawdown)",
    summary: "统计期内从最高点跌到后续最低点的最大幅度，衡量“最坏情况下可能承受的账面浮亏”。",
    anchor: "参考：大盘指数常见 10%~20%，高波动成长股可能超过 30%。",
  },
  历史最大回撤: {
    title: "历史最大回撤 (Max Drawdown)",
    summary: "基于冻结历史收盘价计算的最高点到最低点最大跌幅，用于衡量历史极端下行风险。",
  },
  年化波动率: {
    title: "年化波动率 (Annualized Volatility)",
    summary: "股价收益率的年化标准差，数值越高表示价格上下震荡越剧烈。",
    anchor: "参考：美股大盘常年约 15%~20%，热门科技股常在 35%~60%。",
  },
  历史年化波动率: {
    title: "历史年化波动率",
    summary: "基于冻结历史收盘价计算的年化价格波动幅度，越高代表短期走势越颠簸。",
  },
  "单日 VaR (95%)": {
    title: "单日在险价值 (95% VaR)",
    summary:
      "在 95% 的正常交易日里，单日最大预计亏损不会超过该百分比（剩下 5% 的极端日可能跌得更多）。",
  },
  "历史单日 VaR (95%)": {
    title: "历史单日在险价值 (95% VaR)",
    summary: "基于历史收益分布估算的 95% 置信度单日最大常规跌幅。",
  },
  "单日预期损失 (95%)": {
    title: "条件风险价值 (Expected Shortfall)",
    summary: "当真的发生那 5% 的极端大跌日时，平均单日可能跌去的幅度，比 VaR 更关注尾部风险。",
  },
  "历史单日预期损失 (95%)": {
    title: "历史单日预期损失 (95% ES)",
    summary: "基于历史数据估算的极端尾部交易日平均跌幅。",
  },
  夏普比率: {
    title: "夏普比率 (Sharpe Ratio)",
    summary: "每承担 1 单位波动风险所换取的超额收益，越高代表“性价比”越好。",
    anchor: "参考：>1.0 为良好，>2.0 为优秀，<0 表示跑输无风险利率。",
  },
  加权资本成本: {
    title: "加权平均资本成本 (WACC)",
    summary: "公司综合股权与债权融资的资金成本，在 DCF 估值中用作未来现金流的折现率。",
  },
  终值占比: {
    title: "终值占比 (Terminal Value Share)",
    summary: "DCF 估值中来自预测期之后的永续价值占比，过高说明估值对长期假设非常敏感。",
  },
  相关系数: {
    title: "相关系数 (Correlation)",
    summary: "衡量两个资产涨跌同步程度，范围 -1 到 +1。接近 0 或负数更有分散风险的效果。",
  },
  营收: {
    title: "营业收入 (Revenue)",
    summary: "公司在财报期内通过主营业务赚取的总收入，反映业务规模与增长动能。",
  },
  净利润: {
    title: "净利润 (Net Income)",
    summary: "扣除所有成本、费用与税项后的最终盈利，是衡量盈利能力的核心指标。",
  },
  经营现金流: {
    title: "经营现金流 (Operating Cash Flow)",
    summary: "主营业务实际收进来的真金白银，通常比账面净利润更能反映盈利质量。",
  },
  资本开支: {
    title: "资本开支 (CapEx)",
    summary:
      "公司用于购买厂房、服务器、芯片等长期资产的投入；经营现金流减去资本开支即为自由现金流。",
  },
  远期市盈率: {
    title: "远期市盈率 (Forward P/E)",
    summary: "当前股价除以分析师预测的未来 12 个月每股收益，反映市场对未来盈利增长的定价。",
  },
  市净率: {
    title: "市净率 (P/B)",
    summary: "股价除以每股净资产，常用于评估银行、周期股或重资产公司的估值贵贱。",
  },
  市销率: {
    title: "市销率 (P/S)",
    summary: "总市值除以营业收入，常用于评估尚未稳定盈利的高成长科技公司。",
  },
  "EV/EBITDA": {
    title: "企业价值倍数 (EV/EBITDA)",
    summary: "把公司市值加上净债务后除以息税折旧摊销前利润，便于跨公司比较不受资本结构影响。",
  },
  ROE: {
    title: "净资产收益率 (ROE)",
    summary: "净利润除以股东权益，衡量公司用股东的钱赚钱的效率。",
    anchor: "参考：长期稳定在 15% 以上通常代表具备较强护城河。",
  },
  ROIC: {
    title: "投入资本回报率 (ROIC)",
    summary: "衡量公司用全部投入资金（股权+债权）创造税后营业利润的效率，高于 WACC 才算创造价值。",
  },
  Beta: {
    title: "贝塔系数 (Beta)",
    summary: "衡量个股相对大盘（如标普 500）的波动弹性：1 表示同步，>1 表示比大盘涨跌更猛。",
  },
  Alpha: {
    title: "阿尔法 (Alpha)",
    summary: "扣除市场整体波动后，标的或组合额外跑赢基准的超额收益。",
  },
  索提诺比率: {
    title: "索提诺比率 (Sortino Ratio)",
    summary: "夏普比率的改进版，只惩罚“下跌波动”而不惩罚上涨波动，更能反映真实下行性价比。",
  },
  卡玛比率: {
    title: "卡玛比率 (Calmar Ratio)",
    summary: "年化收益率除以最大回撤，衡量“每承受 1% 最大浮亏能换来多少年化回报”。",
  },
  RSI: {
    title: "相对强弱指标 (RSI)",
    summary: "衡量近期涨跌动能的 0~100 指标：通常 >70 偏超买（短期涨太急），<30 偏超卖。",
  },
  MACD: {
    title: "指数平滑异同移动平均线 (MACD)",
    summary: "通过快慢均线差值判断趋势强弱与拐点，金叉偏多、死叉偏弱。",
  },
  布林带: {
    title: "布林带 (Bollinger Bands)",
    summary: "由均线及上下两倍标准差构成的通道，价格触及上轨偏热、触及下轨偏冷。",
  },
  自由现金流: {
    title: "自由现金流 (FCF)",
    summary: "经营现金流减去资本开支后真正可自由分配（分红、回购、还债）的现金。",
  },
  毛利率: {
    title: "毛利率 (Gross Margin)",
    summary: "（营收 - 营业成本）/ 营收，直接反映产品定价权与竞争壁垒。",
  },
  净利率: {
    title: "净利率 (Net Margin)",
    summary: "净利润占营业收入的比例，衡量最终落袋为安的赚钱能力。",
  },
  股息率: {
    title: "股息率 (Dividend Yield)",
    summary: "每年每股分红除以当前股价，类似“买股票吃利息”的年化现金回报率。",
  },
  净债务: {
    title: "净债务 (Net Debt)",
    summary: "有息负债减去现金及等价物；为正说明负债多于现金，为负则说明公司持有净现金。",
  },
  信用利差: {
    title: "信用利差 (Credit Spread)",
    summary: "企业债收益率高出同期限国债的部分，利差走阔说明市场对违约风险的担忧升温。",
  },
  "2s10s 利差": {
    title: "美债 10 年与 2 年期利差 (2s10s)",
    summary: "10 年期减 2 年期国债收益率；长期倒挂（为负）历史上常被视为经济衰退预警信号。",
  },
  VIX: {
    title: "波动率指数 / 恐慌指数 (VIX)",
    summary: "反映市场对标普 500 未来 30 天波动的预期，数值飙升通常对应市场恐慌抛售。",
    anchor: "参考：<15 偏平静，20~30 波动放大，>30 往往处于明显恐慌期。",
  },
  核心PCE: {
    title: "核心 PCE 通胀",
    summary: "剔除食品和能源后的个人消费支出物价指数，是美联储最看重的官方通胀指标（目标 2%）。",
  },
};

export function lookupMetricHelp(label: string): MetricHelp | undefined {
  const trimmed = label.trim();
  if (METRIC_GLOSSARY[trimmed]) return METRIC_GLOSSARY[trimmed];
  const upper = trimmed.toUpperCase();
  for (const [key, help] of Object.entries(METRIC_GLOSSARY)) {
    if (key.toUpperCase() === upper) return help;
  }
  if (/^RSI(?:_\d+)?$/i.test(trimmed)) return METRIC_GLOSSARY.RSI;
  if (/PE|市盈率/i.test(trimmed)) return METRIC_GLOSSARY["市盈率 (TTM)"];
  if (/PB|市净率/i.test(trimmed)) return METRIC_GLOSSARY.市净率;
  if (/PS|市销率/i.test(trimmed)) return METRIC_GLOSSARY.市销率;
  if (/WACC|加权.*资本成本/i.test(trimmed)) return METRIC_GLOSSARY.加权资本成本;
  if (/FCF|自由现金流/i.test(trimmed)) return METRIC_GLOSSARY.自由现金流;
  return undefined;
}

const PAYLOAD_FIELD_LABELS: Record<string, string> = {
  symbol: "标的代码",
  ticker: "标的代码",
  shortName: "公司简称",
  longName: "公司全称",
  name: "名称",
  price: "最新价",
  regularMarketPrice: "最新价",
  changePercent: "涨跌幅",
  marketCap: "总市值",
  currency: "计价币种",
  trailingPE: "市盈率 (TTM)",
  forwardPE: "远期市盈率",
  fiftyTwoWeekLow: "52周最低价",
  fiftyTwoWeekHigh: "52周最高价",
  asOf: "数据截止时间",
  sourceUrl: "来源地址",
  from: "起始日期",
  to: "截止日期",
  observations: "样本交易日数",
  total_return_pct: "区间总收益率",
  annualized_return_pct: "年化收益率",
  volatility_pct: "年化波动率",
  volatility_20d_pct: "20日波动率",
  var_95_1d_pct: "单日 VaR (95%)",
  shortfall_95_1d_pct: "单日预期损失 (95%)",
  sharpe: "夏普比率",
  "max_drawdown.depth_pct": "最大回撤",
  "max_drawdown.peak_date": "回撤高点日期",
  "max_drawdown.trough_date": "回撤低点日期",
  wacc_pct: "加权资本成本 (WACC)",
  cost_of_equity_pct: "权益资本成本",
  after_tax_cost_of_debt_pct: "税后债务成本",
  terminal_share_pct: "终值占比",
  vs_market_cap_pct: "相对当前市值偏差",
  enterprise_value: "企业价值 (EV)",
  equity_value: "股权价值",
  implied_share_price: "隐含每股价值",
  reason: "原因说明",
  error: "错误信息",
  message: "说明",
};

const HIDDEN_PAYLOAD_KEYS = new Set([
  "marketTimeKnown",
  "marketSymbolKnown",
  "riskPriceHistoryEvidenceId",
  "inputEvidenceIds",
  "perYear",
]);

export function humanizePayloadField(
  rawKey: string,
  rawValue: string | number,
  currency?: string,
): { label: string; value: string; hidden: boolean } {
  const leaf = rawKey.split(".").at(-1) ?? rawKey;
  if (HIDDEN_PAYLOAD_KEYS.has(rawKey) || HIDDEN_PAYLOAD_KEYS.has(leaf)) {
    return { label: rawKey, value: String(rawValue), hidden: true };
  }
  const label = PAYLOAD_FIELD_LABELS[rawKey] ?? PAYLOAD_FIELD_LABELS[leaf] ?? rawKey;
  if (typeof rawValue === "number" && isFiniteNumber(rawValue)) {
    if (
      [
        "marketCap",
        "enterprise_value",
        "equity_value",
        "revenue",
        "netIncome",
        "operatingCashFlow",
        "capex",
        "totalDebt",
        "cash",
      ].includes(leaf)
    ) {
      return { label, value: formatCompact(rawValue, currency ?? ""), hidden: false };
    }
    if (
      [
        "price",
        "regularMarketPrice",
        "fiftyTwoWeekLow",
        "fiftyTwoWeekHigh",
        "implied_share_price",
      ].includes(leaf)
    ) {
      return { label, value: formatPrice(rawValue, currency), hidden: false };
    }
    if (leaf === "changePercent" || leaf.endsWith("_pct") || rawKey.endsWith("_pct")) {
      return { label, value: formatPercent(rawValue, leaf === "changePercent"), hidden: false };
    }
    if (["trailingPE", "forwardPE"].includes(leaf)) {
      return { label, value: formatMultiple(rawValue), hidden: false };
    }
    return { label, value: formatNumber(rawValue), hidden: false };
  }
  if (typeof rawValue === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawValue)) {
    return { label, value: formatDateTime(rawValue), hidden: false };
  }
  return { label, value: String(rawValue), hidden: false };
}
