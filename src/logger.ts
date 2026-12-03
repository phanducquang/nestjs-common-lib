import { Inject, Injectable } from '@nestjs/common';
import { AOP_LOG_OPTIONS, AopLogOptions, LogRecord } from './options';
import { TraceContextService } from './context';
import { formatTextLog } from './text-formatter';
@Injectable()
export class AopLogger {
  constructor(@Inject(AOP_LOG_OPTIONS) private readonly options: AopLogOptions, private readonly context: TraceContextService) {}
  emit(level: LogRecord['level'], event: string, fields: Record<string, unknown> = {}, requestId = this.context.getRequestId()): void {
    try {
      const record: LogRecord = {...fields, level, event, timestamp: new Date().toISOString(), service: this.options.serviceName, requestId};
      if (this.options.writer) {
        this.options.writer.write(record);
        return;
      }
      const line = this.options.format === 'text'
        ? formatTextLog(record, this.options.loggerName ?? 'HttpLogLifecycle')
        : JSON.stringify(record);
      process.stdout.write(line + '\n');
    } catch { /* Logging failure must not replace business response. */ }
  }
  info(message: string, fields: Record<string, unknown> = {}): void { this.emit('info', 'application.log', {...fields, message}); }
  warn(message: string, fields: Record<string, unknown> = {}): void { this.emit('warn', 'application.log', {...fields, message}); }
  error(message: string, fields: Record<string, unknown> = {}): void { this.emit('error', 'application.log', {...fields, message}); }
  debug(message: string, fields: Record<string, unknown> = {}): void { this.emit('debug', 'application.log', {...fields, message}); }
}
