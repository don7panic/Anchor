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
  title: "指标名称",
  price: "最新价",
  currentPrice: "最新价",
  regularMarketPrice: "最新价",
  regularMarketOpen: "当日开盘价",
  regularMarketDayHigh: "当日最高价",
  regularMarketDayLow: "当日最低价",
  regularMarketPreviousClose: "前收盘价",
  regularMarketVolume: "成交量",
  regularMarketTime: "最新行情时间",
  regularMarketChangePercent: "涨跌幅",
  averageVolume: "日均成交量",
  changePercent: "涨跌幅",
  marketCap: "总市值",
  currency: "计价币种",
  financialCurrency: "计价币种",
  quoteCurrency: "报价币种",
  "units.currency": "计价币种",
  priceBasis: "价格口径",
  trailingPE: "市盈率 (TTM)",
  forwardPE: "远期市盈率",
  pegRatio: "PEG 比率",
  priceToBook: "市净率",
  priceToSalesTrailing12Months: "市销率 (TTM)",
  bookValue: "每股净资产",
  enterpriseValue: "企业价值",
  enterpriseToEbitda: "EV/EBITDA",
  enterpriseToRevenue: "EV/营收",
  beta: "贝塔系数",
  profitMargins: "净利率",
  operatingMargins: "营业利润率",
  grossMargins: "毛利率",
  ebitdaMargins: "EBITDA 利润率",
  returnOnEquity: "净资产收益率 (ROE)",
  returnOnAssets: "总资产收益率 (ROA)",
  debtToEquity: "债务权益比",
  currentRatio: "流动比率",
  quickRatio: "速动比率",
  revenueGrowth: "营收增速",
  earningsGrowth: "盈利增速",
  earningsQuarterlyGrowth: "季度盈利增速",
  totalRevenue: "营业收入",
  grossProfits: "毛利润",
  revenuePerShare: "每股营收",
  ebitda: "EBITDA",
  freeCashflow: "自由现金流",
  operatingCashflow: "经营现金流",
  totalCash: "现金及等价物",
  totalCashPerShare: "每股现金",
  totalDebt: "总债务",
  heldPercentInstitutions: "机构持股比例",
  heldPercentInsiders: "内部人持股比例",
  sharesOutstanding: "总股本",
  floatShares: "流通股本",
  shortRatio: "空头回补天数",
  shortPercentOfFloat: "空头占流通股比例",
  targetMeanPrice: "分析师目标均价",
  targetHighPrice: "分析师目标最高价",
  targetLowPrice: "分析师目标最低价",
  targetMedianPrice: "分析师目标中位价",
  numberOfAnalystOpinions: "覆盖分析师数",
  recommendationKey: "综合评级",
  recommendationMean: "评级均值",
  dividendYield: "股息率",
  dividendRate: "每股年股息",
  payoutRatio: "派息率",
  trailingEps: "每股收益 (TTM)",
  forwardEps: "预期每股收益",
  fiftyTwoWeekLow: "52周最低价",
  fiftyTwoWeekHigh: "52周最高价",
  fiftyDayAverage: "50日均线",
  twoHundredDayAverage: "200日均线",
  sector: "所属行业板块",
  industry: "细分行业",
  country: "国家/地区",
  fullTimeEmployees: "全职员工数",
  exchange: "交易所",
  exchangeName: "交易所",
  quoteType: "证券类型",
  asOf: "数据截止时间",
  collectedAt: "采集时间",
  quoteMarketTime: "报价时间",
  sourceUrl: "来源地址",
  source: "数据源",
  from: "起始日期",
  to: "截止日期",
  dates: "观测区间日期",
  "adjusted.dates": "观测区间日期",
  possibleGapDates: "可能缺失交易日",
  missingAdjustedDates: "缺失复权日期",
  missingObservationDates: "缺失观测日期",
  excludedDates: "已排除日期",
  interval: "采样周期",
  status: "数据状态",
  lastBarStatus: "最新K线状态",
  marketDate: "行情日期",
  observationCount: "观测样本数",
  observations: "样本交易日数",
  seriesId: "序列代码",
  frequency: "发布频率",
  unit: "计量单位",
  units: "计量单位",
  observationAt: "观测日期",
  releaseAt: "发布时间",
  period: "统计期",
  requested: "请求期数",
  returned: "返回期数",
  missingPeriods: "缺失期数",
  report_date: "报告期",
  fiscal_year: "财年",
  period_type: "报告期类型",
  statement_type: "报表类型",
  indicator_name: "指标名称",
  indicator_value: "指标数值",
  yoy: "同比增速",
  cik: "SEC CIK 编号",
  entityName: "申报主体",
  form: "申报表类型",
  filed: "申报日期",
  accession: "申报流水号",
  periodEnd: "报告期末",
  fiscalYear: "财年",
  fiscalPeriod: "财期",
  revenue: "营业收入",
  grossProfit: "毛利润",
  operatingIncome: "营业利润",
  netIncome: "净利润",
  epsDiluted: "稀释每股收益",
  operatingCashFlow: "经营现金流",
  capex: "资本开支",
  freeCashFlow: "自由现金流",
  totalAssets: "总资产",
  totalLiabilities: "总负债",
  stockholdersEquity: "股东权益",
  cashAndEquivalents: "现金及等价物",
  shortTermDebt: "短期债务",
  longTermDebt: "长期债务",
  netDebt: "净债务",
  total_return_pct: "区间总收益率",
  annualized_return_pct: "年化收益率",
  volatility_pct: "年化波动率",
  volatility_20d_pct: "20日波动率",
  var_95_1d_pct: "单日 VaR (95%)",
  shortfall_95_1d_pct: "单日预期损失 (95%)",
  sharpe: "夏普比率",
  "max_drawdown.depth_pct": "最大回撤",
  "max_drawdown.peak": "回撤高点日期",
  "max_drawdown.trough": "回撤低点日期",
  "max_drawdown.recovered": "回撤修复日期",
  "max_drawdown.peak_date": "回撤高点日期",
  "max_drawdown.trough_date": "回撤低点日期",
  "best_day.date": "最大单日涨幅日期",
  "best_day.return_pct": "最大单日涨幅",
  "worst_day.date": "最大单日跌幅日期",
  "worst_day.return_pct": "最大单日跌幅",
  returns: "收益率样本数",
  count: "样本数量",
  label: "计算对象",
  last_close: "计算末日收盘价",
  sortino: "索提诺比率",
  calmar: "卡玛比率",
  correlation: "相关系数",
  beta_se: "贝塔标准误",
  r_squared: "拟合优度 (R²)",
  alpha_pct: "年化超额收益 (Alpha)",
  tracking_error_pct: "年化跟踪误差",
  information_ratio: "信息比率",
  wacc_pct: "加权资本成本 (WACC)",
  cost_of_equity_pct: "权益资本成本",
  after_tax_cost_of_debt_pct: "税后债务成本",
  equity_weight: "股权权重",
  debt_weight: "债权权重",
  terminal_share_pct: "终值占比",
  terminal_value: "永续终值",
  present_value_of_flows: "预测期现金流现值",
  present_value_of_terminal: "终值现值",
  discount_factor: "折现因子",
  present_value: "现值",
  vs_market_cap_pct: "相对当前市值偏差",
  enterprise_value: "企业价值 (EV)",
  equity_value: "股权价值",
  implied_share_price: "隐含每股价值",
  per_share: "隐含每股价值",
  reason: "原因说明",
  error: "错误信息",
  message: "说明",
};

const COMPACT_MONETARY_KEYS = new Set([
  "marketCap",
  "enterpriseValue",
  "enterprise_value",
  "equity_value",
  "totalRevenue",
  "revenue",
  "grossProfit",
  "grossProfits",
  "operatingIncome",
  "netIncome",
  "ebitda",
  "operatingCashflow",
  "operatingCashFlow",
  "freeCashflow",
  "freeCashFlow",
  "capex",
  "totalDebt",
  "shortTermDebt",
  "longTermDebt",
  "netDebt",
  "totalCash",
  "cash",
  "cashAndEquivalents",
  "totalAssets",
  "totalLiabilities",
  "stockholdersEquity",
  "terminal_value",
  "present_value_of_flows",
  "present_value_of_terminal",
  "present_value",
]);

const PRICE_KEYS = new Set([
  "price",
  "currentPrice",
  "regularMarketPrice",
  "regularMarketOpen",
  "regularMarketDayHigh",
  "regularMarketDayLow",
  "regularMarketPreviousClose",
  "fiftyTwoWeekLow",
  "fiftyTwoWeekHigh",
  "fiftyDayAverage",
  "twoHundredDayAverage",
  "implied_share_price",
  "per_share",
  "bookValue",
  "targetMeanPrice",
  "targetHighPrice",
  "targetLowPrice",
  "targetMedianPrice",
  "trailingEps",
  "forwardEps",
  "epsDiluted",
]);

const FRACTION_PERCENT_KEYS = new Set([
  "profitMargins",
  "operatingMargins",
  "grossMargins",
  "ebitdaMargins",
  "returnOnEquity",
  "returnOnAssets",
  "revenueGrowth",
  "earningsGrowth",
  "earningsQuarterlyGrowth",
  "heldPercentInstitutions",
  "heldPercentInsiders",
  "shortPercentOfFloat",
  "dividendYield",
  "payoutRatio",
  "equity_weight",
  "debt_weight",
]);

const MULTIPLE_KEYS = new Set([
  "trailingPE",
  "forwardPE",
  "enterpriseToEbitda",
  "enterpriseToRevenue",
  "priceToBook",
  "priceToSalesTrailing12Months",
  "pegRatio",
]);

const PRICE_BASIS_LABELS: Record<string, string> = {
  provider_close: "原始收盘价",
  split_dividend_adjusted: "复权收盘价",
  unadjusted: "不复权收盘价",
  unknown: "未知",
};

const HIDDEN_PAYLOAD_KEYS = new Set([
  "marketTimeKnown",
  "marketSymbolKnown",
  "riskPriceHistoryEvidenceId",
  "inputEvidenceIds",
  "priceInputs",
  "alignedPriceInputs",
  "alignmentDroppedDates",
  "perYear",
  "releaseTimeKnown",
  "evidenceId",
]);

export function isHiddenPayloadKey(rawKey: string): boolean {
  const cleaned = rawKey.replace(/\[\d+\]/g, "").replace(/^modules\.[^.]+\./, "");
  const parts = cleaned.split(".");
  return (
    HIDDEN_PAYLOAD_KEYS.has(rawKey) ||
    HIDDEN_PAYLOAD_KEYS.has(cleaned) ||
    parts.some((part) => HIDDEN_PAYLOAD_KEYS.has(part))
  );
}

export function humanizePayloadField(
  rawKey: string,
  rawValue: string | number,
  currency?: string,
): { label: string; value: string; hidden: boolean } {
  const normalizedKey = rawKey.replace(/^modules\.[^.]+\./, "");
  const leaf = normalizedKey.split(".").at(-1) ?? normalizedKey;
  if (isHiddenPayloadKey(rawKey)) {
    return { label: rawKey, value: String(rawValue), hidden: true };
  }
  const label =
    PAYLOAD_FIELD_LABELS[normalizedKey] ??
    PAYLOAD_FIELD_LABELS[rawKey] ??
    PAYLOAD_FIELD_LABELS[leaf] ??
    normalizedKey;
  if (leaf === "priceBasis" && typeof rawValue === "string" && PRICE_BASIS_LABELS[rawValue]) {
    return { label, value: PRICE_BASIS_LABELS[rawValue], hidden: false };
  }
  if (typeof rawValue === "number" && isFiniteNumber(rawValue)) {
    if (COMPACT_MONETARY_KEYS.has(leaf)) {
      return { label, value: formatCompact(rawValue, currency ?? ""), hidden: false };
    }
    if (PRICE_KEYS.has(leaf)) {
      return { label, value: formatPrice(rawValue, currency), hidden: false };
    }
    if (FRACTION_PERCENT_KEYS.has(leaf)) {
      return { label, value: formatPercent(rawValue * 100, false), hidden: false };
    }
    if (
      leaf === "changePercent" ||
      leaf === "debtToEquity" ||
      leaf.endsWith("_pct") ||
      normalizedKey.endsWith("_pct")
    ) {
      return { label, value: formatPercent(rawValue, leaf === "changePercent"), hidden: false };
    }
    if (MULTIPLE_KEYS.has(leaf)) {
      return { label, value: formatMultiple(rawValue), hidden: false };
    }
    return { label, value: formatNumber(rawValue), hidden: false };
  }
  if (typeof rawValue === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawValue)) {
    return { label, value: formatDateTime(rawValue), hidden: false };
  }
  return { label, value: String(rawValue), hidden: false };
}
