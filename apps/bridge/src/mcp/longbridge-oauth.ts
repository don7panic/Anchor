import { randomBytes } from "node:crypto";
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { CredentialsStore } from "../config/credentials.js";
import { LONGPORT_HOSTED_URL } from "../config/mcp-presets.js";

const AUTH_SERVER = "https://mcp.longbridge.cn";
const SCOPE = "4 6 10 11";
const PENDING_TTL_MS = 10 * 60 * 1000;

type PendingAuthorization = {
  state: string;
  verifier: string;
  redirectUri: string;
  client: OAuthClientInformationMixed;
  metadata: AuthorizationServerMetadata;
  createdAt: number;
};

export class LongbridgeOAuth {
  private readonly pending = new Map<string, PendingAuthorization>();

  constructor(
    private readonly credentials: CredentialsStore,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async start(redirectUri: string): Promise<{ authorizationUrl: string }> {
    this.prune();
    const discovered = await discoverOAuthServerInfo(LONGPORT_HOSTED_URL, {
      fetchFn: this.fetchFn,
    });
    const metadata = discovered.authorizationServerMetadata;
    if (!metadata) throw new Error("Longbridge OAuth metadata unavailable");
    const client = await registerClient(discovered.authorizationServerUrl, {
      clientMetadata: {
        client_name: "Anchor",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      metadata,
      scope: SCOPE,
      fetchFn: this.fetchFn,
    });
    const state = randomBytes(24).toString("hex");
    const authorization = await startAuthorization(discovered.authorizationServerUrl, {
      metadata,
      clientInformation: client,
      redirectUrl: redirectUri,
      scope: SCOPE,
      state,
      resource: LONGPORT_HOSTED_URL,
    });
    this.pending.set(state, {
      state,
      verifier: authorization.codeVerifier,
      redirectUri,
      client,
      metadata,
      createdAt: Date.now(),
    });
    return { authorizationUrl: authorization.authorizationUrl.toString() };
  }

  async complete(code: string, state: string): Promise<void> {
    this.prune();
    const pending = this.pending.get(state);
    if (!pending) throw new Error("OAuth authorization state is missing or expired");
    this.pending.delete(state);
    const tokens = await exchangeAuthorization(AUTH_SERVER, {
      metadata: pending.metadata,
      clientInformation: pending.client,
      authorizationCode: code,
      codeVerifier: pending.verifier,
      redirectUri: pending.redirectUri,
      resource: LONGPORT_HOSTED_URL,
      fetchFn: this.fetchFn,
    });
    this.saveTokens(tokens);
  }

  private saveTokens(tokens: OAuthTokens): void {
    this.credentials.save({
      longport: {
        enabled: true,
        transport: "hosted",
        oauthAccessToken: tokens.access_token,
        ...(tokens.refresh_token ? { oauthRefreshToken: tokens.refresh_token } : {}),
        ...(tokens.expires_in ? { oauthExpiresAt: Date.now() + tokens.expires_in * 1000 } : {}),
      },
    });
  }

  private prune(): void {
    const cutoff = Date.now() - PENDING_TTL_MS;
    for (const [state, item] of this.pending) {
      if (item.createdAt < cutoff) this.pending.delete(state);
    }
  }
}
