import { Inject, Injectable, INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { DEFAULT_EXCEPTION_STATUS, LOGGING_OPTIONS, LoggingOptions, LogPrincipal, isExcludedPath } from './options';
import {
  captureRequestException, closeHttpContext, openHttpContext, readRequestState, RequestContext, TraceContextService,
} from './context';
import { AppLogger, emitHttpLog } from './logger';
import { captureException, projectHttpException } from './http-exception';
import { createRequestMetadataReader } from './request-metadata';

type Next = () => void;
@Injectable()
export class HttpLogLifecycle {
  private installed = false;
  private readonly requests = new WeakMap<IncomingMessage, RequestContext>();
  private readonly readMetadata: ReturnType<typeof createRequestMetadataReader>;
  constructor(@Inject(LOGGING_OPTIONS) private readonly options: LoggingOptions, private readonly context: TraceContextService, private readonly logger: AppLogger) {
    this.readMetadata = createRequestMetadataReader(options.requestMetadata);
  }
  lookup(req: IncomingMessage): RequestContext | undefined { return this.requests.get(req); }

  /** Capture an exception before an application filter sends the response. */
  recordException(request: unknown, error: unknown): void {
    const policy = this.options.exceptionLogging;
    if (!policy?.enabled || !this.options.logRequestEnd || !request || typeof request !== 'object') return;
    try {
      const raw = request as IncomingMessage & { raw?: IncomingMessage };
      const ctx = this.requests.get(raw) ?? this.requests.get(raw.raw as IncomingMessage);
      if (!ctx || ctx.excluded) return;
      captureRequestException(ctx, () => captureException(error, policy.includeStack === true));
    } catch { /* HTTP error logging must not interfere with exception filters. */ }
  }
  install(app: INestApplication): void {
    if (this.installed) return;
    const adapter = app.getHttpAdapter();
    switch (adapter.getType()) {
      case 'fastify':
        adapter.getInstance().addHook('onRequest', (req: {raw: IncomingMessage}, reply: {raw: ServerResponse; header(name: string, value: string): unknown}, done: Next) => {
          this.handle(req.raw, reply.raw, done, (id) => { reply.header('x-request-id', id); }, req);
        });
        break;
      case 'express':
        app.use((req: IncomingMessage, res: ServerResponse, next: Next) => this.handle(req, res, next));
        break;
      default: throw new Error(`Unsupported HTTP adapter: ${adapter.getType()}`);
    }
    this.installed = true;
  }
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    next: Next,
    setId = (id: string) => { res.setHeader('x-request-id', id); },
    adapterRequest: unknown = req,
  ): void {
    const incoming = req.headers['x-request-id'];
    const requestId = this.options.trustIncomingRequestId && typeof incoming === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(incoming) ? incoming : randomUUID();
    // Strip query string (may contain credentials); do not decode path.
    const url = req.url ?? '/';
    const queryStart = url.indexOf('?');
    const path = queryStart < 0 ? url : url.slice(0, queryStart);
    const ctx: RequestContext = {requestId, method: req.method ?? 'UNKNOWN', path, startedAt: performance.now(), excluded: isExcludedPath(path, this.options.excludePaths ?? [])};
    this.requests.set(req, ctx);
    openHttpContext(ctx, this.readMetadata?.(req, adapterRequest, path, url, queryStart));
    setId(requestId);
    const fields = {method: ctx.method, path: ctx.path};
    if (!ctx.excluded && this.options.logRequestStart) {
      this.logger[emitHttpLog]('info', 'http.request.started', fields, ctx, readRequestState(ctx));
    }
    let completed = false;
    const finish = () => terminal(false);
    const close = () => terminal(!res.writableFinished);
    const terminal = (aborted: boolean) => {
      if (completed) return;
      completed = true;
      res.removeListener('finish', finish);
      res.removeListener('close', close);
      this.requests.delete(req);
      const state = closeHttpContext(ctx);
      if (ctx.excluded || !this.options.logRequestEnd) return;
      const statusCode = res.headersSent ? res.statusCode : undefined;
      const elapsedMs = performance.now() - ctx.startedAt;
      const durationMs = Math.round(elapsedMs * 1000) / 1000;
      const slow = elapsedMs >= (this.options.slowThresholdMs ?? 1000);
      const outcome = aborted ? 'aborted' : statusCode === undefined ? 'unknown' : statusCode >= 500 ? 'server_error' : statusCode >= 400 ? 'client_error' : 'success';
      const level = outcome === 'server_error' ? 'error' : aborted || slow || outcome === 'client_error' ? 'warn' : 'info';
      const principal = this.resolvePrincipal(adapterRequest);
      const minStatus = this.options.exceptionLogging?.minStatusCode ?? DEFAULT_EXCEPTION_STATUS;
      const exception = state?.exception;
      const err = exception && statusCode !== undefined && statusCode >= minStatus && statusCode <= 599
        ? projectHttpException(exception, statusCode) : undefined;
      this.logger[emitHttpLog](level, 'http.request.completed', {
        ...fields,
        statusCode,
        durationMs,
        slow,
        outcome,
        controller: ctx.controller,
        handler: ctx.handler,
        errorType: ctx.errorType,
        ...(principal && { principal }),
        ...(err && { err }),
      }, ctx, state);
    };
    res.once('finish', finish);
    res.once('close', close);
    this.context.run(ctx, next);
  }

  private resolvePrincipal(request: unknown): LogPrincipal | undefined {
    try {
      const principal = this.options.resolvePrincipal?.(request);
      if (!principal) return;
      const { name, id } = principal;
      const validId = typeof id === 'string' ? Boolean(id.trim()) : Number.isFinite(id);
      if (typeof name === 'string' && name.trim() && validId) return { name, id };
    } catch { /* Identity lookup failure falls back to an anonymous access log. */ }
  }
}
export function installHttpLogging(app: INestApplication): void { app.get(HttpLogLifecycle).install(app); }
