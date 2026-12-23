import { SeverityNumber, type Attributes, type Logger } from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider, type LogRecordExporter } from '@opentelemetry/sdk-logs';
import { BATCH_SIZE, type NormalizedOptions } from './options';

const SHUTDOWN_TIMEOUT_MS = 5000;

/** Counts of events that never reached the Collector. */
export interface LostEvents {
  /** Dropped because maxQueueSize events were already waiting. */
  dropped: number;
  /** Rejected, or not delivered after the exporter's retries. */
  failed: number;
  reason?: string;
}

/** Owns a private LoggerProvider, so access events never mix with an application's own OpenTelemetry setup. */
export class AccessEventSender {
  private readonly provider: LoggerProvider;
  private readonly logger: Logger;
  private readonly maxPending: number;
  private pending = 0;

  constructor(options: NormalizedOptions & { endpoint: string }, private readonly onLost: (lost: LostEvents) => void) {
    this.maxPending = options.maxQueueSize;
    this.provider = new LoggerProvider({
      resource: resourceFromAttributes({ 'service.name': options.serviceName }),
      processors: [new BatchLogRecordProcessor({
        exporter: this.track(new OTLPLogExporter({ url: options.endpoint, headers: options.headers })),
        maxQueueSize: options.maxQueueSize,
        maxExportBatchSize: BATCH_SIZE,
      })],
    });
    this.logger = this.provider.getLogger('access-stats');
  }

  send(attributes: Attributes): void {
    // The SDK drops events above its queue size silently. Counting here makes the loss visible.
    if (this.pending >= this.maxPending) {
      this.onLost({ dropped: 1, failed: 0 });
      return;
    }
    this.pending++;
    this.logger.emit({ eventName: 'http.access', severityNumber: SeverityNumber.INFO, severityText: 'INFO', attributes });
  }

  /** Sends the queue, giving up after a limit so that an unreachable Collector cannot block a shutdown. */
  async shutdown(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS); });
    try { await Promise.race([this.provider.shutdown().catch(() => undefined), timeout]); }
    finally { clearTimeout(timer); }
    if (this.pending) this.onLost({ dropped: 0, failed: this.pending, reason: 'Shut down before the Collector accepted the events' });
  }

  private track(exporter: OTLPLogExporter): LogRecordExporter {
    return {
      export: (records, done) => exporter.export(records, result => {
        this.pending -= records.length;
        if (result.code !== 0) this.onLost({ dropped: 0, failed: records.length, reason: result.error?.message });
        done(result);
      }),
      forceFlush: () => exporter.forceFlush(),
      shutdown: () => exporter.shutdown(),
    };
  }
}
