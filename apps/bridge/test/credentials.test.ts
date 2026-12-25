import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { datasourceConfigSchema, maskedSecretSchema } from "@anchor/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  CREDENTIALS_ENV_PATH,
  CredentialsStore,
  maskSecret,
  resolveCredentialsPath,
} from "../src/config/credentials.js";
import {
  LONGPORT_READONLY_ALLOWLIST,
  LONGPORT_TOOL_PREFIX,
  isLongportToolAllowed,
  longportMcpPreset,
} from "../src/config/mcp-presets.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "anchor-creds-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env[CREDENTIALS_ENV_PATH];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("config/credentials (TC-SEC-02)", () => {
  it("resolves default ~/.anchor/credentials.json and supports env/constructor overrides", () => {
    expect(resolveCredentialsPath()).toBe(join(homedir(), ".anchor", "credentials.json"));

    const envPath = "/tmp/custom-env-anchor/credentials.json";
    process.env[CREDENTIALS_ENV_PATH] = envPath;
    expect(resolveCredentialsPath()).toBe(envPath);

    const explicitPath = "/tmp/explicit-anchor/credentials.json";
    expect(resolveCredentialsPath(explicitPath)).toBe(explicitPath);

    const storeFromEnv = new CredentialsStore();
    expect(storeFromEnv.filePath).toBe(envPath);

    const storeFromArg = new CredentialsStore(explicitPath);
    expect(storeFromArg.filePath).toBe(explicitPath);
  });

  it("creates parent directory, writes credentials with 0o600 permissions, and reads them back", () => {
    const dir = makeTempDir();
    const credFile = join(dir, "nested", ".anchor", "credentials.json");
    const store = new CredentialsStore(credFile);

    expect(store.read()).toEqual({});
    expect(store.isLongportConfigured()).toBe(false);
    expect(store.buildLongportEnv()).toEqual({});

    const oauthAccessToken = "AnchorResearch/1.0 (analyst@example.com)";
    const appKey = "lp-app-key-secret-value-9876";
    const appSecret = "lp-app-secret-value-5432";
    const accessToken = "lp-access-token-value-1098";

    store.save({
      longport: {
        oauthAccessToken,
        appKey,
        appSecret,
        accessToken,
      },
    });

    const stats = statSync(credFile);
    expect(stats.mode & 0o777).toBe(0o600);

    const loaded = store.read();
    expect(loaded).toEqual({
      longport: {
        enabled: true,
        oauthAccessToken,
        appKey,
        appSecret,
        accessToken,
      },
    });
    expect(store.isLongportConfigured()).toBe(true);
    expect(store.buildLongportEnv()).toEqual({
      LONGPORT_APP_KEY: appKey,
      LONGPORT_APP_SECRET: appSecret,
      LONGPORT_ACCESS_TOKEN: accessToken,
    });
  });

  it("enforces 0o600 permissions even when overwriting an existing looser-permission file", () => {
    const dir = makeTempDir();
    const credFile = join(dir, "credentials.json");
    writeFileSync(credFile, "{}\n", "utf8");
    chmodSync(credFile, 0o644);
    expect(statSync(credFile).mode & 0o777).toBe(0o644);

    const store = new CredentialsStore(credFile);
    store.save({ oauthAccessToken: "AnchorTest/1.0 (sec@example.com)" });

    expect(statSync(credFile).mode & 0o777).toBe(0o600);
  });

  it("preserves existing credentials across partial updates and updateFromRequest", () => {
    const dir = makeTempDir();
    const credFile = join(dir, "credentials.json");
    const store = new CredentialsStore(credFile);

    store.updateFromRequest({
      longport: { oauthAccessToken: "FirstAgent/1.0 (first@example.com)" },
    });
    store.updateFromRequest({
      longport: {
        appKey: "key-1",
        appSecret: "secret-1",
        accessToken: "token-1",
      },
    });
    store.updateFromRequest({
      longport: {
        enabled: false,
      },
    });

    const loaded = store.read();
    expect(loaded).toEqual({
      longport: {
        oauthAccessToken: "FirstAgent/1.0 (first@example.com)",
        enabled: false,
        appKey: "key-1",
        appSecret: "secret-1",
        accessToken: "token-1",
      },
    });
  });

  it("returns masked datasource config compliant with @anchor/shared and zero plaintext secret leaks", () => {
    const dir = makeTempDir();
    const credFile = join(dir, "credentials.json");
    const store = new CredentialsStore(credFile);

    const unconfigured = store.getMaskedDatasourceConfig();
    expect(datasourceConfigSchema.safeParse(unconfigured).success).toBe(true);
    expect(unconfigured).toEqual({
      yahoo: { enabled: true },
      longport: {
        enabled: false,
        configured: false,
        masked: "",
        readOnlyAllowlist: [...LONGPORT_READONLY_ALLOWLIST],
      },
    });

    const oauthAccessToken = "SensitiveResearchDesk/2.1 (private-contact@firm.example)";
    const appKey = "ULTRA_SECRET_APP_KEY_XYZ123";
    const appSecret = "ULTRA_SECRET_APP_SECRET_ABC789";
    const accessToken = "ULTRA_SECRET_ACCESS_TOKEN_DEF456";

    store.save({
      oauthAccessToken,
      longport: {
        appKey,
        appSecret,
        accessToken,
      },
    });

    const maskedConfig = store.getMaskedDatasourceConfig();
    expect(datasourceConfigSchema.safeParse(maskedConfig).success).toBe(true);
    expect(maskedConfig.yahoo.enabled).toBe(true);
    expect(maskedConfig.longport).toEqual({
      enabled: true,
      configured: true,
      masked: "****",
      readOnlyAllowlist: [...LONGPORT_READONLY_ALLOWLIST],
    });

    const serialized = JSON.stringify(maskedConfig);
    for (const secret of [oauthAccessToken, appKey, appSecret, accessToken]) {
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain(secret.slice(0, 8));
      expect(serialized).not.toContain(secret.slice(-6));
    }

    expect(maskedSecretSchema.parse(maskSecret(true))).toEqual({
      configured: true,
      masked: "****",
    });
    expect(maskedSecretSchema.parse(maskSecret(false))).toEqual({
      configured: false,
      masked: "",
    });
  });

  it("rejects empty inputs and malformed credential files", () => {
    const dir = makeTempDir();
    const credFile = join(dir, "credentials.json");
    const store = new CredentialsStore(credFile);

    expect(() => store.save({ longport: { oauthAccessToken: "   " } })).toThrow();
    expect(() => store.save({ longport: { appKey: "" } })).toThrow();

    writeFileSync(credFile, "{not-valid-json", "utf8");
    expect(() => store.read()).toThrow(/parse JSON/);

    writeFileSync(credFile, JSON.stringify(["not-an-object"]), "utf8");
    expect(() => store.read()).toThrow(/JSON object/);
  });
});

describe("config/mcp-presets", () => {
  const expectedAllowlist = [
    "quote",
    "static_info",
    "candlesticks",
    "intraday",
    "depth",
    "brokers",
    "trades",
    "option_chain_expiry_date_list",
    "option_chain_info_by_date",
    "capital_flow",
    "capital_distribution",
    "market_temperature",
    "trading_session",
    "trading_days",
    "filings",
    "filing_detail",
    "news",
    "news_detail",
    "company_profile",
    "financial_report",
    "financial_report_latest",
    "financial_report_key_metrics",
    "valuations",
    "dividends",
    "fund_holdings",
    "shareholders",
    "executives",
    "corp_action",
    "earnings_calendar",
    "dividend_calendar",
    "ipo_calendar",
    "split_calendar",
    "macro_calendar",
    "analyst_rating",
    "index_components",
    "market_status",
    "trading_stats",
    "news_search",
    "stock_positions",
    "fund_positions",
    "account_balance",
  ] as const;

  it("locks the Longbridge read-only allowlist and allows all of them", () => {
    expect(LONGPORT_READONLY_ALLOWLIST).toEqual(expectedAllowlist);

    for (const tool of expectedAllowlist) {
      expect(isLongportToolAllowed(tool)).toBe(true);
    }
  });

  it("denies all write tools and non-allowlisted names by default", () => {
    const deniedTools = [
      "submit_order",
      "cancel_order",
      "replace_order",
      "withdraw_funds",
      "place_order",
      "modify_order",
      "transfer_funds",
      "margin_transfer",
      "longport_submit_order",
      "longport_quote",
      "",
      "quote ",
      "QUOTE",
      "__proto__",
      "constructor",
      "toString",
      "submit_order_extra",
    ];

    for (const tool of deniedTools) {
      expect(isLongportToolAllowed(tool)).toBe(false);
    }
  });

  it("exports longportMcpPreset aligned with stdio transport and required env vars", () => {
    expect(longportMcpPreset).toEqual({
      id: "longport",
      name: "Longbridge OpenAPI (Read-Only)",
      transport: "stdio",
      command: "longport-mcp",
      args: [],
      toolPrefix: LONGPORT_TOOL_PREFIX,
      allowlist: LONGPORT_READONLY_ALLOWLIST,
      requiredEnvVars: ["LONGPORT_APP_KEY", "LONGPORT_APP_SECRET", "LONGPORT_ACCESS_TOKEN"],
    });
  });
});
