import type { ModuleMetadata } from '@nestjs/common';
import type { DestinationStream, LoggerOptions } from 'pino';
export interface LogPrincipal {
  name: string;
  id: string | number;
}
export interface LogRecord {
  level: 'info' | 'warn' | 'error' | 'debug';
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
  excludePaths?: readonly string[];
  trustIncomingRequestId?: boolean;
  level?: LogRecord['level'] | 'silent';
  redact?: LoggerOptions['redact'];
  destination?: DestinationStream;
}
export interface LoggingAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: any[];
  useFactory: (...args: any[]) => LoggingOptions | Promise<LoggingOptions>;
}
export const LOGGING_OPTIONS = Symbol('LOGGING_OPTIONS');
export const DEFAULT_LOG_FORMAT = 'text';
export function normalizeOptions(o: LoggingOptions): LoggingOptions {
  if ('writer' in o) throw new Error('Use destination.write(line) instead of writer.write(record)');
  if (!o.serviceName?.trim()) throw new Error('serviceName is required');
  if (o.slowThresholdMs !== undefined && (!Number.isFinite(o.slowThresholdMs) || o.slowThresholdMs < 0)) throw new Error('Invalid slowThresholdMs');
  const format = o.format ?? DEFAULT_LOG_FORMAT;
  if (format !== 'json' && format !== 'text') throw new Error('Invalid log format');
  return {
    ...o,
    format,
    logRequestStart: o.logRequestStart ?? (format === 'json'),
    logRequestEnd: o.logRequestEnd ?? true,
    slowThresholdMs: o.slowThresholdMs ?? 1000,
    trustIncomingRequestId: o.trustIncomingRequestId === true,
    excludePaths: [...(o.excludePaths ?? [])],
  };
}
