import type { LogPrincipal, LogRecord } from './options';

function escapeCodePoint(character: string): string {
  return `\\u{${character.codePointAt(0)!.toString(16)}}`;
}

function escapeText(value: unknown): string {
  return String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\\[\]()]/gu, escapeCodePoint);
}

const levelColors: Record<LogRecord['level'], number> = {
  trace: 90, debug: 36, info: 32, warn: 33, error: 31, fatal: 35,
};

// All error details here have already passed through Pino serialization and
// redaction. Never recover missing (possibly redacted) stack data.
function extractErrorStacks(error: unknown, stacks: string[], cause = false): unknown {
  if (typeof error !== 'object' || error === null || Array.isArray(error)) return error;
  const { stack, ...details } = error as Record<string, unknown>;
  if (typeof stack === 'string' && stack) {
    const lines = stack.split(/\r\n|[\r\n]/).map(line => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, escapeCodePoint));
    if (cause) lines[0] = 'Caused by: ' + lines[0];
    stacks.push(...lines.map(line => '    ' + line));
  } else if (stack !== undefined) {
    details.stack = stack;
  }
  if ('cause' in details) details.cause = extractErrorStacks(details.cause, stacks, true);
  return details;
}

function formatAttributes(attributes: Record<string, unknown>): string {
  const stacks: string[] = [];
  if ('err' in attributes) attributes.err = extractErrorStacks(attributes.err, stacks);
  const stackText = stacks.length ? '\n' + stacks.join('\n') : '';
  const details = Object.keys(attributes).length ? ` ${escapeText(JSON.stringify(attributes))}` : '';
  return details + stackText;
}

export function formatTextLog(record: LogRecord, loggerName: string, colorize = false, accessKeys?: readonly string[]): string {
  const { timestamp, level, service, requestId, event, context, ...fields } = record;
  const plainLabel = escapeText(level.toUpperCase()).padStart(5);
  const label = colorize ? `\u001b[${levelColors[level]}m${plainLabel}\u001b[0m` : plainLabel;
  const requestLabel = requestId ? `req:${escapeText(requestId)}` : '-';
  const isHttp = event === 'http.request.started' || event === 'http.request.completed';
  const source = escapeText(!isHttp && typeof context === 'string' && context.trim() ? context : loggerName).padEnd(40);
  const prefix = `${timestamp} ${label} ${process.pid} --- [${escapeText(service)}] [${requestLabel}] ${source} : `;
  const attributesForAccess = () => accessKeys?.length ? formatAttributes(Object.fromEntries(
    accessKeys.filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]]),
  )) : '';

  if (event === 'http.request.completed') {
    const { statusCode, outcome, durationMs, method, path, principal } = fields;
    const aborted = outcome === 'aborted';
    const status = statusCode ?? (aborted ? 'ABORTED' : '-');
    const identity = principal as LogPrincipal | undefined;
    const user = typeof identity?.name === 'string' && (typeof identity.id === 'string' || typeof identity.id === 'number')
      ? `${escapeText(identity.name)}(${escapeText(identity.id)})`
      : 'anonymous(-1)';
    const duration = typeof durationMs === 'number' ? `${Math.round(durationMs)}ms` : '-';
    const suffix = aborted && statusCode !== undefined ? '[aborted]' : '';
    return `${prefix}[${escapeText(status)}][${user}][${escapeText(method)} ${escapeText(path)}][${duration}]${suffix}${attributesForAccess()}`;
  }

  if (event === 'http.request.started') {
    return `${prefix}[${event}][${escapeText(fields.method)} ${escapeText(fields.path)}]${attributesForAccess()}`;
  }

  const { message, ...attributes } = fields;
  const text = message === undefined ? '' : ` ${escapeText(message)}`;
  return `${prefix}[${escapeText(event)}]${text}${formatAttributes(attributes)}`;
}
