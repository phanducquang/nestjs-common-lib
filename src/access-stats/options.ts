import type { FactoryProvider, ModuleMetadata } from '@nestjs/common';

export interface AccessStatsOptions {
  /** Value of the service.name resource attribute. */
  serviceName: string;
  /** OTLP/HTTP logs URL of the OpenTelemetry Collector. The module does nothing without it. */
  endpoint?: string;
  /** Headers sent to the Collector, such as authorization. */
  headers?: Readonly<Record<string, string>>;
  /** Events kept in memory while waiting for the Collector. Newer events are dropped above it. */
  maxQueueSize?: number;
}

export interface AccessStatsAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: FactoryProvider['inject'];
  useFactory: (...args: any[]) => AccessStatsOptions | Promise<AccessStatsOptions>;
}

export const ACCESS_STATS_OPTIONS = Symbol('ACCESS_STATS_OPTIONS');
export const BATCH_SIZE = 512;
const DEFAULT_MAX_QUEUE_SIZE = 20_000;

export interface NormalizedOptions {
  serviceName: string;
  endpoint?: string;
  headers: Record<string, string>;
  maxQueueSize: number;
}

function normalizeEndpoint(endpoint: string | undefined): string | undefined {
  if (endpoint === undefined || endpoint === '') return undefined;
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new Error('Invalid access stats endpoint'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid access stats endpoint');
  // Accept the Collector's base URL, as OTEL_EXPORTER_OTLP_ENDPOINT does.
  if (url.pathname === '/') url.pathname = '/v1/logs';
  return url.href;
}

export function normalizeOptions(options: AccessStatsOptions): NormalizedOptions {
  if (!options.serviceName?.trim()) throw new Error('serviceName is required');
  const maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
  if (!Number.isInteger(maxQueueSize) || maxQueueSize < BATCH_SIZE || maxQueueSize > 1_000_000) throw new Error('Invalid maxQueueSize');
  return { serviceName: options.serviceName, endpoint: normalizeEndpoint(options.endpoint), headers: { ...options.headers }, maxQueueSize };
}
