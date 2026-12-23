import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { catchError, Observable, throwError, defer } from 'rxjs';
import { IncomingMessage } from 'node:http';
import { TraceContextService } from './context';
import { HttpLogLifecycle } from './http-lifecycle';
@Injectable()
export class HttpLogInterceptor implements NestInterceptor {
  constructor(private readonly context: TraceContextService, private readonly lifecycle: HttpLogLifecycle) {}
  intercept(execution: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (execution.getType() !== 'http') return next.handle();
    const req = execution.switchToHttp().getRequest<IncomingMessage & {raw?: IncomingMessage}>();
    const ctx = this.lifecycle.lookup(req.raw ?? req) ?? this.context.get();
    if (!ctx) {
      this.lifecycle.reportMissingContext();
      return next.handle();
    }
    ctx.controller = execution.getClass().name;
    ctx.handler = execution.getHandler().name;
    return new Observable(subscriber => this.context.run(ctx, () => defer(() => next.handle()).pipe(catchError((error: unknown) => {
      try { ctx.errorType = error instanceof Error ? error.name : 'UnknownError'; }
      catch { ctx.errorType = 'UnknownError'; }
      this.lifecycle.recordException(req, error);
      return throwError(() => error);
    })).subscribe(subscriber)));
  }
}
