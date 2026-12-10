import { Inject, Injectable, Optional, type LoggerService } from '@nestjs/common';
import { AppLogger } from './logger';
import { copyLogFields, LOGGING_OPTIONS, type LoggingOptions, type LogLevel } from './options';
import { errorWithStack } from './pino-writer';

function looksLikeStack(value: string): boolean {
  return /(?:^|\r?\n)\s*at\s+\S/.test(value) || /\r?\n/.test(value);
}

/**
 * Nest's final optional string is normally a context. In error(), a sole
 * stack-shaped string is a stack; (message, stack, context) is unambiguous.
 * Other arguments remain structured under params instead of being discarded.
 */
@Injectable()
export class NestLoggerAdapter implements LoggerService {
  constructor(
    private readonly logger: AppLogger,
    @Optional() @Inject(LOGGING_OPTIONS) private readonly options?: LoggingOptions,
  ) {}

  log(message: unknown, ...optionalParams: unknown[]): void { this.write('info', message, optionalParams); }
  warn(message: unknown, ...optionalParams: unknown[]): void { this.write('warn', message, optionalParams); }
  error(message: unknown, ...optionalParams: unknown[]): void { this.write('error', message, optionalParams); }
  debug(message: unknown, ...optionalParams: unknown[]): void { this.write('debug', message, optionalParams); }
  verbose(message: unknown, ...optionalParams: unknown[]): void { this.write('trace', message, optionalParams); }
  fatal(message: unknown, ...optionalParams: unknown[]): void { this.write('fatal', message, optionalParams); }

  private write(level: LogLevel, message: unknown, args: unknown[]): void {
    const isError = level === 'error' || level === 'fatal';
    const [textArg, contextArg] = args;
    if (this.options?.legacyObjectFirst && args.length === 2 && typeof textArg === 'string' &&
      typeof contextArg === 'string' && (!isError || (!looksLikeStack(textArg) && !looksLikeStack(contextArg))) &&
      message && typeof message === 'object') {
      const prototype = Object.getPrototypeOf(message);
      if (prototype === Object.prototype || prototype === null) {
        this.logger.emit(level, 'application.log', {
          ...copyLogFields(message as Record<string, unknown>, true),
          message: textArg,
          context: contextArg,
        });
        return;
      }
    }
    const params = [...args];
    const fields: Record<string, unknown> = {};
    const last = params.at(-1);
    let stack: string | undefined;
    if (typeof last === 'string' && (!isError || !looksLikeStack(last))) {
      fields.context = params.pop();
    }
    const candidate = params.at(-1);
    if (isError && typeof candidate === 'string' && (looksLikeStack(candidate) || typeof fields.context === 'string')) {
      stack = params.pop() as string;
    }
    // Nest Logger.error(message) can pass an undefined stack placeholder.
    if (isError && params.at(-1) === undefined) params.pop();
    let text: string | undefined;
    let error: Error | undefined;
    if (message instanceof Error) {
      error = message;
      text = message.message;
    } else if (typeof message === 'string') {
      text = message;
    } else {
      fields.data = message;
    }
    // Preserve an Error passed as a secondary argument.
    const errorIndex = params.findIndex(value => value instanceof Error);
    if (!error && errorIndex >= 0) error = params.splice(errorIndex, 1)[0] as Error;
    if (error) fields.err = stack === undefined ? error : { [errorWithStack]: error, stack };
    else if (stack !== undefined) fields.err = { type: 'Error', message: text ?? 'Error', stack };
    if (params.length) fields.params = params;
    this.logger.emit(level, 'application.log', { ...fields, ...(text !== undefined && { message: text }) });
  }
}
