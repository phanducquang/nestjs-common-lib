import { Inject, Injectable, INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { DEFAULT_EXCEPTION_STATUS, LOGGING_OPTIONS, LoggingOptions, LogPrincipal, isExcludedPath } from './options';
import {
  captureRequestException, closeHttpContext, openHttpContext, readRequestState, refreshHttpMetadata, RequestContext,
  TraceContextService,
} from './context';
import { AppLogger, emitHttpLog } from './logger';
import { captureException, projectHttpException } from './http-exception';
import { createRequestMetadataReader } from './request-metadata';

type Next = () => void;
type FastifyHookRequest = { raw: IncomingMessage };
type FastifyHookReply = { raw: ServerResponse; header(name: string, value: string): unknown };
type FastifyInstance = {
  addHook(name: 'onRequest', hook: (req: FastifyHookRequest, reply: FastifyHookReply, done: Next) => void): unknown;
};

export type HttpRequestOutcome = 'success' | 'client_error' | 'server_error' | 'aborted' | 'unknown';

/** One finished HTTP request, reported whether or not its access log is written. */
export interface HttpRequestCompleted {
  requestId: string;
  method: string;
  /** Route template such as /users/:id. Missing when no route matched or a middleware answered first. */
  route?: string;
  statusCode?: number;
  durationMs: number;
  outcome: HttpRequestOutcome;
  /** Missing for anonymous requests. */
  principal?: LogPrincipal;
}

export type HttpRequestCompletedListener = (event: HttpRequestCompleted) => void;

interface HttpBinding {
  adapterRequest: unknown;
  startPending: boolean;
}

function splitUrl(url: string) {
  const queryStart = url.indexOf('?');
  return { url, queryStart, path: queryStart < 0 ? url : url.slice(0, queryStart) };
}

/** Fastify exposes the template in routeOptions, Express in route once its router has matched. */
function routeTemplate(adapterRequest: unknown): string | undefined {
  try {
    const request = adapterRequest as { routeOptions?: { url?: unknown }; baseUrl?: unknown; route?: { path?: unknown } };
    if (typeof request.routeOptions?.url === 'string') return request.routeOptions.url;
    if (typeof request.route?.path !== 'string') return;
    return (typeof request.baseUrl === 'string' ? request.baseUrl : '') + request.route.path;
  } catch { return; }
}

@Injectable()
export class HttpLogLifecycle {
  private installed = false;
  private warnedMissingContext = false;
  private readonly requests = new WeakMap<IncomingMessage, RequestContext>();
  private readonly bindings = new WeakMap<RequestContext, HttpBinding>();
  private readonly completedListeners = new Set<HttpRequestCompletedListener>();
  private readonly readMetadata: ReturnType<typeof createRequestMetadataReader>;
  constructor(@Inject(LOGGING_OPTIONS) private readonly options: LoggingOptions, private readonly context: TraceContextService, private readonly logger: AppLogger) {
    this.readMetadata = createRequestMetadataReader(options.requestMetadata);
  }
  lookup(req: IncomingMessage): RequestContext | undefined { return this.requests.get(req); }

  /**
   * Observe finished requests, except those matching excludePaths. Access log
   * settings such as level and logRequestEnd do not affect listeners. Returns
   * a function that removes the listener.
   */
  onRequestCompleted(listener: HttpRequestCompletedListener): () => void {
    this.completedListeners.add(listener);
    return () => { this.completedListeners.delete(listener); };
  }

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

  /** Warn once when an HTTP request reaches Nest without the lifecycle having run. */
  reportMissingContext(): void {
    if (this.warnedMissingContext) return;
    this.warnedMissingContext = true;
    this.logger.warn('HTTP request reached Nest without a logging context. Call installHttpLogging(app) before app.init() or app.listen()', {
      context: 'HttpLogLifecycle',
    });
  }

  install(app: INestApplication): void {
    if (this.installed) return;
    // Express appends middleware after Nest's router once the app is initialized, so a late call would log nothing.
    if ((app as unknown as { isInitialized?: unknown }).isInitialized === true) {
      throw new Error('installHttpLogging(app) must be called before app.init() or app.listen()');
    }
    const adapter = app.getHttpAdapter();
    switch (adapter.getType()) {
      case 'fastify':
        this.installFastify(app, adapter.getInstance());
        break;
      case 'express':
        app.use((req: IncomingMessage, res: ServerResponse, next: Next) => this.handle(req, res, next));
        break;
      default: throw new Error(`Unsupported HTTP adapter: ${adapter.getType()}`);
    }
    this.installed = true;
  }

  private installFastify(app: INestApplication, instance: FastifyInstance): void {
    try {
      // NestFactory.create() registers @fastify/middie before main.ts runs, so its onRequest hook precedes
      // any hook added here. The first middleware opens the context before Nest middleware can answer.
      app.use((req: IncomingMessage, res: ServerResponse, next: Next) => {
        this.open(req, res, next, id => { res.setHeader('x-request-id', id); }, req, true);
      });
    } catch { /* With skipMiddie and no middie registered yet, the onRequest hook opens the context. */ }
    instance.addHook('onRequest', (req, reply, done) => {
      const ctx = this.requests.get(req.raw);
      if (!ctx) {
        this.open(req.raw, reply.raw, done, id => { reply.header('x-request-id', id); }, req, false);
        return;
      }
      reply.header('x-request-id', ctx.requestId);
      this.attachAdapterRequest(ctx, req.raw, req);
      done();
    });
  }

  handle(
    req: IncomingMessage,
    res: ServerResponse,
    next: Next,
    setId = (id: string) => { res.setHeader('x-request-id', id); },
    adapterRequest: unknown = req,
  ): void {
    this.open(req, res, next, setId, adapterRequest, false);
  }

  /**
   * Opens the request context. A deferred start waits for the adapter request
   * (Fastify's validated client IP); a request answered earlier logs it on completion.
   */
  private open(
    req: IncomingMessage, res: ServerResponse, next: Next, setId: (id: string) => void, adapterRequest: unknown, deferStart: boolean,
  ): void {
    const incoming = req.headers['x-request-id'];
    const requestId = this.options.trustIncomingRequestId && typeof incoming === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(incoming) ? incoming : randomUUID();
    // Strip query string (may contain credentials); do not decode path.
    const { url, queryStart, path } = splitUrl(req.url ?? '/');
    const ctx: RequestContext = {requestId, method: req.method ?? 'UNKNOWN', path, startedAt: performance.now(), excluded: isExcludedPath(path, this.options.excludePaths ?? [])};
    const binding: HttpBinding = { adapterRequest, startPending: true };
    this.requests.set(req, ctx);
    this.bindings.set(ctx, binding);
    openHttpContext(ctx, this.readMetadata?.(req, adapterRequest, path, url, queryStart));
    setId(requestId);
    if (!deferStart) this.logStart(ctx, binding);
    let completed = false;
    const finish = () => terminal(false);
    const close = () => terminal(!res.writableFinished);
    const terminal = (aborted: boolean) => {
      if (completed) return;
      completed = true;
      res.removeListener('finish', finish);
      res.removeListener('close', close);
      this.requests.delete(req);
      this.logStart(ctx, binding);
      const state = closeHttpContext(ctx);
      if (ctx.excluded || (!this.options.logRequestEnd && !this.completedListeners.size)) return;
      const statusCode = res.headersSent ? res.statusCode : undefined;
      const elapsedMs = performance.now() - ctx.startedAt;
      const durationMs = Math.round(elapsedMs * 1000) / 1000;
      const slow = elapsedMs >= (this.options.slowThresholdMs ?? 1000);
      const outcome: HttpRequestOutcome = aborted ? 'aborted' : statusCode === undefined ? 'unknown' : statusCode >= 500 ? 'server_error' : statusCode >= 400 ? 'client_error' : 'success';
      const principal = this.resolvePrincipal(binding.adapterRequest);
      this.notifyCompleted(ctx, binding, { statusCode, durationMs, outcome, principal });
      if (!this.options.logRequestEnd) return;
      const level = outcome === 'server_error' ? 'error' : aborted || slow || outcome === 'client_error' ? 'warn' : 'info';
      const minStatus = this.options.exceptionLogging?.minStatusCode ?? DEFAULT_EXCEPTION_STATUS;
      const exception = state?.exception;
      const err = exception && statusCode !== undefined && statusCode >= minStatus && statusCode <= 599
        ? projectHttpException(exception, statusCode) : undefined;
      this.logger[emitHttpLog](level, 'http.request.completed', {
        method: ctx.method,
        path: ctx.path,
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

  private notifyCompleted(
    ctx: RequestContext, binding: HttpBinding,
    result: Pick<HttpRequestCompleted, 'statusCode' | 'durationMs' | 'outcome' | 'principal'>,
  ): void {
    if (!this.completedListeners.size) return;
    const event = Object.freeze({
      requestId: ctx.requestId, method: ctx.method, route: routeTemplate(binding.adapterRequest), ...result,
    });
    for (const listener of this.completedListeners) {
      try { listener(event); }
      catch { /* An observer must not affect the response or the access log. */ }
    }
  }

  private attachAdapterRequest(ctx: RequestContext, raw: IncomingMessage, adapterRequest: unknown): void {
    const binding = this.bindings.get(ctx);
    if (!binding) return;
    binding.adapterRequest = adapterRequest;
    if (this.readMetadata) {
      const { url, queryStart } = splitUrl(raw.url ?? '/');
      refreshHttpMetadata(ctx, this.readMetadata(raw, adapterRequest, ctx.path, url, queryStart));
    }
    this.logStart(ctx, binding);
  }

  private logStart(ctx: RequestContext, binding: HttpBinding): void {
    if (!binding.startPending) return;
    binding.startPending = false;
    if (ctx.excluded || !this.options.logRequestStart) return;
    this.logger[emitHttpLog]('info', 'http.request.started', { method: ctx.method, path: ctx.path }, ctx, readRequestState(ctx));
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
