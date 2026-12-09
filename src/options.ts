import type { ModuleMetadata } from '@nestjs/common';
import type { DestinationStream, LoggerOptions } from 'pino';
export interface LogPrincipal {
  name: string;
  id: string | number;
}
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
export interface LogRecord {
  level: LogLevel;
  event: string;
  timestamp: string;
  service: string;
  requestId?: string;
  [key: string]: unknown;
}
export interface LoggingOptions {
  serviceName: string;
  format?: 'json' | 'text';
  loggerName?: string;
  resolvePrincipal?: (request: unknown) => LogPrincipal | null | undefined;
  logRequestStart?: boolean;
  logRequestEnd?: boolean;
  slowThresholdMs?: number;
  excludePaths?: readonly (string | RegExp)[];
  trustIncomingRequestId?: boolean;
  level?: LogRecord['level'] | 'silent';
  bindings?: Readonly<Record<string, unknown>>;
  redact?: LoggerOptions['redact'];
  colorize?: boolean;
  splitErrorStream?: boolean;
  destination?: DestinationStream;
}
export interface LoggingAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: any[];
  useFactory: (...args: any[]) => LoggingOptions | Promise<LoggingOptions>;
}
export const LOGGING_OPTIONS = Symbol('LOGGING_OPTIONS');
export const DEFAULT_LOG_FORMAT = 'text';
// Reserved keys cannot be supplied by static bindings. Per-event values own these keys.
const reservedBindings = new Set([
  'level', 'msg', 'message', 'timestamp', 'service', 'requestId', 'event', 'context',
  'method', 'path', 'statusCode', 'durationMs', 'slow', 'outcome',
  'controller', 'handler', 'errorType', 'principal', 'err',
]);
export function normalizeBindings(bindings?: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(bindings ?? {}).filter(([key]) => !reservedBindings.has(key)));
}
export function isExcludedPath(path: string, patterns: readonly (string | RegExp)[]): boolean {
  return patterns.some(pattern => {
    if (typeof pattern === 'string') return pattern === path;
    pattern.lastIndex = 0;
    try { return pattern.test(path); }
    finally { pattern.lastIndex = 0; }
  });
}
export function normalizeOptions(o: LoggingOptions): LoggingOptions {
  if ('writer' in o) throw new Error('Use destination.write(line) instead of writer.write(record)');
  if (!o.serviceName?.trim()) throw new Error('serviceName is required');
  if (o.slowThresholdMs !== undefined && (!Number.isFinite(o.slowThresholdMs) || o.slowThresholdMs < 0)) throw new Error('Invalid slowThresholdMs');
  if (o.splitErrorStream && o.destination) throw new Error('splitErrorStream cannot be combined with destination');
  const format = o.format ?? DEFAULT_LOG_FORMAT;
  if (format !== 'json' && format !== 'text') throw new Error('Invalid log format');
  return {
    ...o,
    format,
    colorize: o.colorize === true,
    splitErrorStream: o.splitErrorStream === true,
    logRequestStart: o.logRequestStart ?? (format === 'json'),
    logRequestEnd: o.logRequestEnd ?? true,
    slowThresholdMs: o.slowThresholdMs ?? 1000,
    trustIncomingRequestId: o.trustIncomingRequestId === true,
    excludePaths: (o.excludePaths ?? []).map(pattern => typeof pattern === 'string' ? pattern : new RegExp(pattern.source, pattern.flags)),
    bindings: normalizeBindings(o.bindings),
  };
}
