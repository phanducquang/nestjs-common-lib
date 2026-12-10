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
export interface RequestMetadataOptions {
  method?: boolean;
  path?: boolean;
  remoteAddress?: boolean;
  clientIp?: boolean;
  queryString?: boolean;
  queryAllowlist?: readonly string[];
  /** UTF-8 byte limit applied separately to raw and serialized query data. */
  maxQueryLength?: number;
}
export interface HttpExceptionLoggingOptions {
  enabled?: boolean;
  minStatusCode?: number;
  includeStack?: boolean;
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
  requestMetadata?: RequestMetadataOptions;
  includeRequestBindingsInAccessLog?: boolean;
  legacyObjectFirst?: boolean;
  exceptionLogging?: HttpExceptionLoggingOptions;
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
const reservedEnrichment = new Set(['req', 'res', 'query', 'params', '__proto__', 'constructor', 'prototype', 'toJSON']);
export function copyLogFields(fields: Readonly<Record<string, unknown>>, objectFirst = false): Record<string, unknown> {
  return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(fields))
    .filter(([key, property]) => property.enumerable && 'value' in property && property.value !== undefined &&
      !reservedEnrichment.has(key) && (!reservedBindings.has(key) || (objectFirst && (key === 'statusCode' || key === 'err'))))
    .map(([key, property]) => [key, property.value]));
}

const forbiddenQueryNames = new Set([
  'password', 'token', 'access_token', 'refresh_token', 'authorization', 'api_key', 'secret',
  '__proto__', 'constructor', 'prototype', 'tojson',
]);
export function isAllowedQueryName(key: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(key) && !forbiddenQueryNames.has(key.toLowerCase());
}
export const DEFAULT_MAX_QUERY_LENGTH = 2048;
export const DEFAULT_EXCEPTION_STATUS = 500;

function validateBooleans<T extends object>(options: T, keys: readonly (keyof T)[]): void {
  for (const key of keys) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') throw new Error(`Invalid ${String(key)}`);
  }
}

function validateInteger(value: number | undefined, min: number, max: number, name: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < min || value > max)) throw new Error(`Invalid ${name}`);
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
  validateBooleans(o, ['includeRequestBindingsInAccessLog', 'legacyObjectFirst']);
  const metadata = o.requestMetadata;
  if (metadata !== undefined) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid requestMetadata');
    validateBooleans(metadata, ['method', 'path', 'remoteAddress', 'clientIp', 'queryString']);
    validateInteger(metadata.maxQueryLength, 1, 8192, 'maxQueryLength');
    if (metadata.queryAllowlist !== undefined && (!Array.isArray(metadata.queryAllowlist) ||
      Array.from(metadata.queryAllowlist).some(key => typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(key)))) {
      throw new Error('Invalid queryAllowlist');
    }
  }
  const exception = o.exceptionLogging;
  if (exception !== undefined) {
    if (!exception || typeof exception !== 'object' || Array.isArray(exception)) throw new Error('Invalid exceptionLogging');
    validateBooleans(exception, ['enabled', 'includeStack']);
    validateInteger(exception.minStatusCode, 400, 599, 'minStatusCode');
  }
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
    requestMetadata: metadata && {
      ...metadata,
      queryAllowlist: metadata.queryAllowlist?.filter(isAllowedQueryName),
      maxQueryLength: metadata.maxQueryLength ?? DEFAULT_MAX_QUERY_LENGTH,
    },
    exceptionLogging: exception && { ...exception, minStatusCode: exception.minStatusCode ?? DEFAULT_EXCEPTION_STATUS },
  };
}
