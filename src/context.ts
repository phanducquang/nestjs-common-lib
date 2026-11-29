import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
export interface RequestContext {
  requestId: string;
  method: string;
  path: string;
  startedAt: number;
  controller?: string;
  handler?: string;
  errorType?: string;
  excluded: boolean;
}
@Injectable()
export class TraceContextService {
  private readonly storage = new AsyncLocalStorage<RequestContext>();
  run<T>(context: RequestContext, callback: () => T): T { return this.storage.run(context, callback); }
  get(): RequestContext | undefined { return this.storage.getStore(); }
  getRequestId(): string | undefined { return this.get()?.requestId; }
}
