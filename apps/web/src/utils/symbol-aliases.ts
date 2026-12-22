import type { MarketSearchResult } from "@anchor/shared";

interface AliasEntry {
  symbol: string;
  name: string;
  exchange: string;
  aliases: readonly string[];
}

const POPULAR_SYMBOLS: readonly AliasEntry[] = [
  // US Mega-cap & Tech
  {
    symbol: "NVDA",
    name: "NVIDIA Corporation (英伟达)",
    exchange: "NASDAQ",
    aliases: ["英伟达", "辉达", "nvidia", "nvda", "ywd"],
  },
  {
    symbol: "AAPL",
    name: "Apple Inc. (苹果)",
    exchange: "NASDAQ",
    aliases: ["苹果", "apple", "aapl", "pg"],
  },
  {
    symbol: "MSFT",
    name: "Microsoft Corporation (微软)",
    exchange: "NASDAQ",
    aliases: ["微软", "microsoft", "msft", "wr"],
  },
  {
    symbol: "GOOGL",
    name: "Alphabet Inc. (谷歌)",
    exchange: "NASDAQ",
    aliases: ["谷歌", "字母表", "google", "alphabet", "googl", "goog", "gg"],
  },
  {
    symbol: "AMZN",
    name: "Amazon.com Inc. (亚马逊)",
    exchange: "NASDAQ",
    aliases: ["亚马逊", "amazon", "amzn", "ymx"],
  },
  {
    symbol: "META",
    name: "Meta Platforms Inc. (脸书)",
    exchange: "NASDAQ",
    aliases: ["脸书", "元宇宙", "meta", "facebook", "fb"],
  },
  {
    symbol: "TSLA",
    name: "Tesla Inc. (特斯拉)",
    exchange: "NASDAQ",
    aliases: ["特斯拉", "tesla", "tsla", "tsl"],
  },
  {
    symbol: "TSM",
    name: "TSMC (台积电)",
    exchange: "NYSE",
    aliases: ["台积电", "tsmc", "tsm", "tjd"],
  },
  {
    symbol: "AVGO",
    name: "Broadcom Inc. (博通)",
    exchange: "NASDAQ",
    aliases: ["博通", "broadcom", "avgo", "bt"],
  },
  {
    symbol: "AMD",
    name: "Advanced Micro Devices (超威半导体)",
    exchange: "NASDAQ",
    aliases: ["超威", "超微", "amd"],
  },
  {
    symbol: "NFLX",
    name: "Netflix Inc. (奈飞)",
    exchange: "NASDAQ",
    aliases: ["奈飞", "网飞", "netflix", "nflx"],
  },
  {
    symbol: "BRK-B",
    name: "Berkshire Hathaway (伯克希尔)",
    exchange: "NYSE",
    aliases: ["伯克希尔", "巴菲特", "berkshire", "brk"],
  },
  {
    symbol: "JPM",
    name: "JPMorgan Chase (摩根大通)",
    exchange: "NYSE",
    aliases: ["摩根大通", "小摩", "jpmorgan", "jpm"],
  },
  { symbol: "LLY", name: "Eli Lilly (礼来)", exchange: "NYSE", aliases: ["礼来", "lilly", "lly"] },
  {
    symbol: "ORCL",
    name: "Oracle Corporation (甲骨文)",
    exchange: "NYSE",
    aliases: ["甲骨文", "oracle", "orcl"],
  },
  {
    symbol: "PLTR",
    name: "Palantir Technologies",
    exchange: "NASDAQ",
    aliases: ["帕兰提尔", "palantir", "pltr"],
  },
  { symbol: "COIN", name: "Coinbase Global", exchange: "NASDAQ", aliases: ["coinbase", "coin"] },
  {
    symbol: "INTC",
    name: "Intel Corporation (英特尔)",
    exchange: "NASDAQ",
    aliases: ["英特尔", "intel", "intc"],
  },
  {
    symbol: "ASML",
    name: "ASML Holding (阿斯麦)",
    exchange: "NASDAQ",
    aliases: ["阿斯麦", "光刻机", "asml"],
  },
  {
    symbol: "COST",
    name: "Costco Wholesale (开市客)",
    exchange: "NASDAQ",
    aliases: ["开市客", "好市多", "costco", "cost"],
  },
  // China ADRs & Hong Kong Stocks
  {
    symbol: "0700.HK",
    name: "Tencent Holdings (腾讯控股)",
    exchange: "HKEX",
    aliases: ["腾讯", "腾讯控股", "tencent", "0700", "700", "tx"],
  },
  {
    symbol: "9988.HK",
    name: "Alibaba Group (阿里巴巴-W)",
    exchange: "HKEX",
    aliases: ["阿里", "阿里巴巴", "alibaba", "9988", "albb"],
  },
  {
    symbol: "BABA",
    name: "Alibaba Group ADR (阿里巴巴美股)",
    exchange: "NYSE",
    aliases: ["阿里", "阿里巴巴", "alibaba", "baba"],
  },
  {
    symbol: "3690.HK",
    name: "Meituan (美团-W)",
    exchange: "HKEX",
    aliases: ["美团", "meituan", "3690", "mt"],
  },
  {
    symbol: "1810.HK",
    name: "Xiaomi Corp. (小米集团-W)",
    exchange: "HKEX",
    aliases: ["小米", "小米集团", "xiaomi", "1810", "xm"],
  },
  {
    symbol: "PDD",
    name: "PDD Holdings (拼多多)",
    exchange: "NASDAQ",
    aliases: ["拼多多", "pdd", "pinduoduo"],
  },
  {
    symbol: "9618.HK",
    name: "JD.com (京东集团-SW)",
    exchange: "HKEX",
    aliases: ["京东", "jd", "9618"],
  },
  { symbol: "JD", name: "JD.com ADR (京东美股)", exchange: "NASDAQ", aliases: ["京东", "jd"] },
  {
    symbol: "1211.HK",
    name: "BYD Company (比亚迪股份)",
    exchange: "HKEX",
    aliases: ["比亚迪", "byd", "1211", "byd"],
  },
  {
    symbol: "9999.HK",
    name: "NetEase (网易-S)",
    exchange: "HKEX",
    aliases: ["网易", "netease", "9999", "ntes"],
  },
  {
    symbol: "9888.HK",
    name: "Baidu (百度集团-SW)",
    exchange: "HKEX",
    aliases: ["百度", "baidu", "9888", "bidu"],
  },
  {
    symbol: "0981.HK",
    name: "SMIC (中芯国际)",
    exchange: "HKEX",
    aliases: ["中芯国际", "中芯", "smic", "0981", "981"],
  },
  {
    symbol: "9992.HK",
    name: "Pop Mart (泡泡玛特)",
    exchange: "HKEX",
    aliases: ["泡泡玛特", "popmart", "9992"],
  },
  {
    symbol: "1024.HK",
    name: "Kuaishou (快手-W)",
    exchange: "HKEX",
    aliases: ["快手", "kuaishou", "1024"],
  },
  {
    symbol: "0941.HK",
    name: "China Mobile (中国移动)",
    exchange: "HKEX",
    aliases: ["中国移动", "中移动", "0941", "941"],
  },
  {
    symbol: "0883.HK",
    name: "CNOOC (中国海洋石油)",
    exchange: "HKEX",
    aliases: ["中海油", "中国海油", "cnooc", "0883"],
  },
  {
    symbol: "2318.HK",
    name: "Ping An (中国平安)",
    exchange: "HKEX",
    aliases: ["中国平安", "平安", "2318"],
  },
  {
    symbol: "3968.HK",
    name: "CMB (招商银行)",
    exchange: "HKEX",
    aliases: ["招商银行", "招行", "3968"],
  },
  {
    symbol: "0388.HK",
    name: "HKEX (香港交易所)",
    exchange: "HKEX",
    aliases: ["港交所", "香港交易所", "hkex", "0388", "388"],
  },
  {
    symbol: "LI",
    name: "Li Auto (理想汽车)",
    exchange: "NASDAQ",
    aliases: ["理想", "理想汽车", "li"],
  },
  { symbol: "NIO", name: "NIO Inc. (蔚来)", exchange: "NYSE", aliases: ["蔚来", "nio"] },
  {
    symbol: "XPEV",
    name: "XPeng Inc. (小鹏汽车)",
    exchange: "NYSE",
    aliases: ["小鹏", "小鹏汽车", "xpev"],
  },
  // ETFs & Macro Benchmarks
  {
    symbol: "SPY",
    name: "SPDR S&P 500 ETF (标普500)",
    exchange: "NYSE Arca",
    aliases: ["标普", "标普500", "sp500", "spy"],
  },
  {
    symbol: "QQQ",
    name: "Invesco QQQ Trust (纳指100)",
    exchange: "NASDAQ",
    aliases: ["纳指", "纳指100", "纳斯达克", "qqq"],
  },
  {
    symbol: "TLT",
    name: "iShares 20+ Year Treasury ETF (长久期美债)",
    exchange: "NASDAQ",
    aliases: ["美债", "长债", "国债", "tlt"],
  },
  {
    symbol: "GLD",
    name: "SPDR Gold Shares (黄金 ETF)",
    exchange: "NYSE Arca",
    aliases: ["黄金", "gold", "gld"],
  },
  {
    symbol: "3033.HK",
    name: "CSOP Hang Seng TECH ETF (恒生科技)",
    exchange: "HKEX",
    aliases: ["恒生科技", "恒科", "3033"],
  },
  {
    symbol: "2800.HK",
    name: "Tracker Fund of HK (盈富基金/恒指)",
    exchange: "HKEX",
    aliases: ["恒指", "恒生指数", "盈富基金", "2800"],
  },
];

export function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return true;
  }
  return false;
}

export function matchSymbolAliases(rawQuery: string, limit = 8): MarketSearchResult[] {
  const q = rawQuery.trim().toLocaleLowerCase();
  if (!q) return [];
  const scored: Array<{ entry: AliasEntry; score: number }> = [];
  for (const entry of POPULAR_SYMBOLS) {
    const sym = entry.symbol.toLocaleLowerCase();
    const name = entry.name.toLocaleLowerCase();
    let score = 0;
    if (sym === q || entry.aliases.some((alias) => alias === q)) {
      score = 100;
    } else if (sym.startsWith(q) || entry.aliases.some((alias) => alias.startsWith(q))) {
      score = 80;
    } else if (
      sym.includes(q) ||
      name.includes(q) ||
      entry.aliases.some((alias) => alias.includes(q))
    ) {
      score = 50;
    }
    if (score > 0) scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.entry.symbol.localeCompare(b.entry.symbol))
    .slice(0, limit)
    .map(({ entry }) => ({
      symbol: entry.symbol,
      name: entry.name,
      exchange: entry.exchange,
    }));
}
