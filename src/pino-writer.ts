import pino from 'pino';
import { DEFAULT_LOG_FORMAT, type LoggingOptions, type LogRecord } from './options';
import { formatTextLog } from './text-formatter';

const textLevels: Readonly<Partial<Record<number, LogRecord['level']>>> = {
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
};

export function createLoggingBackend(options: LoggingOptions): pino.Logger {
  const destination = options.destination ?? process.stdout;
  const loggerName = options.loggerName ?? 'HttpLogLifecycle';
  const output = (options.format ?? DEFAULT_LOG_FORMAT) === 'text' ? {
    write(line: string) {
      const { level, msg, ...fields } = JSON.parse(line);
      const label = textLevels[level];
      if (!label) return;
      if (msg !== undefined) fields.message = msg;
      destination.write(formatTextLog({ ...fields, level: label }, loggerName) + '\n');
    },
  } : destination;

  return pino({
    level: options.level ?? 'debug',
    redact: options.redact,
    base: null,
    timestamp: false,
  }, output);
}
