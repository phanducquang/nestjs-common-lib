import type { LogPrincipal, LogRecord } from './options';

function escapeText(value: unknown): string {
  return String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\\[\]()]/gu, character => {
    return `\\u{${character.codePointAt(0)!.toString(16)}}`;
  });
}

export function formatTextLog(record: LogRecord, loggerName: string): string {
  const { timestamp, level, service, requestId, event, ...fields } = record;
  const label = escapeText(level.toUpperCase()).padStart(5);
  const requestLabel = requestId ? `req:${escapeText(requestId)}` : '-';
  const source = escapeText(loggerName).padEnd(40);
  const prefix = `${timestamp} ${label} ${process.pid} --- [${escapeText(service)}] [${requestLabel}] ${source} : `;

  if (event === 'http.request.completed') {
    const { statusCode, outcome, durationMs, method, path, principal } = fields;
    const aborted = outcome === 'aborted';
    const status = statusCode ?? (aborted ? 'ABORTED' : '-');
    const identity = principal as LogPrincipal | undefined;
    const user = identity ? `${escapeText(identity.name)}(${escapeText(identity.id)})` : 'anonymous(-1)';
    const duration = typeof durationMs === 'number' ? `${Math.round(durationMs)}ms` : '-';
    const suffix = aborted && statusCode !== undefined ? '[aborted]' : '';
    return `${prefix}[${escapeText(status)}][${user}][${escapeText(method)} ${escapeText(path)}][${duration}]${suffix}`;
  }

  if (event === 'http.request.started') {
    return `${prefix}[${event}][${escapeText(fields.method)} ${escapeText(fields.path)}]`;
  }

  const { message, ...attributes } = fields;
  const text = message === undefined ? '' : ` ${escapeText(message)}`;
  const details = Object.keys(attributes).length ? ` ${escapeText(JSON.stringify(attributes))}` : '';
  return `${prefix}[${escapeText(event)}]${text}${details}`;
}
