import { Inject, Injectable } from '@nestjs/common';
import { LOGGING_OPTIONS, LoggingOptions, LogRecord, normalizeBindings } from './options';
import { TraceContextService } from './context';
import { createLoggingBackend } from './pino-writer';
@Injectable()
export class AppLogger {
  private readonly backend: ReturnType<typeof createLoggingBackend>;
  private readonly bindings: Record<string, unknown>;

  constructor(@Inject(LOGGING_OPTIONS) private readonly options: LoggingOptions, private readonly context: TraceContextService) {
    this.backend = createLoggingBackend(options);
    this.bindings = normalizeBindings(options.bindings);
  }

  emit(level: LogRecord['level'], event: string, fields: Record<string, unknown> = {}, requestId = this.context.getRequestId()): void {
    try {
      if (!this.backend.isLevelEnabled(level)) return;
      const record: Record<string, unknown> = {
        ...this.bindings, ...fields, event, timestamp: new Date().toISOString(), service: this.options.serviceName, requestId,
      };
      // Pino owns the wire keys for the level and message.
      delete record.level;
      delete record.msg;
      const { message } = record;
      if (event === 'application.log' && typeof message === 'string') {
        delete record.message;
        this.backend[level](record, message);
        return;
      }
      this.backend[level](record);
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
