import type { NormalizedErrorCode } from "@anchor/shared";

export interface DataSourceErrorOptions {
  source: string;
  message: string;
  guidance: string;
  status?: number | undefined;
  cause?: unknown;
}

export class DataSourceError extends Error {
  readonly code: NormalizedErrorCode = "DATA_SOURCE_ERROR";
  readonly source: string;
  readonly guidance: string;
  readonly status?: number | undefined;

  constructor(options: DataSourceErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DataSourceError";
    this.source = options.source;
    this.guidance = options.guidance;
    this.status = options.status;
  }
}
