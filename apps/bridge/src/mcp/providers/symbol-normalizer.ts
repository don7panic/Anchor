import { DataSourceError } from "./data-source-error.js";

export type MarketKind = "a_share" | "hk_equity" | "us_equity" | "crypto" | "index_or_other";

export type AShareExchange = "SH" | "SZ" | "BJ";

export type MarketProviderId = "yahoo" | "tencent" | "sina" | "eastmoney" | "okx" | "binance";

export type MarketEvidenceKind =
  | "quote"
  | "price_history"
  | "fund_flow"
  | "fundamentals"
  | "announcements";

export interface ProviderSymbolMap {
  yahoo: string;
  tencent: string | null;
  eastmoneySecid: string | null;
  eastmoneySearch: string | null;
  sinaUs: string | null;
  okx: string | null;
  binance: string | null;
  stockApi: string | null;
}

export interface NormalizedSymbol {
  raw: string;
  canonical: string;
  market: MarketKind;
  exchange?: AShareExchange | undefined;
  baseCode: string;
  quoteCurrency?: "USD" | "USDT" | undefined;
  currency: "CNY" | "HKD" | "USD" | "USDT" | null;
  exchangeTimezone: string | null;
  regularCloseLocal: string | null;
  perYear: number;
  providers: ProviderSymbolMap;
}

const MAX_SYMBOL_LENGTH = 32;
const ALLOWED_RAW_PATTERN = /^[A-Za-z0-9.^=/-]{1,32}$/;

const INDEX_PREFIX_PATTERN = /^\^[A-Z0-9._-]{1,20}$/;
const FUTURES_OR_FX_PATTERN = /^[A-Z0-9._-]{1,20}=[FX]$/;
const ASHARE_SUFFIX_PATTERN = /^(\d{6})\.(SH|SS|SZ|BJ)$/;
const ASHARE_PREFIX_PATTERN = /^(SH|SZ|BJ)(\d{6})$/;
const HK_SUFFIX_PATTERN = /^(\d{1,5})\.HK$/;
const HK_PREFIX_PATTERN = /^HK(\d{1,5})$/;
const CRYPTO_PAIR_PATTERN = /^([A-Z0-9]{2,10})[-/](USDT|USD)$/;
const CRYPTO_CONCAT_PATTERN = /^([A-Z0-9]{2,10})USDT$/;
const US_EQUITY_PATTERN = /^([A-Z]{1,6}(?:[.-][A-Z]{1,2})?)$/;

function invalidSymbolError(raw: string, detail: string): DataSourceError {
  return new DataSourceError({
    source: "market:symbol",
    message: `Invalid market symbol "${raw}": ${detail}`,
    guidance: "请输入有效的证券或加密货币代码（例如 600519.SH、0700.HK、AAPL、BTC-USD）。",
  });
}

function buildAShareSymbol(raw: string, code: string, rawExchange: string): NormalizedSymbol {
  const exchange: AShareExchange = rawExchange === "SS" ? "SH" : (rawExchange as AShareExchange);
  const canonicalSuffix = exchange === "SH" ? "SS" : exchange;
  const canonical = `${code}.${canonicalSuffix}`;
  const eastmoneyPrefix = exchange === "SH" ? "1" : "0";
  const tencent = exchange === "BJ" ? null : `${exchange.toLowerCase()}${code}`;
  const stockApi = exchange === "BJ" ? null : `${exchange}${code}`;

  return {
    raw,
    canonical,
    market: "a_share",
    exchange,
    baseCode: code,
    currency: "CNY",
    exchangeTimezone: "Asia/Shanghai",
    regularCloseLocal: "15:00",
    perYear: 252,
    providers: {
      yahoo: canonical,
      tencent,
      eastmoneySecid: `${eastmoneyPrefix}.${code}`,
      eastmoneySearch: code,
      sinaUs: null,
      okx: null,
      binance: null,
      stockApi,
    },
  };
}

function buildHkSymbol(raw: string, digits: string): NormalizedSymbol {
  if (/^0+$/.test(digits)) {
    throw invalidSymbolError(raw, "Hong Kong stock code cannot be all zeros.");
  }
  const stripped = digits.replace(/^0+/, "");
  const yahooDigits = stripped.length <= 4 ? stripped.padStart(4, "0") : stripped;
  const hk5Digits = stripped.padStart(5, "0");
  const canonical = `${yahooDigits}.HK`;

  return {
    raw,
    canonical,
    market: "hk_equity",
    baseCode: hk5Digits,
    currency: "HKD",
    exchangeTimezone: "Asia/Hong_Kong",
    regularCloseLocal: "16:00",
    perYear: 252,
    providers: {
      yahoo: canonical,
      tencent: `hk${hk5Digits}`,
      eastmoneySecid: `116.${hk5Digits}`,
      eastmoneySearch: hk5Digits,
      sinaUs: null,
      okx: null,
      binance: null,
      stockApi: `HK${hk5Digits}`,
    },
  };
}

function buildCryptoSymbol(
  raw: string,
  base: string,
  quoteCurrency: "USD" | "USDT",
): NormalizedSymbol {
  return {
    raw,
    canonical: `${base}-${quoteCurrency}`,
    market: "crypto",
    baseCode: base,
    quoteCurrency,
    currency: quoteCurrency,
    exchangeTimezone: "UTC",
    regularCloseLocal: "23:59:59",
    perYear: 365,
    providers: {
      yahoo: `${base}-USD`,
      tencent: null,
      eastmoneySecid: null,
      eastmoneySearch: null,
      sinaUs: null,
      okx: `${base}-USDT`,
      binance: `${base}USDT`,
      stockApi: null,
    },
  };
}

function buildUsEquitySymbol(raw: string, body: string): NormalizedSymbol {
  const canonical = body.replace(/\./g, "-");
  const sinaUs = canonical.replace(/-/g, ".");
  const eastmoneySearch = canonical.replace(/-/g, "_");

  return {
    raw,
    canonical,
    market: "us_equity",
    baseCode: canonical,
    currency: "USD",
    exchangeTimezone: "America/New_York",
    regularCloseLocal: "16:00",
    perYear: 252,
    providers: {
      yahoo: canonical,
      tencent: null,
      eastmoneySecid: null,
      eastmoneySearch,
      sinaUs,
      okx: null,
      binance: null,
      stockApi: null,
    },
  };
}

function validateRawSymbolSyntax(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw invalidSymbolError(input, "Symbol cannot be empty.");
  }
  if (trimmed.length > MAX_SYMBOL_LENGTH) {
    throw invalidSymbolError(trimmed, `Symbol exceeds ${MAX_SYMBOL_LENGTH} characters.`);
  }
  if (
    !ALLOWED_RAW_PATTERN.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.startsWith(".") ||
    trimmed.endsWith(".")
  ) {
    throw invalidSymbolError(trimmed, "Symbol contains disallowed characters or path segments.");
  }
  return trimmed;
}

export function normalizeSymbol(input: string): NormalizedSymbol {
  const trimmed = validateRawSymbolSyntax(input);

  const upper = trimmed.toUpperCase();

  if (INDEX_PREFIX_PATTERN.test(upper) || FUTURES_OR_FX_PATTERN.test(upper)) {
    return {
      raw: trimmed,
      canonical: upper,
      market: "index_or_other",
      baseCode: upper,
      currency: null,
      exchangeTimezone: null,
      regularCloseLocal: null,
      perYear: 252,
      providers: {
        yahoo: upper,
        tencent: null,
        eastmoneySecid: null,
        eastmoneySearch: null,
        sinaUs: null,
        okx: null,
        binance: null,
        stockApi: null,
      },
    };
  }

  const aShareSuffix = ASHARE_SUFFIX_PATTERN.exec(upper);
  if (aShareSuffix?.[1] && aShareSuffix[2]) {
    return buildAShareSymbol(trimmed, aShareSuffix[1], aShareSuffix[2]);
  }

  const aSharePrefix = ASHARE_PREFIX_PATTERN.exec(upper);
  if (aSharePrefix?.[1] && aSharePrefix[2]) {
    return buildAShareSymbol(trimmed, aSharePrefix[2], aSharePrefix[1]);
  }

  const hkSuffix = HK_SUFFIX_PATTERN.exec(upper);
  if (hkSuffix?.[1]) {
    return buildHkSymbol(trimmed, hkSuffix[1]);
  }

  const hkPrefix = HK_PREFIX_PATTERN.exec(upper);
  if (hkPrefix?.[1]) {
    return buildHkSymbol(trimmed, hkPrefix[1]);
  }

  const cryptoPair = CRYPTO_PAIR_PATTERN.exec(upper);
  if (cryptoPair?.[1] && cryptoPair[2]) {
    return buildCryptoSymbol(trimmed, cryptoPair[1], cryptoPair[2] as "USD" | "USDT");
  }

  const cryptoConcat = CRYPTO_CONCAT_PATTERN.exec(upper);
  if (cryptoConcat?.[1]) {
    return buildCryptoSymbol(trimmed, cryptoConcat[1], "USDT");
  }

  const usBase = upper.endsWith(".US") ? upper.slice(0, -3) : upper;
  const usEquity = US_EQUITY_PATTERN.exec(usBase);
  if (usEquity?.[1]) {
    return buildUsEquitySymbol(trimmed, usEquity[1]);
  }

  throw invalidSymbolError(trimmed, "Unrecognized market symbol format.");
}

export function classifyMarket(input: string): MarketKind {
  return normalizeSymbol(input).market;
}

export function isSameInstrument(first: string, second: string): boolean {
  const left = normalizeSymbol(first);
  const right = normalizeSymbol(second);
  if (left.canonical === right.canonical) {
    return true;
  }
  return left.market === "crypto" && right.market === "crypto" && left.baseCode === right.baseCode;
}

const PROVIDER_TITLE_PREFIX: Record<MarketProviderId, string> = {
  yahoo: "Yahoo Finance",
  tencent: "Tencent Finance",
  eastmoney: "Eastmoney",
  sina: "Sina Finance",
  okx: "OKX",
  binance: "Binance",
};

const EVIDENCE_KIND_TITLE: Record<MarketEvidenceKind, string> = {
  quote: "Quote",
  price_history: "Price History",
  fund_flow: "Fund Flow",
  fundamentals: "Fundamentals",
  announcements: "Announcements",
};

export function expectedMarketTitle(
  provider: MarketProviderId,
  kind: MarketEvidenceKind,
  ticker: string,
): string {
  const trimmed = validateRawSymbolSyntax(ticker);
  return `${PROVIDER_TITLE_PREFIX[provider]} ${EVIDENCE_KIND_TITLE[kind]}: ${trimmed}`;
}

export function expectedMarketUrl(
  provider: MarketProviderId,
  symbol: NormalizedSymbol | string,
  kind: MarketEvidenceKind = "quote",
): string {
  const normalized = typeof symbol === "string" ? normalizeSymbol(symbol) : symbol;

  switch (provider) {
    case "yahoo": {
      const encoded = encodeURIComponent(normalized.providers.yahoo);
      return kind === "price_history"
        ? `https://finance.yahoo.com/quote/${encoded}/history`
        : `https://finance.yahoo.com/quote/${encoded}`;
    }
    case "tencent": {
      if (!normalized.providers.tencent) {
        throw new DataSourceError({
          source: "tencent:symbol",
          message: `Tencent does not support symbol "${normalized.canonical}".`,
          guidance: "腾讯数据源仅支持沪深 A 股与港股标的，请切换其他数据源。",
        });
      }
      return `https://gu.qq.com/${normalized.providers.tencent}`;
    }
    case "eastmoney": {
      if (kind === "fund_flow") {
        if (normalized.market === "a_share") {
          return `https://data.eastmoney.com/zjlx/${normalized.baseCode}.html`;
        }
        if (normalized.market === "hk_equity") {
          return `https://quote.eastmoney.com/hk/${normalized.baseCode}.html`;
        }
        throw new DataSourceError({
          source: "eastmoney:fund_flow",
          message: `Eastmoney fund flow does not support market "${normalized.market}" (${normalized.canonical}).`,
          guidance: "东方财富资金流仅支持 A 股与港股标的。",
        });
      }
      if (kind === "fundamentals") {
        if (normalized.market === "a_share") {
          return `https://data.eastmoney.com/bbsj/yjbb/${normalized.baseCode}.html`;
        }
        if (normalized.market === "hk_equity") {
          return `https://quote.eastmoney.com/hk/${normalized.baseCode}.html`;
        }
        throw new DataSourceError({
          source: "eastmoney:fundamentals",
          message: `Eastmoney fundamentals does not support market "${normalized.market}" (${normalized.canonical}).`,
          guidance: "东方财富基本面仅支持 A 股与港股标的。",
        });
      }
      if (kind === "announcements") {
        if (normalized.market === "a_share" || normalized.market === "hk_equity") {
          return `https://data.eastmoney.com/notices/stock/${normalized.baseCode}.html`;
        }
        throw new DataSourceError({
          source: "eastmoney:announcements",
          message: `Eastmoney announcements does not support market "${normalized.market}" (${normalized.canonical}).`,
          guidance: "东方财富公告仅支持 A 股与港股标的。",
        });
      }
      if (normalized.market === "a_share" && normalized.exchange) {
        return `https://quote.eastmoney.com/${normalized.exchange.toLowerCase()}${normalized.baseCode}.html`;
      }
      if (normalized.market === "hk_equity") {
        return `https://quote.eastmoney.com/hk/${normalized.baseCode}.html`;
      }
      if (normalized.market === "us_equity") {
        return `https://quote.eastmoney.com/us/${encodeURIComponent(normalized.canonical)}.html`;
      }
      throw new DataSourceError({
        source: "eastmoney:symbol",
        message: `Eastmoney does not support symbol "${normalized.canonical}".`,
        guidance: "东方财富数据源暂不支持该市场标的，请切换其他数据源。",
      });
    }
    case "sina": {
      if (!normalized.providers.sinaUs) {
        throw new DataSourceError({
          source: "sina:symbol",
          message: `Sina US equity source does not support symbol "${normalized.canonical}".`,
          guidance: "新浪兜底数据源仅支持美股标的。",
        });
      }
      return `https://stock.finance.sina.com.cn/usstock/quotes/${encodeURIComponent(normalized.providers.sinaUs)}.html`;
    }
    case "okx": {
      if (!normalized.providers.okx) {
        throw new DataSourceError({
          source: "okx:symbol",
          message: `OKX does not support symbol "${normalized.canonical}".`,
          guidance: "OKX 数据源仅支持加密货币标的。",
        });
      }
      return `https://www.okx.com/trade-spot/${normalized.providers.okx.toLowerCase()}`;
    }
    case "binance": {
      if (!normalized.providers.binance) {
        throw new DataSourceError({
          source: "binance:symbol",
          message: `Binance does not support symbol "${normalized.canonical}".`,
          guidance: "Binance 数据源仅支持加密货币标的。",
        });
      }
      return `https://www.binance.com/en/trade/${normalized.baseCode}_USDT`;
    }
  }
}
