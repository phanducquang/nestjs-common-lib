import { Inject, Injectable } from '@nestjs/common';
import { LOGGING_OPTIONS, LoggingOptions, LogRecord, normalizeBindings } from './options';
import { readRequestState, RequestContext, TraceContextService } from './context';
import { createLoggingBackend } from './pino-writer';

export const emitHttpLog = Symbol('emitHttpLog');

@Injectable()
export class AppLogger {
  private readonly backend: ReturnType<typeof createLoggingBackend>;
  private readonly bindings: Record<string, unknown>;

  constructor(@Inject(LOGGING_OPTIONS) private readonly options: LoggingOptions, private readonly context: TraceContextService) {
    this.backend = createLoggingBackend(options);
    this.bindings = normalizeBindings(options.bindings);
  }

  emit(level: LogRecord['level'], event: string, fields: Record<string, unknown> = {}, ...requestId: [requestId?: string]): void {
    if (!this.backend.isLevelEnabled(level)) return;
    const ctx = requestId.length ? undefined : this.context.get();
    const state = readRequestState(ctx);
    this.write(level, event, fields, requestId.length ? requestId[0] : ctx?.requestId, state);
  }

  [emitHttpLog](
    level: LogRecord['level'],
    event: 'http.request.started' | 'http.request.completed',
    fields: Record<string, unknown>,
    ctx: RequestContext,
    state: ReturnType<typeof readRequestState>,
  ): void {
    if (!this.backend.isLevelEnabled(level)) return;
    const bindings = this.options.includeRequestBindingsInAccessLog ? state?.bindings : undefined;
    const accessKeys = [
      ...Object.keys(bindings ?? {}),
      ...(state?.metadata ? ['req'] : []),
      ...(fields.err ? ['err'] : []),
    ];
    this.write(level, event, fields, ctx.requestId, state && { ...state, bindings }, accessKeys);
  }

  private write(level: LogRecord['level'], event: string, fields: Record<string, unknown>, requestId: string | undefined,
    state: ReturnType<typeof readRequestState>, accessKeys?: readonly string[]): void {
    try {
      const record: Record<string, unknown> = {
        ...this.bindings, ...state?.bindings, ...fields, event, timestamp: new Date().toISOString(), service: this.options.serviceName, requestId,
      };
      if (state?.ownsMetadata) {
        if (state.metadata) record.req = state.metadata;
        else delete record.req;
      }
      // Pino owns the wire keys for the level and message.
      delete record.level;
      delete record.msg;
      const { message } = record;
      if (event === 'application.log' && typeof message === 'string') {
        delete record.message;
        this.backend.write(level, record, message, accessKeys);
        return;
      }
      this.backend.write(level, record, undefined, accessKeys);
    } catch { /* Logging failure must not replace business response. */ }
  }
  /** A class-bound facade; the shared logger and request context are never mutated. */
  withContext(context: string): ContextLogger {
    if (typeof context !== 'string' || !context.trim()) throw new Error('Logger context must not be empty');
    const bind = (level: 'info' | 'warn' | 'error' | 'debug' | 'verbose' | 'fatal') =>
      (message: string, fields: Record<string, unknown> = {}) => this[level](message, { ...fields, context });
    return Object.freeze({
      info: bind('info'), warn: bind('warn'), error: bind('error'),
      debug: bind('debug'), verbose: bind('verbose'), fatal: bind('fatal'),
    });
  }
  info(message: string, fields: Record<string, unknown> = {}): void { this.emit('info', 'application.log', {...fields, message}); }
  warn(message: string, fields: Record<string, unknown> = {}): void { this.emit('warn', 'application.log', {...fields, message}); }
  error(message: string, fields: Record<string, unknown> = {}): void { this.emit('error', 'application.log', {...fields, message}); }
  debug(message: string, fields: Record<string, unknown> = {}): void { this.emit('debug', 'application.log', {...fields, message}); }
  verbose(message: string, fields: Record<string, unknown> = {}): void { this.emit('trace', 'application.log', {...fields, message}); }
  fatal(message: string, fields: Record<string, unknown> = {}): void { this.emit('fatal', 'application.log', {...fields, message}); }
}

export type ContextLogger = Readonly<Pick<AppLogger, 'info' | 'warn' | 'error' | 'debug' | 'verbose' | 'fatal'>>;
