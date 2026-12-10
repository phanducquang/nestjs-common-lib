import pino, { multistream, stdSerializers } from 'pino';
import { DEFAULT_LOG_FORMAT, type LoggingOptions, type LogRecord } from './options';
import { formatTextLog } from './text-formatter';
import { httpException, type HttpExceptionProjection } from './http-exception';

const textLevels: Readonly<Partial<Record<number, LogRecord['level']>>> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

export const errorWithStack = Symbol('errorWithStack');

type ErrorWithStack = {
  [errorWithStack]: Error;
  stack: string;
};

function serializeError(error: Error | ErrorWithStack | HttpExceptionProjection) {
  if (error && typeof error === 'object') {
    if (httpException in error) {
      const { [httpException]: _, ...projection } = error;
      return projection;
    }
    if (errorWithStack in error) {
      const serialized = stdSerializers.errWithCause(error[errorWithStack]);
      serialized.stack = error.stack;
      return serialized;
    }
  }
  return stdSerializers.errWithCause(error);
}

export function createLoggingBackend(options: LoggingOptions) {
  if (options.splitErrorStream && options.destination) {
    throw new Error('splitErrorStream cannot be combined with destination');
  }
  const destination = options.destination ?? process.stdout;
  const loggerName = options.loggerName ?? 'HttpLogLifecycle';
  const format = options.format ?? DEFAULT_LOG_FORMAT;
  let accessKeys: readonly string[] | undefined;
  const output = format === 'text' ? {
    write(line: string) {
      const { level, msg, ...fields } = JSON.parse(line);
      const label = textLevels[level];
      if (!label) return;
      if (msg !== undefined) fields.message = msg;
      const stream = options.splitErrorStream && level >= 50 ? process.stderr : destination;
      stream.write(formatTextLog({ ...fields, level: label }, loggerName, options.colorize === true, accessKeys) + '\n');
    },
  } : options.splitErrorStream ? multistream([
    { level: 'trace', stream: process.stdout },
    { level: 'error', stream: process.stderr },
  ], { dedupe: true }) : destination;

  const logger = pino({
    level: options.level ?? 'debug',
    redact: options.redact,
    serializers: { err: serializeError },
    base: null,
    timestamp: false,
  }, output);
  return {
    isLevelEnabled: (level: LogRecord['level']) => logger.isLevelEnabled(level),
    write(level: LogRecord['level'], record: Record<string, unknown>, message?: string, keys?: readonly string[]) {
      const previous = accessKeys;
      // Pino calls the Text destination synchronously. Scope only field names
      // to this write, including when a custom destination logs recursively.
      accessKeys = keys;
      try { logger[level](record, message); }
      finally { accessKeys = previous; }
    },
  };
}
