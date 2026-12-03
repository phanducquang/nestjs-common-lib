import type { ModuleMetadata } from '@nestjs/common';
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
export interface LogWriter { write(record: LogRecord): void; }
export interface AopLogOptions {
  serviceName: string;
  format?: 'json' | 'text';
  loggerName?: string;
  resolvePrincipal?: (request: unknown) => LogPrincipal | null | undefined;
  logRequestStart?: boolean;
  logRequestEnd?: boolean;
  slowThresholdMs?: number;
  excludePaths?: readonly string[];
  trustIncomingRequestId?: boolean;
  writer?: LogWriter;
}
export interface AopLogAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: any[];
  useFactory: (...args: any[]) => AopLogOptions | Promise<AopLogOptions>;
}
export const AOP_LOG_OPTIONS = Symbol('AOP_LOG_OPTIONS');
export function normalizeOptions(o: AopLogOptions): AopLogOptions {
  if (!o.serviceName?.trim()) throw new Error('serviceName is required');
  if (o.slowThresholdMs !== undefined && (!Number.isFinite(o.slowThresholdMs) || o.slowThresholdMs < 0)) throw new Error('Invalid slowThresholdMs');
  const format = o.format ?? 'json';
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
