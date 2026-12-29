import { z } from "zod";

export const marketSymbolSchema = z.string().regex(/^[A-Z0-9.^=\-]{1,32}$/);
export const marketSearchQuerySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}\p{M} .,&'’()^=+\-]+$/u);
const publicName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\p{L}\p{N}\p{M} .,&'’()\-]+$/u);

export const marketProviderSchema = z.enum([
  "yahoo",
  "tencent",
  "sina",
  "eastmoney",
  "okx",
  "binance",
]);
export type MarketProvider = z.infer<typeof marketProviderSchema>;

export const marketCurrencySchema = z.string().regex(/^(?:[A-Z]{3}|USDT)$/);

export const marketSearchResultSchema = z
  .object({
    symbol: marketSymbolSchema,
    name: publicName.optional(),
    exchange: publicName.optional(),
    provider: marketProviderSchema.optional(),
  })
  .strict();
export const marketSearchResponseSchema = z
  .object({
    results: z.array(marketSearchResultSchema).max(12),
  })
  .strict();
export type MarketSearchResult = z.infer<typeof marketSearchResultSchema>;
export type MarketSearchResponse = z.infer<typeof marketSearchResponseSchema>;

export const marketQuoteSchema = z
  .object({
    symbol: marketSymbolSchema,
    name: publicName.optional(),
    price: z.number().finite().positive(),
    currency: marketCurrencySchema,
    changePercent: z.number().finite().nullable(),
    asOf: z.string().datetime({ offset: true }),
    provider: marketProviderSchema.optional(),
  })
  .strict();
export const marketQuoteResponseSchema = z
  .object({
    symbol: marketSymbolSchema,
    quote: marketQuoteSchema.nullable(),
  })
  .strict()
  .refine(({ symbol, quote }) => quote === null || quote.symbol === symbol);
export type MarketQuote = z.infer<typeof marketQuoteSchema>;
export type MarketQuoteResponse = z.infer<typeof marketQuoteResponseSchema>;
