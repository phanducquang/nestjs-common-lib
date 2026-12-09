import type { LogPrincipal, LogRecord } from './options';

function escapeCodePoint(character: string): string {
  return `\\u{${character.codePointAt(0)!.toString(16)}}`;
}

function escapeText(value: unknown): string {
  return String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\\[\]()]/gu, escapeCodePoint);
}

export function formatTextLog(record: LogRecord, loggerName: string): string {
  const { timestamp, level, service, requestId, event, context, ...fields } = record;
  const label = escapeText(level.toUpperCase()).padStart(5);
  const requestLabel = requestId ? `req:${escapeText(requestId)}` : '-';
  const isHttp = event === 'http.request.started' || event === 'http.request.completed';
  const source = escapeText(!isHttp && typeof context === 'string' && context.trim() ? context : loggerName).padEnd(40);
  const prefix = `${timestamp} ${label} ${process.pid} --- [${escapeText(service)}] [${requestLabel}] ${source} : `;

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
    return `${prefix}[${escapeText(status)}][${user}][${escapeText(method)} ${escapeText(path)}][${duration}]${suffix}`;
  }

  if (event === 'http.request.started') {
    return `${prefix}[${event}][${escapeText(fields.method)} ${escapeText(fields.path)}]`;
  }

  const { message, ...attributes } = fields;
  let stackText = '';
  const err = attributes.err;
  if (typeof err === 'object' && err !== null
    && 'stack' in err && typeof err.stack === 'string' && err.stack) {
    const { stack, ...errorDetails } = err;
    attributes.err = errorDetails;
    stackText = '\n' + stack.split(/\r\n|[\r\n]/)
      .map(line => '    ' + line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, escapeCodePoint))
      .join('\n');
  }
  const text = message === undefined ? '' : ` ${escapeText(message)}`;
  const details = Object.keys(attributes).length ? ` ${escapeText(JSON.stringify(attributes))}` : '';
  return `${prefix}[${escapeText(event)}]${text}${details}${stackText}`;
}
