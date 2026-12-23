import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { copyLogFields } from './options';
import type { CapturedException } from './http-exception';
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

interface RequestLogState {
  bindings?: Record<string, unknown>;
  metadata?: Readonly<Record<string, unknown>>;
  ownsMetadata?: boolean;
  exception?: CapturedException;
  closed?: boolean;
}

const requestStates = new WeakMap<RequestContext, RequestLogState>();

export function readRequestState(context: RequestContext | undefined): RequestLogState | undefined {
  return context && requestStates.get(context);
}

export function openHttpContext(context: RequestContext, metadata: Record<string, unknown> | undefined): void {
  if (metadata) requestStates.set(context, {
    ownsMetadata: true,
    metadata: Object.keys(metadata).length ? metadata : undefined,
  });
}

/** Replace metadata read before the adapter request was available, keeping custom bindings. */
export function refreshHttpMetadata(context: RequestContext, metadata: Record<string, unknown> | undefined): void {
  const state = requestStates.get(context);
  if (!metadata || !state?.ownsMetadata || state.closed) return;
  state.metadata = Object.keys(metadata).length ? metadata : undefined;
}

export function closeHttpContext(context: RequestContext): RequestLogState | undefined {
  const state = requestStates.get(context);
  requestStates.set(context, { closed: true, ownsMetadata: state?.ownsMetadata });
  return state;
}

export function captureRequestException(context: RequestContext, capture: () => CapturedException): void {
  const state = requestStates.get(context) ?? {};
  if (state.closed || state.exception) return;
  state.exception = { type: 'UnknownError' };
  requestStates.set(context, state);
  state.exception = capture();
}

@Injectable()
export class TraceContextService {
  private readonly storage = new AsyncLocalStorage<RequestContext>();
  run<T>(context: RequestContext, callback: () => T): T { return this.storage.run(context, callback); }
  get(): RequestContext | undefined { return this.storage.getStore(); }
  getRequestId(): string | undefined { return this.get()?.requestId; }

  /** Shallowly merge custom log fields into the active request. */
  assign(fields: Readonly<Record<string, unknown>>): void {
    const context = this.get();
    if (!context) return;
    const state = requestStates.get(context) ?? {};
    if (state.closed) return;
    state.bindings = { ...state.bindings, ...copyLogFields(fields) };
    requestStates.set(context, state);
  }

  /** Return a shallow snapshot of the active request's custom fields. */
  getBindings(): Readonly<Record<string, unknown>> {
    return { ...readRequestState(this.get())?.bindings };
  }
}
