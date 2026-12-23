import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Attributes } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import { AppLogger, HttpLogLifecycle, type HttpRequestCompleted } from '../logging';
import { ACCESS_STATS_OPTIONS, type NormalizedOptions } from './options';
import { AccessEventSender, type LostEvents } from './sender';

const WARNING_INTERVAL_MS = 60_000;

/** Undefined attributes are omitted by the SDK. Raw paths, queries, IP addresses and user names are never sent. */
export function accessAttributes(event: HttpRequestCompleted): Attributes {
  return {
    'http.request.method': event.method,
    'http.route': event.route,
    'http.response.status_code': event.statusCode,
    'duration_ms': event.durationMs,
    'outcome': event.outcome,
    'user.type': event.principal ? 'user' : 'anonymous',
    'user.id': event.principal && String(event.principal.id),
    'request.id': event.requestId,
    // Identifies the event when a batch is delivered more than once.
    'log.record.uid': randomUUID(),
  };
}

@Injectable()
export class AccessStatsRecorder implements OnModuleInit, OnApplicationShutdown {
  private sender?: AccessEventSender;
  private unsubscribe?: () => void;
  private lost = { dropped: 0, failed: 0 };
  private lastWarning = -Infinity;

  constructor(
    @Inject(ACCESS_STATS_OPTIONS) private readonly options: NormalizedOptions,
    private readonly lifecycle: HttpLogLifecycle,
    private readonly logger: AppLogger,
  ) {}

  onModuleInit(): void {
    const { endpoint } = this.options;
    if (!endpoint) return;
    const sender = new AccessEventSender({ ...this.options, endpoint }, lost => this.reportLost(lost));
    this.sender = sender;
    this.unsubscribe = this.lifecycle.onRequestCompleted(event => {
      // Browsers send CORS preflights on their own; counting them would inflate the numbers.
      if (event.method !== 'OPTIONS') sender.send(accessAttributes(event));
    });
  }

  /** Runs after the HTTP server has closed, so requests finishing during the shutdown are included. */
  async onApplicationShutdown(): Promise<void> {
    this.unsubscribe?.();
    await this.sender?.shutdown();
    if (this.lost.dropped || this.lost.failed) this.warn();
  }

  private reportLost({ dropped, failed, reason }: LostEvents): void {
    this.lost.dropped += dropped;
    this.lost.failed += failed;
    if (performance.now() - this.lastWarning >= WARNING_INTERVAL_MS) this.warn(reason);
  }

  private warn(reason?: string): void {
    this.lastWarning = performance.now();
    this.logger.warn('Access statistics were lost', { context: 'AccessStats', ...this.lost, ...(reason && { reason: reason.slice(0, 200) }) });
    this.lost = { dropped: 0, failed: 0 };
  }
}
