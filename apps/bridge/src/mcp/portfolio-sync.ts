import type { PortfolioPosition, PortfolioSnapshot } from "@anchor/shared";
import type { LongportLifecycle } from "./longport-lifecycle.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function extractPayload(result: {
  structuredContent?: Record<string, unknown> | undefined;
  content?: readonly Record<string, unknown>[] | undefined;
}): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const textChunk = result.content?.find((c) => c.type === "text" && typeof c.text === "string");
  if (textChunk && typeof textChunk.text === "string") {
    try {
      return JSON.parse(textChunk.text);
    } catch {
      return textChunk.text;
    }
  }
  return null;
}

function normalizeSymbol(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed.endsWith(".US")) return trimmed.slice(0, -3);
  return trimmed;
}

function collectRawPositions(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord);
  }
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.positions)) {
    return payload.positions.filter(isRecord);
  }
  if (Array.isArray(payload.stock_info)) {
    return payload.stock_info.filter(isRecord);
  }
  if (Array.isArray(payload.items)) {
    return collectRawPositions(payload.items);
  }
  if (Array.isArray(payload.list)) {
    const out: Record<string, unknown>[] = [];
    for (const entry of payload.list) {
      if (!isRecord(entry)) continue;
      if (Array.isArray(entry.stock_info)) {
        out.push(...entry.stock_info.filter(isRecord));
      } else if (Array.isArray(entry.positions)) {
        out.push(...entry.positions.filter(isRecord));
      } else if ("symbol" in entry || "ticker" in entry || "code" in entry) {
        out.push(entry);
      }
    }
    return out;
  }
  if (Array.isArray(payload.channels)) {
    const out: Record<string, unknown>[] = [];
    for (const ch of payload.channels) {
      if (isRecord(ch) && Array.isArray(ch.positions)) {
        out.push(...ch.positions.filter(isRecord));
      } else if (isRecord(ch) && Array.isArray(ch.stock_info)) {
        out.push(...ch.stock_info.filter(isRecord));
      }
    }
    return out;
  }
  if (isRecord(payload.data)) {
    return collectRawPositions(payload.data);
  }
  return [];
}

export function parseLongbridgePositions(payload: unknown): PortfolioPosition[] {
  const rawList = collectRawPositions(payload);
  const parsed: PortfolioPosition[] = [];

  for (const item of rawList) {
    const rawSymbol = toStr(item.symbol) ?? toStr(item.ticker) ?? toStr(item.code);
    const quantity = toNum(item.quantity) ?? toNum(item.qty) ?? toNum(item.shares);
    if (!rawSymbol || quantity === null || quantity === 0) continue;

    const costPrice = toNum(item.cost_price) ?? toNum(item.costPrice) ?? toNum(item.avg_cost);
    const lastPrice = toNum(item.last_done) ?? toNum(item.lastPrice) ?? toNum(item.price);
    const explicitMarketValue = toNum(item.market_value) ?? toNum(item.marketValue);
    const marketValue =
      explicitMarketValue ??
      (lastPrice !== null
        ? quantity * lastPrice
        : costPrice !== null
          ? quantity * costPrice
          : null);
    const costBasis = costPrice !== null ? quantity * costPrice : null;
    const pnl =
      toNum(item.unrealized_pnl) ??
      toNum(item.pnl) ??
      (marketValue !== null && costBasis !== null ? marketValue - costBasis : null);
    const pnlPct =
      toNum(item.pnl_pct) ??
      (pnl !== null && costBasis !== null && costBasis > 0 ? (pnl / costBasis) * 100 : null);

    parsed.push({
      symbol: normalizeSymbol(rawSymbol),
      ...((toStr(item.symbol_name) ?? toStr(item.name))
        ? { name: toStr(item.symbol_name) ?? toStr(item.name) }
        : {}),
      ...(toStr(item.market) ? { market: toStr(item.market) } : {}),
      quantity,
      costPrice,
      lastPrice,
      marketValue,
      pnl,
      pnlPct,
      currency: toStr(item.currency) ?? "USD",
    });
  }

  const totalMv = parsed.reduce((sum, p) => sum + Math.max(0, p.marketValue ?? 0), 0);
  if (totalMv > 0) {
    for (const p of parsed) {
      if (p.marketValue !== null && p.marketValue !== undefined) {
        p.weightPct = (Math.max(0, p.marketValue) / totalMv) * 100;
      }
    }
  }

  return parsed.sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0));
}

function toLongbridgeSymbol(symbol: string, market?: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes(".")) return upper;
  const m = market?.trim().toUpperCase();
  if (m === "HK" || m === "SH" || m === "SZ" || m === "SG" || m === "US") {
    return `${upper}.${m}`;
  }
  return `${upper}.US`;
}

function extractQuoteRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.items)) return payload.items.filter(isRecord);
  if (Array.isArray(payload.list)) return payload.list.filter(isRecord);
  if (Array.isArray(payload.data)) return payload.data.filter(isRecord);
  return [];
}

export async function syncLongbridgePortfolio(
  longport?: LongportLifecycle,
): Promise<PortfolioSnapshot> {
  const base: PortfolioSnapshot = {
    connectorId: "longport",
    connectorName: "Longbridge 长桥",
    connected: false,
    portfolioSupported: false,
    syncedAt: null,
    totalMarketValue: null,
    cashBalance: null,
    currency: null,
    positions: [],
    note: null,
  };

  if (!longport || !longport.activeProxy || !longport.status.reachable) {
    return {
      ...base,
      note: "连接 Longbridge 账户后可自动只读同步个人持仓与资产分布。",
    };
  }

  const tools = longport.status.tools;
  const hasTool = (name: string) => tools.includes(name) || tools.includes(`longport_${name}`);
  const hasPositionsTool = hasTool("stock_positions");
  if (!hasPositionsTool) {
    return {
      ...base,
      connected: true,
      portfolioSupported: false,
      syncedAt: new Date().toISOString(),
      note: "当前 Longbridge 连接仅包含行情与财报权限；若需同步个人持仓，请在长桥 OpenAPI 中开启只读持仓权限（stock_positions）。",
    };
  }

  try {
    const posRes = await longport.activeProxy.callReadonlyDirect("stock_positions", {});
    const positions = parseLongbridgePositions(extractPayload(posRes));

    // Enrich positions with live last_done quotes from Longbridge when stock_positions omits live prices
    if (positions.length > 0 && hasTool("quote")) {
      try {
        const quoteSymbols = positions.map((p) => toLongbridgeSymbol(p.symbol, p.market));
        const quoteRes = await longport.activeProxy.callReadonlyDirect("quote", {
          symbols: quoteSymbols,
        });
        const quoteRows = extractQuoteRows(extractPayload(quoteRes));
        const priceBySymbol = new Map<string, number>();
        for (const row of quoteRows) {
          const sym = toStr(row.symbol);
          const price = toNum(row.last_done) ?? toNum(row.lastPrice) ?? toNum(row.price);
          if (sym && price !== null && price > 0) {
            priceBySymbol.set(normalizeSymbol(sym), price);
          }
        }
        if (priceBySymbol.size > 0) {
          for (const p of positions) {
            const livePrice = priceBySymbol.get(p.symbol);
            if (livePrice === undefined) continue;
            p.lastPrice = livePrice;
            p.marketValue = p.quantity * livePrice;
            if (p.costPrice !== null && p.costPrice !== undefined && p.costPrice > 0) {
              const costBasis = p.quantity * p.costPrice;
              p.pnl = p.marketValue - costBasis;
              p.pnlPct = (p.pnl / costBasis) * 100;
            }
          }
          const updatedTotalMv = positions.reduce(
            (sum, p) => sum + Math.max(0, p.marketValue ?? 0),
            0,
          );
          if (updatedTotalMv > 0) {
            for (const p of positions) {
              if (p.marketValue !== null && p.marketValue !== undefined) {
                p.weightPct = (Math.max(0, p.marketValue) / updatedTotalMv) * 100;
              }
            }
          }
          positions.sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0));
        }
      } catch {
        // Live quote enrichment is best-effort; keep cost-basis fallback if quote fails
      }
    }
    let cashBalance: number | null = null;
    let currency: string | null = positions[0]?.currency ?? "USD";

    if (hasTool("account_balance")) {
      try {
        const balRes = await longport.activeProxy.callReadonlyDirect("account_balance", {});
        const balPayload = extractPayload(balRes);
        const balList = Array.isArray(balPayload)
          ? balPayload
          : isRecord(balPayload) && Array.isArray(balPayload.items)
            ? balPayload.items
            : isRecord(balPayload) && Array.isArray(balPayload.list)
              ? balPayload.list
              : [balPayload];
        const balObj = balList[0];
        if (isRecord(balObj)) {
          const matchedCash = Array.isArray(balObj.cash_infos)
            ? balObj.cash_infos.find(
                (info) => isRecord(info) && toStr(info.currency)?.toUpperCase() === currency,
              )
            : undefined;
          if (isRecord(matchedCash)) {
            cashBalance =
              toNum(matchedCash.available_cash) ??
              toNum(matchedCash.withdraw_cash) ??
              toNum(matchedCash.total_cash);
          } else {
            cashBalance =
              toNum(balObj.total_cash) ?? toNum(balObj.cash) ?? toNum(balObj.available_cash);
            currency = toStr(balObj.currency) ?? currency;
          }
        }
      } catch {
        // optional balance enrichment
      }
    }

    const totalMarketValue = positions.reduce((sum, p) => sum + (p.marketValue ?? 0), 0);

    return {
      connectorId: "longport",
      connectorName: "Longbridge 长桥",
      connected: true,
      portfolioSupported: true,
      syncedAt: new Date().toISOString(),
      totalMarketValue: positions.length > 0 ? totalMarketValue : null,
      cashBalance,
      currency,
      positions,
      note: positions.length === 0 ? "已连接长桥账户，当前股票持仓为空。" : null,
    };
  } catch (error) {
    return {
      ...base,
      connected: true,
      portfolioSupported: true,
      syncedAt: new Date().toISOString(),
      note: `持仓同步失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
