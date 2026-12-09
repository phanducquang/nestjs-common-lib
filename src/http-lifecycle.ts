import { Inject, Injectable, INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { LOGGING_OPTIONS, LoggingOptions, LogPrincipal, isExcludedPath } from './options';
import { RequestContext, TraceContextService } from './context';
import { AppLogger } from './logger';

type Next = () => void;
@Injectable()
export class HttpLogLifecycle {
  private installed = false;
  private readonly requests = new WeakMap<IncomingMessage, RequestContext>();
  constructor(@Inject(LOGGING_OPTIONS) private readonly options: LoggingOptions, private readonly context: TraceContextService, private readonly logger: AppLogger) {}
  lookup(req: IncomingMessage): RequestContext | undefined { return this.requests.get(req); }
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
    const path = (req.url ?? '/').split('?')[0];
    const ctx: RequestContext = {requestId, method: req.method ?? 'UNKNOWN', path, startedAt: performance.now(), excluded: isExcludedPath(path, this.options.excludePaths ?? [])};
    this.requests.set(req, ctx);
    setId(requestId);
    const fields = {method: ctx.method, path: ctx.path};
    if (!ctx.excluded && this.options.logRequestStart) this.logger.emit('info', 'http.request.started', fields, requestId);
    let completed = false;
    const finish = () => terminal(false);
    const close = () => terminal(!res.writableFinished);
    const terminal = (aborted: boolean) => {
      if (completed) return;
      completed = true;
      res.removeListener('finish', finish);
      res.removeListener('close', close);
      this.requests.delete(req);
      if (ctx.excluded || !this.options.logRequestEnd) return;
      const statusCode = res.headersSent ? res.statusCode : undefined;
      const elapsedMs = performance.now() - ctx.startedAt;
      const durationMs = Math.round(elapsedMs * 1000) / 1000;
      const slow = elapsedMs >= (this.options.slowThresholdMs ?? 1000);
      const outcome = aborted ? 'aborted' : statusCode === undefined ? 'unknown' : statusCode >= 500 ? 'server_error' : statusCode >= 400 ? 'client_error' : 'success';
      const level = outcome === 'server_error' ? 'error' : aborted || slow || outcome === 'client_error' ? 'warn' : 'info';
      const principal = this.resolvePrincipal(adapterRequest);
      this.logger.emit(level, 'http.request.completed', {
        ...fields,
        statusCode,
        durationMs,
        slow,
        outcome,
        controller: ctx.controller,
        handler: ctx.handler,
        errorType: ctx.errorType,
        ...(principal && { principal }),
      }, requestId);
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
