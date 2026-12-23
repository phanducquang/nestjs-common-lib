import { STATUS_CODES } from 'node:http';

export const httpException = Symbol('httpException');

export interface CapturedException {
  type: string;
  stack?: string;
  cause?: CapturedException;
}

export interface HttpExceptionProjection {
  [httpException]: true;
  type: string;
  message: string;
  stack?: string;
  cause?: HttpExceptionProjection;
}

function readProperty(error: object, key: string): unknown {
  try { return Reflect.get(error, key); }
  catch { return undefined; }
}

export function exceptionType(error: unknown): string {
  if (!error || typeof error !== 'object') return 'UnknownError';
  const name = readProperty(error, 'name');
  if (typeof name !== 'string') return 'UnknownError';
  const type = name.slice(0, 128);
  return /^[A-Za-z_$][A-Za-z0-9_.$-]*$/.test(type) ? type : 'UnknownError';
}

function captureFrames(error: object): string | undefined {
  const stack = readProperty(error, 'stack');
  if (typeof stack !== 'string') return;
  const name = readProperty(error, 'name');
  const message = readProperty(error, 'message');
  let headerEnd = stack.indexOf('\n');
  if (typeof name === 'string' && typeof message === 'string' && message && stack.startsWith(`${name}: ${message}`)) {
    headerEnd = stack.indexOf('\n', name.length + 2 + message.length);
  }
  if (headerEnd < 0) return;
  const frames: string[] = [];
  let bytes = 0;
  let start = headerEnd + 1;
  while (start < stack.length && frames.length < 20) {
    const next = stack.indexOf('\n', start);
    const end = next < 0 ? stack.length : next;
    if (end - start > 4096) break;
    const frame = stack.slice(start, end).replace(/\r$/, '');
    if (!/^ +at \S/.test(frame)) break;
    bytes += Buffer.byteLength(frame) + (frames.length ? 1 : 0);
    if (bytes > 4096) break;
    frames.push(frame);
    start = end + 1;
  }
  return frames.length ? frames.join('\n') : undefined;
}

export function captureException(error: unknown, includeStack: boolean): CapturedException {
  const seen = new Set<object>();
  function project(value: unknown, depth: number): CapturedException {
    const captured: CapturedException = { type: exceptionType(value) };
    if (!value || typeof value !== 'object') return captured;
    seen.add(value);
    if (includeStack) {
      const stack = captureFrames(value);
      if (stack) captured.stack = stack;
    }
    if (depth < 2) {
      const cause = readProperty(value, 'cause');
      if (cause && typeof cause === 'object' && !seen.has(cause)) captured.cause = project(cause, depth + 1);
    }
    return captured;
  }
  return project(error, 0);
}

export function projectHttpException(captured: CapturedException, status: number): HttpExceptionProjection {
  return {
    [httpException]: true,
    type: captured.type,
    message: STATUS_CODES[status] ?? `HTTP ${status}`,
    ...(captured.stack && { stack: captured.stack }),
    ...(captured.cause && { cause: projectHttpException(captured.cause, status) }),
  };
}
