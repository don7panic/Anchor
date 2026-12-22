import type { LongportRuntime } from "@anchor/shared";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  type CredentialsStore,
  credentialValues,
  isLongportConfigured,
  longportTransport,
} from "../config/credentials.js";
import type { AnchorRepository } from "../db/repository.js";
import { PassthroughMcpProxy } from "./passthrough-proxy.js";

/** Owns the optional provider for the lifetime of the Bridge, including pending connections. */
export class LongportLifecycle {
  private generation = 0;
  private closed = false;
  private controller: AbortController | undefined;
  private proxy: PassthroughMcpProxy | undefined;
  private connectingProxy: PassthroughMcpProxy | undefined;
  private readonly pending = new Set<Promise<void>>();
  private readonly knownSecrets = new Set<string>();
  private mode: "hosted" | "stdio" = "hosted";
  private runtime: LongportRuntime = {
    state: "disabled",
    authentication: "unknown",
    reachable: false,
    tools: [],
    guidance: "启用 Longbridge 后可连接只读行情。",
  };

  constructor(
    private readonly credentials: CredentialsStore,
    private readonly repository: AnchorRepository,
    private readonly hostedFetch?: typeof fetch,
  ) {}

  get activeProxy(): PassthroughMcpProxy | undefined {
    return this.proxy;
  }
  get status(): LongportRuntime {
    return this.runtime;
  }
  get transport(): "hosted" | "stdio" {
    return this.mode;
  }

  private setState(
    state: LongportRuntime["state"],
    guidance: string,
    authentication: LongportRuntime["authentication"] = "unknown",
  ): void {
    this.runtime = { state, guidance, authentication, reachable: false, tools: [] };
  }

  private retire(): void {
    this.generation += 1;
    const proxy = this.proxy ?? this.connectingProxy;
    this.proxy = undefined;
    this.connectingProxy = undefined;
    this.controller?.abort();
    this.controller = undefined;
    if (proxy) this.track(proxy.close().catch(() => undefined));
  }

  private track(work: Promise<void>): Promise<void> {
    this.pending.add(work);
    void work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work),
    );
    return work;
  }

  rememberCredentials(credentials: ReturnType<CredentialsStore["read"]>): void {
    for (const secret of credentialValues(credentials)) this.knownSecrets.add(secret);
  }

  refresh(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.retire();
    const generation = this.generation;
    let credentials: ReturnType<CredentialsStore["read"]>;
    try {
      credentials = this.credentials.read();
    } catch {
      this.setState("unavailable", "无法读取 Longbridge 本地配置，请检查凭证文件。");
      return Promise.resolve();
    }
    const lp = credentials.longport;
    this.rememberCredentials(credentials);
    const transport = longportTransport(lp);
    this.mode = transport;
    const configured = isLongportConfigured(lp);
    if (!(lp?.enabled ?? configured)) {
      this.setState("disabled", "Longbridge 已停用。");
      return Promise.resolve();
    }
    if (!configured) {
      this.setState(
        "unconfigured",
        transport === "hosted"
          ? "请配置 LongPort OAuth access token。"
          : "请配置本机兼容程序及三项 OpenAPI 凭证。",
        "missing",
      );
      return Promise.resolve();
    }
    const controller = new AbortController();
    this.controller = controller;
    this.setState("connecting", "正在验证可用的只读行情接口。");
    const options = {
      repository: this.repository,
      signal: controller.signal,
      secrets: () => [...this.knownSecrets],
      onConnectionFailure: (error: unknown) => {
        if (this.generation !== generation || (!this.proxy && !this.connectingProxy)) return;
        this.retire();
        this.setFailure(error);
      },
    };
    const env =
      transport === "stdio" && lp
        ? {
            LONGPORT_APP_KEY: lp.appKey ?? "",
            LONGPORT_APP_SECRET: lp.appSecret ?? "",
            LONGPORT_ACCESS_TOKEN: lp.accessToken ?? "",
          }
        : {};
    const connect = async () => {
      let proxy: PassthroughMcpProxy | undefined;
      try {
        proxy =
          transport === "hosted" && lp?.oauthAccessToken
            ? await PassthroughMcpProxy.connectHosted({
                ...options,
                accessToken: lp.oauthAccessToken,
                fetch: this.hostedFetch,
              })
            : await PassthroughMcpProxy.connectStdio({ ...options, env });
        if (controller.signal.aborted) return;
        this.connectingProxy = proxy;
        // Register only after discovery succeeds. A disable or newer configuration wins.
        const tools = await proxy.listAllowedTools();
        if (controller.signal.aborted) return;
        this.connectingProxy = undefined;
        this.proxy = proxy;
        this.runtime = {
          state: "ready",
          authentication: transport === "hosted" ? "authenticated" : "unknown",
          reachable: true,
          tools: tools.map((tool) => tool.name),
          guidance: tools.length ? "只读行情接口已连接。" : "已连接，但没有授权清单内的接口。",
        };
      } catch (error) {
        if (this.generation === generation) this.setFailure(error);
      } finally {
        if (this.connectingProxy === proxy) this.connectingProxy = undefined;
        if (proxy && this.proxy !== proxy) await proxy.close().catch(() => undefined);
      }
    };
    return this.track(connect());
  }

  async listTools() {
    const proxy = this.proxy;
    if (!proxy) return [];
    try {
      const tools = await proxy.listAllowedTools();
      if (this.proxy !== proxy) return [];
      this.runtime = { ...this.runtime, tools: tools.map((tool) => tool.name) };
      return tools;
    } catch {
      return [];
    }
  }

  private setFailure(error: unknown): void {
    if (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403)) {
      this.setState(
        "unauthorized",
        `Longbridge 拒绝认证（HTTP ${error.code}），请更新 OAuth access token 或检查授权范围。`,
        "unauthorized",
      );
    } else if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      this.setState(
        "not_installed",
        "未找到本机兼容的 longport-mcp 程序，请安装兼容版本或选择官方在线服务。",
      );
    } else {
      this.setState(
        "unavailable",
        "Longbridge 连接或接口目录不可用，请检查网络、程序版本及授权配置后重新保存。",
      );
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.retire();
    await Promise.allSettled(this.pending);
  }
}
