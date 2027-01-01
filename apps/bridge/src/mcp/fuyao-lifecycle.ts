import type { FuyaoRuntime } from "@anchor/shared";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { redactCredentialText } from "../config/credential-redaction.js";
import {
  type CredentialsStore,
  credentialValues,
  fuyaoEndpointUrl,
  isFuyaoConfigured,
} from "../config/credentials.js";
import {
  FUYAO_DEFAULT_ENDPOINT_URL,
  FUYAO_TOOL_PREFIX,
  MAX_FUYAO_TOOLS,
  isFuyaoToolAllowed,
  validateFuyaoApiKey,
  validateFuyaoEndpointUrl,
} from "../config/mcp-presets.js";
import type { AnchorRepository } from "../db/repository.js";
import { PassthroughMcpProxy } from "./passthrough-proxy.js";

/** Owns the optional THS Fuyao connector for the lifetime of the Bridge, including pending connections. */
export class FuyaoLifecycle {
  private generation = 0;
  private closed = false;
  private controller: AbortController | undefined;
  private proxy: PassthroughMcpProxy | undefined;
  private connectingProxy: PassthroughMcpProxy | undefined;
  private readonly pending = new Set<Promise<void>>();
  private readonly knownSecrets = new Set<string>();
  private currentEndpointUrl: string = FUYAO_DEFAULT_ENDPOINT_URL;
  private runtime: FuyaoRuntime = {
    state: "disabled",
    reachable: false,
    tools: [],
    guidance: "启用同花顺扶摇后可连接 A 股官方三表与公告深度查询服务。",
  };

  constructor(
    private readonly credentials: CredentialsStore,
    private readonly repository: AnchorRepository,
    private readonly fuyaoFetch?: typeof fetch,
  ) {}

  get activeProxy(): PassthroughMcpProxy | undefined {
    return this.proxy;
  }

  get status(): FuyaoRuntime {
    return this.runtime;
  }

  get endpointUrl(): string {
    return this.currentEndpointUrl;
  }

  private setState(state: FuyaoRuntime["state"], guidance: string): void {
    this.runtime = {
      state,
      guidance: redactCredentialText(guidance, [...this.knownSecrets]),
      reachable: false,
      tools: [],
    };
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
      this.setState("unavailable", "无法读取同花顺扶摇本地配置，请检查凭证文件或服务地址格式。");
      return Promise.resolve();
    }
    const fuyao = credentials.fuyao;
    this.rememberCredentials(credentials);

    let resolvedEndpoint: URL;
    try {
      resolvedEndpoint = validateFuyaoEndpointUrl(fuyaoEndpointUrl(fuyao));
    } catch {
      this.currentEndpointUrl = FUYAO_DEFAULT_ENDPOINT_URL;
      this.setState("unavailable", "同花顺扶摇服务地址格式无效，请使用官方服务地址。");
      return Promise.resolve();
    }
    this.currentEndpointUrl = resolvedEndpoint.href;

    const configured = isFuyaoConfigured(fuyao);
    if (!(fuyao?.enabled ?? configured)) {
      this.setState("disabled", "同花顺扶摇已停用。");
      return Promise.resolve();
    }
    if (!configured || !fuyao?.apiKey) {
      this.setState("unconfigured", "请配置同花顺扶摇 API Key 后保存启用。");
      return Promise.resolve();
    }

    let apiKey: string;
    try {
      apiKey = validateFuyaoApiKey(fuyao.apiKey);
    } catch {
      this.setState("unavailable", "同花顺扶摇 API Key 格式无效，请重新检查后保存。");
      return Promise.resolve();
    }

    const controller = new AbortController();
    this.controller = controller;
    this.setState("connecting", "正在连接同花顺扶摇只读数据服务。");

    const connect = async () => {
      let proxy: PassthroughMcpProxy | undefined;
      try {
        proxy = await PassthroughMcpProxy.connectStreamableHttp({
          repository: this.repository,
          endpointUrl: resolvedEndpoint,
          headers: { "X-api-key": apiKey },
          providerLabel: "同花顺扶摇",
          prefix: FUYAO_TOOL_PREFIX,
          isToolAllowed: isFuyaoToolAllowed,
          sourceNamespace: "ths_fuyao",
          maxTools: MAX_FUYAO_TOOLS,
          signal: controller.signal,
          secrets: () => [...this.knownSecrets],
          fetch: this.fuyaoFetch,
          onConnectionFailure: (error: unknown) => {
            if (this.generation !== generation || (!this.proxy && !this.connectingProxy)) return;
            this.retire();
            this.setFailure(error);
          },
        });
        if (controller.signal.aborted || this.closed || this.generation !== generation) return;
        this.connectingProxy = proxy;
        // Register only after discovery succeeds. A disable, close, or newer configuration wins.
        const tools = await proxy.listAllowedTools();
        if (controller.signal.aborted || this.closed || this.generation !== generation) return;
        this.connectingProxy = undefined;
        this.proxy = proxy;
        this.runtime = {
          state: "ready",
          reachable: true,
          tools: tools.map((tool) => tool.name),
          guidance: tools.length
            ? "同花顺扶摇只读数据服务已连接。"
            : "已连接同花顺扶摇，但当前没有可用的只读数据接口。",
        };
      } catch (error) {
        if (this.generation === generation && !this.closed) this.setFailure(error);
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
        `同花顺扶摇认证失败（HTTP ${error.code}），请检查 API Key 是否有效或具备访问权限。`,
      );
    } else {
      this.setState(
        "unavailable",
        "同花顺扶摇连接或数据目录不可用，请检查网络、官方服务地址及 API Key 后重试。",
      );
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.retire();
    await Promise.allSettled(this.pending);
  }
}
