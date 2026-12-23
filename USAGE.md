# Hướng dẫn sử dụng NestJS Common Lib

`@internal/nestjs-common-lib` dành cho NestJS 11 trên Node.js 22.15 trở lên. Ví dụ dùng Fastify, logging cũng chạy trên Express.

| Cần làm | Mục |
| --- | --- |
| Access log HTTP có request ID | [2.1](#21-access-log-http) |
| Ghi log nghiệp vụ, lỗi kèm stack trace | [2.2](#22-ghi-log-trong-service) |
| Giữ `Logger` của NestJS, thay nestjs-pino | [2.3](#23-dùng-logger-của-nestjs) |
| Ghi cả lỗi từ guard vào access log | [2.4](#24-ghi-lỗi-từ-exception-filter) |
| Tự định dạng hoặc gửi log tới đích khác | [2.5](#25-gửi-log-tới-đích-khác) |
| Nhận sự kiện khi request kết thúc | [2.6](#26-nhận-sự-kiện-khi-request-kết-thúc) |
| Đọc cấu hình từ Spring Cloud Config Server | [3](#3-spring-cloud-config) |
| Kiểm tra địa chỉ ví blockchain | [4](#4-địa-chỉ-blockchain) |
| Thống kê lượt gọi theo API, user và anonymous | [5](#5-thống-kê-lượt-truy-cập) |

## 1. Cài đặt

Trong repo thư viện:

```sh
npm ci && npm run build && npm pack --pack-destination /tmp
```

Trong repo ứng dụng (dùng đúng tên file `npm pack` in ra):

```sh
npm install /tmp/internal-nestjs-common-lib-0.6.0.tgz '@nestjs/platform-fastify@^11'
```

Nếu package đã có trên npm registry của tổ chức: `npm install @internal/nestjs-common-lib`.

Import từng tính năng qua đường dẫn riêng để ứng dụng chỉ nạp thư viện mà tính năng đó cần:

| Tính năng | Import từ |
| --- | --- |
| Logging | `@internal/nestjs-common-lib/logging` |
| Spring Cloud Config | `@internal/nestjs-common-lib/config-client` |
| Địa chỉ blockchain | `@internal/nestjs-common-lib/blockchain-address` |
| Thống kê lượt truy cập | `@internal/nestjs-common-lib/access-stats` |

Kiểm tra ứng dụng chỉ dùng `config-client` không nạp Pino:

```sh
node -e "require('@internal/nestjs-common-lib/config-client'); console.log(Object.keys(require.cache).some(file => file.includes('/node_modules/pino/')))"
# false
```

Nâng cấp từ 0.4.0: `import { ... } from '@internal/nestjs-common-lib'` vẫn chạy cho logging, Spring Cloud Config và địa chỉ blockchain, nhưng nạp cả ba. Import thẳng file trong `@internal/nestjs-common-lib/dist/` báo lỗi `ERR_PACKAGE_PATH_NOT_EXPORTED`, đổi sang đường dẫn trong bảng.

Nâng cấp từ 0.5.0: cần Node.js 22.15 trở lên. API và output log không đổi.

## 2. Logging

### 2.1 Access log HTTP

```ts
// app.module.ts
import { Controller, Get, Module } from '@nestjs/common';
import { LoggingModule } from '@internal/nestjs-common-lib/logging';

@Controller('finance')
class FinanceController {
  @Get('trend')
  trend() {
    return { industry: 'banking' };
  }
}

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      excludePaths: ['/health', /^\/metrics/],
    }),
  ],
  controllers: [FinanceController],
})
export class AppModule {}
```

```ts
// main.ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib/logging';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  installHttpLogging(app); // bắt buộc, gọi trước app.init()/app.listen()
  await app.listen(3000, '127.0.0.1');
}
void bootstrap();
```

```sh
curl -i http://127.0.0.1:3000/finance/trend
```

Response có header `x-request-id`. Stdout ghi một dòng khi request kết thúc:

```text
2026-12-04T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][anonymous(-1)][GET /finance/trend][2ms]
```

Với `format: 'json'`, mỗi request ghi hai dòng `http.request.started` và `http.request.completed`:

```jsonl
{"level":30,"method":"GET","path":"/finance/trend","statusCode":200,"durationMs":2.4,"slow":false,"outcome":"success","controller":"FinanceController","handler":"trend","event":"http.request.completed","timestamp":"2026-12-04T09:01:24.082Z","service":"fin-knowledge","requestId":"05221353-9fd2-4949-9a24-29e6b8055999"}
```

- Mức log: 2xx/3xx là `info`; 4xx, request chậm hơn `slowThresholdMs` và client ngắt kết nối là `warn`; 5xx là `error`.
- 404 và response trả sớm từ middleware hoặc plugin (401, 429) vẫn có log và `x-request-id`.
- Chỉ ghi path. Query, body, header không được ghi trừ khi bật `requestMetadata`.
- Quên gọi `installHttpLogging(app)` thì không có access log và request đầu tiên ghi một cảnh báo. Gọi sau `app.init()` thì báo lỗi.
- Express: dùng `NestFactory.create(AppModule)` với `@nestjs/platform-express`, phần còn lại giữ nguyên.

**Tùy chọn của `LoggingModule.forRoot()`**

| Tùy chọn | Mặc định | Tác dụng |
| --- | --- | --- |
| `serviceName` | bắt buộc | Tên service trong mọi dòng log |
| `format` | `'text'` | `'json'` để ghi JSON từng dòng |
| `level` | `'debug'` | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent` |
| `excludePaths` | `[]` | Không ghi access log cho path khớp. Chuỗi so khớp chính xác, RegExp test trên path |
| `logRequestStart` / `logRequestEnd` | JSON: `true`/`true`. Text: `false`/`true` | Ghi dòng lúc bắt đầu / kết thúc request |
| `slowThresholdMs` | `1000` | Request thành công chậm hơn ngưỡng ghi `warn` |
| `loggerName` | `'HttpLogLifecycle'` | Nhãn nguồn của access log dạng text |
| `resolvePrincipal` | không | `(request) => ({ name, id })` để ghi danh tính, ví dụ từ `request.user` |
| `trustIncomingRequestId` | `false` | Giữ `x-request-id` do gateway tin cậy gửi (1–128 ký tự `A-Za-z0-9_.:-`) |
| `redact` | không | [Redaction của Pino](https://github.com/pinojs/pino/blob/main/docs/redaction.md), áp dụng cho cả JSON và text. Ví dụ `['customer.token']`, `{ paths: ['err.stack'], remove: true }` |
| `requestMetadata` | tắt | `{ method, path, remoteAddress, clientIp }` thêm trường vào `req` của mọi log. `queryString: true` cùng `queryAllowlist: ['page']` ghi query đã lọc |
| `exceptionLogging` | tắt | `{ enabled: true, minStatusCode: 500, includeStack: false }` thêm `err` vào access log của request lỗi |
| `includeRequestBindingsInAccessLog` | `false` | Đưa field gắn bằng `TraceContextService.assign()` vào access log |
| `bindings` | `{}` | Field tĩnh cho mọi log ứng dụng, ví dụ `{ environment: 'prod' }` |
| `colorize` | `false` | Tô màu level trong text |
| `splitErrorStream` | `false` | ERROR/FATAL ra stderr, còn lại ra stdout. Không dùng cùng `destination` |
| `destination` | stdout | Xem [2.5](#25-gửi-log-tới-đích-khác) |
| `legacyObjectFirst` | `false` | Xem [2.3](#23-dùng-logger-của-nestjs) |

Cần tính tùy chọn lúc chạy, ví dụ lấy từ Config Server: dùng `LoggingModule.forRootAsync({ imports, inject, useFactory })`, xem [3.6](#36-cấu-hình-logging-từ-config-server).

### 2.2 Ghi log trong service

`LoggingModule` là global, inject `AppLogger` và `TraceContextService` ở bất kỳ provider nào.

```ts
// finance.service.ts
import { Injectable } from '@nestjs/common';
import { AppLogger, TraceContextService } from '@internal/nestjs-common-lib/logging';

@Injectable()
export class FinanceService {
  private readonly log: ReturnType<AppLogger['withContext']>;

  constructor(logger: AppLogger, private readonly trace: TraceContextService) {
    this.log = logger.withContext(FinanceService.name);
  }

  async loadTrend(caller: string) {
    this.trace.assign({ caller }); // gắn vào mọi log sau đó của request này
    this.log.info('Loading industry trend', { industry: 'banking' });
    try {
      return await this.query();
    } catch (err) {
      this.log.error('Failed to load industry trend', { err });
      throw err;
    }
  }

  private async query(): Promise<{ industry: string; requestId?: string }> {
    return { industry: 'banking', requestId: this.trace.getRequestId() };
  }
}
```

```text
2026-12-04T09:01:24.080Z  INFO 1 --- [fin-knowledge] [req:req-42] FinanceService                           : [application.log] Loading industry trend {"caller":"portfolio-api","industry":"banking"}
2026-12-04T09:01:24.081Z ERROR 1 --- [fin-knowledge] [req:req-42] FinanceService                           : [application.log] Failed to load industry trend {"err":{"type":"Error","message":"Database timeout"},"caller":"portfolio-api"}
    Error: Database timeout
        at FinanceService.query (finance.service.ts:27:11)
```

- Log trong request mang cùng `requestId` với access log. Ngoài request (job, worker) thì không có `requestId`.
- Đặt `Error` vào khóa `err`: log giữ loại lỗi, message, stack và các cấp `cause`.
- Phương thức: `info`, `warn`, `error`, `debug`, `verbose` (cần `level: 'trace'`), `fatal` (không dừng process).
- Tên sự kiện riêng thay cho `application.log`: `logger.emit('warn', 'finance.trend.slow', { message: 'Slow query', ms: 1200 })`.
- `getRequestId()` trả `undefined` ngoài request. Dùng để chuyển ID sang HTTP call khác.

### 2.3 Dùng Logger của NestJS

Giữ `new Logger(...)` của `@nestjs/common` trong code hiện có. Bỏ `LoggerModule` của nestjs-pino, đăng ký `LoggingModule` như [2.1](#21-access-log-http) và đổi `main.ts`:

```ts
// main.ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NestLoggerAdapter, installHttpLogging } from '@internal/nestjs-common-lib/logging';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule, new FastifyAdapter(), { bufferLogs: true },
  );
  app.useLogger(app.get(NestLoggerAdapter));
  installHttpLogging(app);
  await app.listen(3000, '0.0.0.0');
}
void bootstrap();
```

```ts
// finance.service.ts
import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  run() {
    this.logger.log('Loading industry trends');
    this.logger.error(new Error('Database timeout')); // Error vào trường err, có stack
  }
}
```

- Log của Nest (khởi động, route) và của `Logger` đều đi qua Pino, có `requestId` khi nằm trong request.
- Test bằng `app.init()` + `inject()` thay vì `app.listen()`: gọi `app.flushLogs()` sau `init()`, trước request đầu tiên.

**Tham số của `Logger` được ghi vào đâu.** Kết quả JSON với `logger = new Logger('Ctx')`. Với `format: 'text'`, các trường ngoài `msg` hiện dạng JSON ở cuối dòng.

| Lời gọi | Bản ghi |
| --- | --- |
| `logger.log('Loaded')` | `msg: "Loaded"`, `context: "Ctx"` |
| `logger.log('Loaded', { a: 1 })` | `msg: "Loaded"`, `params: [{ a: 1 }]` |
| `logger.log({ a: 1 })` | `data: { a: 1 }`, không có `msg` |
| `logger.error(err)` | `msg` là `err.message`, `err` có type, message, stack và cause |
| `logger.error('Load failed', err)` | `msg: "Load failed"`, `err` lấy từ `err` |
| `logger.error('Load failed', err.stack)` | `msg: "Load failed"`, `err.stack` là chuỗi đã truyền |
| `logger.log({ kafka }, 'Heartbeat')` | `data: { kafka }`, `params: ["Heartbeat"]` |
| Như trên, bật `legacyObjectFirst: true` | `kafka` ở cấp gốc, `msg: "Heartbeat"` |
| `Logger.log({ kafka }, 'Heartbeat', 'KafkaConsumer')` (static), bật `legacyObjectFirst` | `kafka` ở cấp gốc, `msg: "Heartbeat"`, `context: "KafkaConsumer"` |

Quy tắc:

- Chuỗi cuối cùng là `context`. `new Logger('Ctx')` tự thêm chuỗi này. Với `Logger.log(...)` static, chuỗi cuối do bạn truyền thành context: `Logger.log({ kafka }, 'KafkaConsumer')` ghi `data: { kafka }`, `context: "KafkaConsumer"`.
- Với `error` và `fatal`, chuỗi đứng trước context, hoặc chuỗi có dạng stack trace, là stack.
- Đối tượng `Error` ở bất kỳ vị trí nào được ghi vào `err`.
- Message là object thì vào `data`. Các tham số còn lại vào `params`.
- `legacyObjectFirst` chỉ áp dụng cho đúng bộ ba object thường, message, context. Lời gọi static cần truyền đủ cả ba.

Cấu hình tương đương nestjs-pino thường dùng:

```ts
const production = process.env.NODE_ENV === 'production';

LoggingModule.forRoot({
  serviceName: process.env.APP_NAME || 'nestjs-service',
  format: production ? 'json' : 'text',
  level: production ? 'info' : 'debug',
  colorize: !production,
  splitErrorStream: true,
  logRequestStart: false,
  excludePaths: ['/health', /^\/fw(?:\/|$)/],
  bindings: { environment: process.env.NODE_ENV || 'development' },
});
```

### 2.4 Ghi lỗi từ exception filter

Với `exceptionLogging.enabled`, lỗi ném từ handler hoặc pipe tự có trong access log. Lỗi từ guard đi thẳng tới exception filter, nên filter cần gọi `recordException` trước khi trả response.

```ts
// all-exceptions.filter.ts
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { HttpLogLifecycle } from '@internal/nestjs-common-lib/logging';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly httpLog: HttpLogLifecycle,
    private readonly adapterHost: HttpAdapterHost,
  ) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    this.httpLog.recordException(http.getRequest(), exception);
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    this.adapterHost.httpAdapter.reply(http.getResponse(), { statusCode: status }, status);
  }
}
```

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { LoggingModule } from '@internal/nestjs-common-lib/logging';
import { AllExceptionsFilter } from './all-exceptions.filter';

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      exceptionLogging: { enabled: true, minStatusCode: 400 },
    }),
  ],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule {}
```

Request bị guard chặn ghi access log `[403]` kèm `{"err":{"type":"ForbiddenException","message":"Forbidden"}}`. `message` là mô tả chung theo status, không chứa chi tiết lỗi. Chỉ exception đầu tiên của request được ghi.

### 2.5 Gửi log tới đích khác

`destination.write(line)` nhận từng dòng đã định dạng và đã redact. Ví dụ dựng access log riêng từ JSON, giữ nguyên log ứng dụng:

```ts
import { LoggingModule } from '@internal/nestjs-common-lib/logging';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'json',
  logRequestStart: false,
  destination: {
    write(line: string) {
      const log = JSON.parse(line);
      if (log.event !== 'http.request.completed') {
        process.stdout.write(line);
        return;
      }
      const duration = log.durationMs === undefined ? '-' : `${Math.round(log.durationMs)}ms`;
      process.stdout.write(
        `${log.timestamp} | ${log.method} ${log.path} | ${log.statusCode ?? 'ABORTED'} | ${duration} | ${log.requestId}\n`,
      );
    },
  },
});
```

```text
2026-12-04T09:01:24.082Z | GET /finance/trend | 200 | 2ms | 05221353-9fd2-4949-9a24-29e6b8055999
```

Chỉ cần đổi luồng ra thì truyền stream có sẵn, ví dụ `destination: process.stderr`. Lỗi ném từ `write` không làm hỏng request. Ứng dụng tự đóng hoặc flush đích của mình.

### 2.6 Nhận sự kiện khi request kết thúc

`HttpLogLifecycle.onRequestCompleted()` gọi hàm của bạn sau mỗi request, kèm route mẫu thay vì path thật:

```ts
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { HttpLogLifecycle } from '@internal/nestjs-common-lib/logging';

@Injectable()
export class SlowRouteCounter implements OnModuleInit {
  readonly slow = new Map<string, number>();

  constructor(private readonly http: HttpLogLifecycle) {}

  onModuleInit() {
    this.http.onRequestCompleted(({ method, route, durationMs }) => {
      if (!route || durationMs < 1000) return;
      const api = `${method} ${route}`; // ví dụ GET /users/:id
      this.slow.set(api, (this.slow.get(api) ?? 0) + 1);
    });
  }
}
```

- Sự kiện gồm `requestId`, `method`, `route`, `statusCode`, `durationMs`, `outcome` và `principal`. `outcome` là `success`, `client_error`, `server_error`, `aborted` hoặc `unknown`.
- `route` không có khi 404 hoặc middleware trả response trước. `principal` không có khi request là anonymous.
- Path thuộc `excludePaths` không phát sự kiện. `level` và `logRequestEnd` không ảnh hưởng.
- Hàm chạy đồng bộ, nên cần xử lý nhanh. Lỗi ném ra bị bỏ qua. `onRequestCompleted` trả về hàm để huỷ đăng ký.

## 3. Spring Cloud Config

Đọc cùng bộ cấu hình với service Java từ Config Server. Các ví dụ dùng file `fin-knowledge-prod.yml` trên Config Server:

```yaml
database:
  host: db.prod.example.test
  port: 5432
  max-size: 20
  ssl: true
observability:
  service-name: fin-knowledge
```

Bật tải bằng biến môi trường, đặt trong môi trường triển khai hoặc `.env`:

```dotenv
SPRING_CONFIG_IMPORT=configserver:https://config.example.test/config
SPRING_CLOUD_CONFIG_NAME=fin-knowledge
SPRING_CLOUD_CONFIG_PROFILE=prod,postgres
SPRING_CLOUD_CONFIG_LABEL=main
```

Client gọi `/config/fin-knowledge/default/main` rồi `/config/fin-knowledge/prod,postgres/main` khi khởi động.

| `SPRING_CONFIG_IMPORT` | Hành vi |
| --- | --- |
| `configserver:<url>` | Tải lúc khởi động. Server lỗi hoặc thiếu key bắt buộc thì app dừng |
| `optional:configserver:<url>` | Server không truy cập được thì dùng env và `defaults` (`status: 'local-only'`). Lỗi xác thực, TLS, response sai vẫn dừng app |
| `configserver:` | Lấy URL từ `SPRING_CLOUD_CONFIG_URI` hoặc option `uris`, mặc định `http://localhost:8888` |
| không đặt | Không gọi HTTP, chỉ đọc biến môi trường (`status: 'disabled'`). Dùng khi chạy local, xem [3.8](#38-chạy-local) |

Có 4 cách dùng. Chọn một cách cho ứng dụng.

| Cách | Khi nào |
| --- | --- |
| [3.2 Cùng `@nestjs/config`](#32-dùng-cùng-nestjsconfig) | Ứng dụng đọc cấu hình qua `ConfigService` hoặc `registerAs`. Khuyến nghị |
| [3.3 `SpringCloudConfigService`](#33-inject-springcloudconfigservice) | Không dùng `@nestjs/config` |
| [3.4 `forRootAsync`](#34-tùy-chọn-kết-nối-từ-di) | Tùy chọn kết nối (token, URI) lấy từ provider khác |
| [3.5 Trước khi tạo app](#35-đọc-trước-khi-tạo-ứng-dụng) | CLI, script, hoặc cần cấu hình trước `NestFactory.create()` |

### 3.1 Khai báo kiểu cấu hình

Schema `cfg` cho thư viện biết kiểu đích để chuyển `"5432"` thành số và ghép `maxSize` với `max-size` như `@ConfigurationProperties` của Spring Boot. Các cách 3.2–3.5 dùng chung schema này.

```ts
// config/database.schema.ts
import { cfg, type ConfigSchema } from '@internal/nestjs-common-lib/config-client';

export interface DatabaseConfig {
  host: string;
  port: number;
  maxSize: number;
  ssl: boolean;
  mode: 'primary' | 'replica';
  replicas: string[];
  labels: Record<string, string>;
  timeoutMs?: number;
}

export const databaseSchema: ConfigSchema<DatabaseConfig> = cfg.object({
  host: cfg.string({ nonEmpty: true }),
  port: cfg.integer({ default: 5432, min: 1, max: 65535 }),
  maxSize: cfg.integer({ default: 10 }),
  ssl: cfg.boolean({ default: false }),
  mode: cfg.enumOf(['primary', 'replica'], { default: 'primary' }),
  replicas: cfg.list(cfg.string(), { default: [] }),
  labels: cfg.record(cfg.string(), { default: {} }),
  timeoutMs: cfg.integer({ optional: true }),
});
```

`ConfigSchema<DatabaseConfig>` báo lỗi biên dịch khi schema lệch interface. Không muốn viết interface thì bỏ chú thích kiểu và suy ra: `type DatabaseConfig = InferConfig<typeof databaseSchema>`.

| Builder | Kiểu | Tùy chọn | Nhận giá trị |
| --- | --- | --- | --- |
| `cfg.string()` | `string` | `default`, `optional`, `nonEmpty` | Chuỗi, số, boolean |
| `cfg.integer()` | `number` | `default`, `optional`, `min`, `max` | Số nguyên hoặc chuỗi số nguyên. `"12.5"`, `"0x10"` lỗi |
| `cfg.number()` | `number` | `default`, `optional`, `min`, `max` | Số hữu hạn hoặc chuỗi số thập phân |
| `cfg.boolean()` | `boolean` | `default`, `optional` | `true`/`false`, chuỗi `true`/`on`/`yes`/`1`, `false`/`off`/`no`/`0` |
| `cfg.enumOf(values)` | union của `values` | `default`, `optional` | Không phân biệt hoa thường, `-`, `_`. `REPLICA` → `'replica'` |
| `cfg.list(item)` | `T[]` | `default`, `optional` | `replicas[0]`, mảng JSON hoặc CSV `"a,b"`. Lấy nguyên từ một nguồn |
| `cfg.record(item)` | `Record<string, T>` | `default`, `optional` | Key con như `labels.team`, gộp từ mọi nguồn |
| `cfg.object(shape)` | object | `optional` | Field con theo schema |

- Field thiếu giá trị nhận `default`, bị bỏ nếu `optional`, còn lại làm khởi động lỗi `bind-missing`. Sai kiểu hoặc ngoài `min`/`max` lỗi `bind-type`.
- Field `maxSize` khớp `max-size`, `maxSize`, `max_size` trên Config Server và `DATABASE_MAX_SIZE` trong env.
- Chuỗi rỗng ở field không phải `string`/`list` nghĩa là chưa đặt, field nhận `default`. CSV giữ phần tử rỗng (`"a,,b"` → `['a', '', 'b']`), giống Spring.
- Kết quả là object đóng băng, chỉ có field trong schema.

### 3.2 Dùng cùng @nestjs/config

```sh
npm install @nestjs/config
```

```ts
// config/spring.ts
import { registerAs } from '@nestjs/config';
import { createSpringCloudConfigSource } from '@internal/nestjs-common-lib/config-client';
import { databaseSchema } from './database.schema';

export const spring = createSpringCloudConfigSource({ requiredKeys: ['database.host'] });

export const databaseConfig = registerAs('database', spring.bind('database', databaseSchema));
export const observabilityConfig = registerAs('observability', spring.namespace('observability'));
export const loggingConfig = registerAs('logging', spring.map(config => ({
  serviceName: String(config.get('observability.service-name') ?? 'fin-knowledge'),
  format: 'json' as const,
})));
```

```ts
// app.module.ts
import { Inject, Injectable, Module } from '@nestjs/common';
import { ConfigModule, ConfigService, type ConfigType } from '@nestjs/config';
import { LoggingModule } from '@internal/nestjs-common-lib/logging';
import { SpringCloudConfigModule } from '@internal/nestjs-common-lib/config-client';
import { databaseConfig, loggingConfig, observabilityConfig, spring } from './config/spring';

@Injectable()
export class DatabaseSettings {
  constructor(
    @Inject(databaseConfig.KEY) readonly database: ConfigType<typeof databaseConfig>,
    private readonly config: ConfigService,
  ) {}

  get maxSize(): number {
    return this.config.getOrThrow<number>('database.maxSize');
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig, observabilityConfig] }),
    SpringCloudConfigModule.forSource(spring), // tùy chọn: thêm SpringCloudConfigService dùng chung lần tải
    LoggingModule.forRootAsync(loggingConfig.asProvider()),
  ],
  providers: [DatabaseSettings],
})
export class AppModule {}
```

`main.ts` giữ như [2.1](#21-access-log-http). Kết quả với file YAML mẫu:

- `DatabaseSettings.database` là `{ host: 'db.prod.example.test', port: 5432, maxSize: 20, ssl: true, mode: 'primary', replicas: [], labels: {} }`.
- `ConfigService.get('database.maxSize')` trả `20`, `ConfigService.get('observability.service-name')` trả `'fin-knowledge'`.
- Log có `service` là `fin-knowledge`.

| Factory | Trả về |
| --- | --- |
| `spring.bind(prefix, schema)` | Object có kiểu theo schema. Nên dùng |
| `spring.namespace(prefix)` | Mọi key dưới prefix, không chuyển kiểu, giữ tên gốc (`service-name`). `{ keys: 'camelCase' }` đổi thành `serviceName` |
| `spring.map(fn)` | Kết quả của `fn(config)`, tự dựng object từ `config.get()` |

- Mọi namespace dùng chung một source nên Config Server chỉ nhận một lần tải. Source khai báo ở module scope được dùng chung trong cả process, kể cả giữa các test e2e. Tạo source trong hàm nếu mỗi test cần options khác nhau.
- Options cần tính lúc chạy: truyền hàm, `createSpringCloudConfigSource(() => ({ headers: { Authorization: 'Bearer ' + readToken() } }))`. Hàm chỉ chạy khi có `SPRING_CONFIG_IMPORT`.
- `ConfigService.set()` không đổi được giá trị trong namespace.
- `SPRING_CONFIG_IMPORT` nạp từ `.env` qua `ConfigModule.forRoot()` vẫn có hiệu lực, không phụ thuộc thứ tự `imports`.

### 3.3 Inject SpringCloudConfigService

```ts
// app.module.ts
import { Injectable, Module } from '@nestjs/common';
import {
  bindConfig, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib/config-client';
import { databaseSchema, type DatabaseConfig } from './config/database.schema';

@Injectable()
export class DatabaseSettings {
  readonly database: DatabaseConfig;

  constructor(private readonly config: SpringCloudConfigService) {
    this.database = bindConfig(config, 'database', databaseSchema);
  }

  get serviceName() {
    return this.config.get('observability.service-name'); // 'fin-knowledge'
  }
}

export const remote = SpringCloudConfigModule.forRoot({ requiredKeys: ['database.host'] });

@Module({ imports: [remote], providers: [DatabaseSettings] })
export class AppModule {}
```

- `bindConfig(config, prefix, schema)`: object có kiểu như [3.1](#31-khai-báo-kiểu-cấu-hình).
- `get(key)` trả giá trị hoặc `undefined`, `require(key)` báo lỗi `missing-key` nếu thiếu. Key phải đúng tên (`database.max-size`). Giá trị remote giữ kiểu JSON, giá trị từ env luôn là chuỗi.
- `metadata()` trả `{ status, name, profiles, label, version }`. `status` là `remote`, `local-only` hoặc `disabled`.
- Module không global. Feature module khác cần service thì import cùng hằng `remote`, không gọi `forRoot()` lần nữa.

### 3.4 Tùy chọn kết nối từ DI

Dùng khi token hoặc URI đến từ một provider khác.

```ts
// app.module.ts
import { Injectable, Module } from '@nestjs/common';
import { SpringCloudConfigModule } from '@internal/nestjs-common-lib/config-client';

@Injectable()
export class ConfigServerToken {
  read() {
    return process.env.CONFIG_SERVER_TOKEN ?? '';
  }
}

@Module({ providers: [ConfigServerToken], exports: [ConfigServerToken] })
export class SecretsModule {}

export const remote = SpringCloudConfigModule.forRootAsync({
  imports: [SecretsModule],
  inject: [ConfigServerToken],
  useFactory: (token: ConfigServerToken) => ({
    headers: { Authorization: `Bearer ${token.read()}` },
    requiredKeys: ['database.host'],
  }),
});

@Module({ imports: [remote] })
export class AppModule {}
```

Đọc cấu hình bằng `SpringCloudConfigService` như [3.3](#33-inject-springcloudconfigservice).

**Khi không có Config Server** (thiếu `SPRING_CONFIG_IMPORT`, ví dụ chạy local):

- `useFactory` không được gọi. Service đọc biến môi trường như [3.8](#38-chạy-local), nên `token.read()` không chạy và không cần `CONFIG_SERVER_TOKEN`.
- Module trong `imports` và provider trong `inject` (`SecretsModule`, `ConfigServerToken`) vẫn được Nest khởi tạo như mọi provider khác, gồm cả constructor và `onModuleInit`. Chỉ có kết nối tới Config Server là bị bỏ qua.
- Nếu provider đó kết nối hệ thống ngoài lúc khởi tạo, ví dụ client Vault mở kết nối trong `onModuleInit`, thì local vẫn cần cấu hình cho hệ thống đó. Để local không cần, chuyển việc kết nối vào phương thức được `useFactory` gọi, như `read()` ở ví dụ.

### 3.5 Đọc trước khi tạo ứng dụng

```ts
// worker.ts
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { bindConfig, loadSpringCloudConfig, SpringCloudConfigModule } from '@internal/nestjs-common-lib/config-client';
import { databaseSchema } from './config/database.schema';

async function main() {
  const snapshot = await loadSpringCloudConfig({ requiredKeys: ['database.host'] });
  const database = bindConfig(snapshot, 'database', databaseSchema);
  console.log(snapshot.metadata().status, database.host);

  @Module({ imports: [SpringCloudConfigModule.forSnapshot(snapshot)] })
  class WorkerModule {}

  const app = await NestFactory.createApplicationContext(WorkerModule);
  try {
    // chạy job bằng provider của WorkerModule
  } finally {
    await app.close();
  }
}
void main();
```

CLI chỉ cần đọc cấu hình thì dừng sau `bindConfig` hoặc `snapshot.get(key)`, không cần tạo app.

### 3.6 Cấu hình logging từ Config Server

Với `@nestjs/config`, dùng `LoggingModule.forRootAsync(loggingConfig.asProvider())` như [3.2](#32-dùng-cùng-nestjsconfig). Không dùng `@nestjs/config`:

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import {
  bindConfig, cfg, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib/config-client';
import { LoggingModule } from '@internal/nestjs-common-lib/logging';

const observabilitySchema = cfg.object({
  serviceName: cfg.string({ default: 'fin-knowledge' }),
  logFormat: cfg.enumOf(['text', 'json'], { default: 'text' }),
});

const remote = SpringCloudConfigModule.forRoot();

const logging = LoggingModule.forRootAsync({
  imports: [remote],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService) => {
    const { serviceName, logFormat } = bindConfig(config, 'observability', observabilitySchema);
    return { serviceName, format: logFormat };
  },
});

@Module({ imports: [remote, logging] })
export class AppModule {}
```

Với YAML mẫu, log có `service` là `fin-knowledge` và định dạng text. Thêm `observability.log-format: json` trên Config Server để chuyển sang JSON. Cấu hình được đọc một lần lúc khởi động. Đổi trên server thì khởi động lại service.

### 3.7 Thứ tự ưu tiên

Giống Spring Boot, nên service Nest và Java đọc cùng giá trị khi dùng chung Config Server và env.

| Ưu tiên | Nguồn |
| --- | --- |
| 1 | `overrides` trong options |
| 2 | Biến môi trường |
| 3 | Config Server, profile hoạt động (`prod`, `postgres`) |
| 4 | Config Server, profile `default` |
| 5 | `defaults` trong options |

- Tên env: `database.max-size` đọc `DATABASE_MAX_SIZE` hoặc `DATABASE_MAXSIZE`. `database.replicas[0]` đọc `DATABASE_REPLICAS_0`.
- Biến có sẵn như `PATH`, `HOME`, `PORT` ghi đè key `path`, `home`, `port`. Kubernetes tạo `DATABASE_PORT=tcp://...` cho Service tên `database`, ghi đè `database.port`. Đặt `enableServiceLinks: false` trong Pod spec.
- Placeholder `${database.port:5432}` tra theo cùng thứ tự. Giá trị sau `:` dùng khi không nguồn nào có key.
- Muốn một giá trị thắng cả env thì đặt trong `overrides`.

### 3.8 Chạy local

Bỏ `SPRING_CONFIG_IMPORT`, đặt giá trị trong `.env`. Mã ở 3.2–3.6 chạy không cần sửa và không gửi request. Với `forRootAsync`, xem thêm [3.4](#34-tùy-chọn-kết-nối-từ-di).

```dotenv
DATABASE_HOST=127.0.0.1
DATABASE_MAX_SIZE=5
```

`databaseConfig` nhận `host: '127.0.0.1'`, `maxSize: 5`, các field khác lấy `default`. Ở chế độ này `requiredKeys` không được kiểm tra, field bắt buộc của schema thì vẫn có.

Muốn thử Config Server local nhưng vẫn khởi động được khi server tắt:

```dotenv
SPRING_CONFIG_IMPORT=optional:configserver:http://127.0.0.1:8888
SPRING_CLOUD_CONFIG_NAME=fin-knowledge
```

```ts
SpringCloudConfigModule.forRoot({
  defaults: { 'database.host': '127.0.0.1' },
  retry: { maxAttempts: 2, initialDelayMs: 250 },
});
```

### 3.9 Tùy chọn kết nối

Mỗi tùy chọn đặt bằng biến môi trường hoặc truyền vào `forRoot()`, `createSpringCloudConfigSource()`, `loadSpringCloudConfig()`. Option thắng biến môi trường.

| Biến môi trường | Option | Mặc định và tác dụng |
| --- | --- | --- |
| `SPRING_CLOUD_CONFIG_NAME`, `SPRING_APPLICATION_NAME` | `name` | Phần `{application}` của URL. `fin-knowledge,shared-db` tải thêm cấu hình dùng chung, tên sau thắng |
| `SPRING_CLOUD_CONFIG_PROFILE` | `profiles` | Profile hoạt động, ví dụ `prod,postgres`. Không đặt thì đọc `SPRING_PROFILES_ACTIVE`, cuối cùng là `default` |
| `SPRING_CLOUD_CONFIG_LABEL` | `labels` | Nhánh Git. `release/2026,main` thử label sau khi label trước trả 404 |
| `SPRING_CLOUD_CONFIG_URI` | `uris` | Nhiều URL cách nhau bằng dấu phẩy, thử lần lượt. Dùng với `SPRING_CONFIG_IMPORT=configserver:` |
| `SPRING_CLOUD_CONFIG_USERNAME`, `SPRING_CLOUD_CONFIG_PASSWORD` | `username`, `password` | Basic Auth. Chỉ gửi qua HTTPS hoặc localhost |
| `SPRING_CLOUD_CONFIG_TOKEN` | | Header `X-Config-Token` |
| | `headers` | Header thêm, ví dụ `Authorization: Bearer ...` |
| `SPRING_CLOUD_CONFIG_ENABLED` | `enabled` | `false` tắt tải remote dù có `SPRING_CONFIG_IMPORT` |
| | `timeoutMs`, `deadlineMs` | 5 s mỗi request, 30 s cho cả lần tải |
| | `retry` | Tắt. `true` thử 3 lần, hoặc `{ maxAttempts, initialDelayMs, multiplier, maxDelayMs }` |
| | `requiredKeys` | Key phải có, thiếu thì dừng khởi động |
| | `validate` | `(snapshot) => void`, ném lỗi để dừng khởi động |
| | `defaults`, `overrides` | Xem [3.7](#37-thứ-tự-ưu-tiên) |
| | `onDiagnostic` | Callback nhận `{ code, reason, status, elapsedMs }` mỗi lần gọi server lỗi |
| `NODE_EXTRA_CA_CERTS` | | File PEM của CA nội bộ cho HTTPS |

### 3.10 Xử lý lỗi

Mọi lỗi là `SpringCloudConfigError` với `code`, `reason` và `key` (khi lỗi gắn với một key). Message không chứa giá trị cấu hình hay secret, ví dụ `Spring Cloud Config: validation [bind-type, key "database.port"]`.

Lỗi lúc khởi động xảy ra trong `NestFactory.create()`. Mặc định Nest in lỗi rồi dừng process. Muốn tự xử lý, ví dụ gửi cảnh báo, đặt `abortOnError: false`:

```ts
// main.ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib/logging';
import { SpringCloudConfigError } from '@internal/nestjs-common-lib/config-client';
import { AppModule } from './app.module';

async function bootstrap() {
  try {
    const app = await NestFactory.create<NestFastifyApplication>(
      AppModule, new FastifyAdapter(), { abortOnError: false },
    );
    installHttpLogging(app);
    await app.listen(3000, '127.0.0.1');
  } catch (error) {
    if (error instanceof SpringCloudConfigError) {
      console.error(error.code, error.reason, error.key); // validation bind-type database.port
    }
    process.exit(1);
  }
}
void bootstrap();
```

**Kết nối và response**

| `code` | `reason` | Nguyên nhân |
| --- | --- | --- |
| `unavailable` | | Lỗi mạng, hoặc server trả 429/5xx. Có thể thử lại bằng `retry` và URI dự phòng |
| `timeout` | | Request vượt `timeoutMs` hoặc cả lần tải vượt `deadlineMs` |
| `tls` | | Chứng thư không hợp lệ hoặc CA chưa được tin cậy. Xem `NODE_EXTRA_CA_CERTS` |
| `http` | | Mã HTTP khác, ví dụ 401, 403, hoặc 3xx (client không theo redirect). `status` có mã HTTP |
| `not-found` | | Mọi label đều trả 404 |
| `response` | `invalid-json` | Body không phải JSON |
| `response` | `invalid-environment` | JSON không đúng cấu trúc Environment của Spring Cloud Config |
| `response` | `invalid-active-profiles` | `spring.profiles.active` trong cấu hình remote không hợp lệ |
| `response` | `invalid-value` | Giá trị trong property source không phải chuỗi, số hữu hạn, boolean hoặc null |
| `response` | `version-mismatch` | Server đổi cấu hình giữa lần gọi profile `default` và profile hoạt động. Bật `retry` để tải lại |
| `aborted` | | `signal` truyền vào options đã bị hủy |

**Tùy chọn của client** (`code: 'options'`)

| `reason` | Nguyên nhân |
| --- | --- |
| `missing-name` | Bật tải remote nhưng thiếu `name`, `SPRING_CLOUD_CONFIG_NAME` và `SPRING_APPLICATION_NAME` |
| `invalid-name` | Tên là `.`/`..`, chứa `/`, `\`, ký tự điều khiển, hoặc có phần rỗng như `a,,b` |
| `invalid-profile` | Profile là `.`/`..`, chứa `/`, `\` hoặc ký tự điều khiển |
| `invalid-label` | Label là `.`/`..`, chứa `\` hoặc ký tự điều khiển. Label được phép chứa `/` |
| `invalid-enabled` | `SPRING_CLOUD_CONFIG_ENABLED` khác `true`/`false` |
| `invalid-import` | `SPRING_CONFIG_IMPORT` không bắt đầu bằng `configserver:` hoặc `optional:configserver:`, hoặc có nhiều giá trị cách nhau bằng dấu phẩy |
| `invalid-uri` | URI không phải `http`/`https`, hoặc chứa khoảng trắng, `\`, `?`, `#` |
| `uri-credentials` | URI chứa `user:pass@`. Dùng `SPRING_CLOUD_CONFIG_USERNAME`/`PASSWORD` |
| `header-conflict` | Header trong `headers` trùng header thư viện tự đặt, không phân biệt hoa thường: `Accept`; `Authorization` khi có Basic Auth; `X-Config-Token` khi có `SPRING_CLOUD_CONFIG_TOKEN` |
| `invalid-header` | Tên hoặc giá trị header sai cú pháp HTTP |
| `invalid-credentials` | Có username mà thiếu password, username rỗng hoặc chứa `:` |
| `insecure-transport` | Gửi Basic Auth hoặc token qua `http:` tới host khác `localhost`, `127.0.0.1`, `[::1]` |
| `invalid-timeout`, `invalid-deadline` | Không phải số nguyên dương |
| `invalid-retry` | `maxAttempts` nhỏ hơn 1, delay âm hoặc không nguyên, `multiplier` nhỏ hơn 1 |
| `invalid-options` | Option sai kiểu, ví dụ `profiles: 1` |

**Đọc giá trị**

| `code` | `reason` | Nguyên nhân |
| --- | --- | --- |
| `missing-key` | | Thiếu key trong `requiredKeys`, hoặc `require(key)` không tìm thấy. `key` là tên key |
| `placeholder` | `unresolved` | Không nguồn nào có key trong `${...}` và placeholder không có giá trị mặc định |
| `placeholder` | `syntax` | Placeholder viết sai, ví dụ thiếu `}` |
| `placeholder` | `cycle` | Placeholder tham chiếu vòng, ví dụ `a: ${b}`, `b: ${a}` |
| `placeholder` | `non-scalar` | Placeholder trỏ tới object hoặc mảng |
| `validation` | `validator-rejected` | Hàm `validate` ném lỗi |
| `validation` | `async-validator` | Hàm `validate` trả Promise. Chỉ hỗ trợ hàm đồng bộ |
| `validation` | `invalid-value` | `defaults` hoặc `overrides` chứa giá trị không hợp lệ như `NaN`, hàm |
| `validation` | `bind-type` | Giá trị không chuyển được sang kiểu của schema, hoặc ngoài `min`/`max` |
| `validation` | `bind-missing` | Thiếu field bắt buộc, hoặc danh sách có phần tử không có giá trị |
| `validation` | `bind-schema` | Schema sai cấu trúc khi gọi từ JavaScript, hoặc `default` không hợp lệ |
| `validation` | `namespace-key` | Key dưới prefix sai cấu trúc, chỉ số danh sách không liên tục, hoặc chứa `__proto__`/`constructor`/`prototype` |
| `validation` | `namespace-unsupported` | Gọi `bind`/`namespace` trên snapshot tự dựng, không do thư viện tải |

Theo dõi lỗi kết nối kể cả khi client tự thử lại hoặc dùng fallback: truyền `onDiagnostic: event => console.warn('config server', event.code, event.reason, event.status)`. Callback ném lỗi không ảnh hưởng tới việc tải.

## 4. Địa chỉ blockchain

| Mạng | `target` | Định dạng hợp lệ |
| --- | --- | --- |
| Bitcoin mainnet | `bitcoin` | P2PKH, P2SH, P2WPKH, P2WSH, P2TR |
| EVM | `evm`, `ethereum`, `bsc`, `arbitrum`, `base`, `optimism`, `polygon`, `avalanche-c-chain`, `robinhood-chain` | `0x` + 40 hex. Chữ hoa thường trộn lẫn phải đúng EIP-55 |
| Solana | `solana` | Base58 giải mã ra 32 byte |
| TRON | `tron` | Base58Check bắt đầu bằng `T`, hoặc hex 42 ký tự bắt đầu bằng `41` |

Chỉ kiểm tra định dạng và checksum, không kiểm tra tài khoản tồn tại. Khoảng trắng thừa làm kết quả là `false`.

### 4.1 Gọi hàm trực tiếp

```ts
import { detectBlockchainAddress, isBlockchainAddress } from '@internal/nestjs-common-lib/blockchain-address';

const address = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';
console.log(isBlockchainAddress(address, 'polygon')); // true
console.log(isBlockchainAddress(address, 'tron')); // false
console.log(detectBlockchainAddress(address));
// { valid: true, family: 'evm', canonicalAddress: '0x5aAeb6053F3E94C9b9A09f33669435e7Ef1BeAed' }
console.log(detectBlockchainAddress('418840E6C55B9ADA326D211D818C34A994AECED808'));
// { valid: true, family: 'tron', format: 'hex', canonicalAddress: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' }
console.log(detectBlockchainAddress('0x1234')); // { valid: false }
```

Không truyền `target` thì hàm thử lần lượt Bitcoin, EVM, TRON, Solana.

### 4.2 Inject trong NestJS

```ts
// app.module.ts
import { Body, Controller, Module, Post } from '@nestjs/common';
import { BlockchainAddressModule, BlockchainAddressService } from '@internal/nestjs-common-lib/blockchain-address';

@Controller('addresses')
class AddressController {
  constructor(private readonly addresses: BlockchainAddressService) {}

  @Post('bsc')
  check(@Body() body?: { address?: unknown }) {
    return { valid: this.addresses.isValid(body?.address, 'bsc') };
  }
}

@Module({ imports: [BlockchainAddressModule], controllers: [AddressController] })
export class AppModule {}
```

```sh
curl -X POST http://127.0.0.1:3000/addresses/bsc \
  -H 'Content-Type: application/json' \
  -d '{"address":"0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"}'
# {"valid":true}
```

`addresses.detect(value)` trả kết quả đầy đủ như `detectBlockchainAddress`.

## 5. Thống kê lượt truy cập

`AccessStatsModule` gửi một sự kiện cho mỗi request tới OpenTelemetry Collector. Collector ghi vào ClickHouse, và dashboard Grafana cho biết:

- tổng lượt gọi từng API, tỉ lệ lỗi và p95
- tổng lượt gọi từng user và anonymous
- lượt gọi từng user và anonymous trên từng API

```text
NestJS ──OTLP/HTTP──> OpenTelemetry Collector ──> ClickHouse ──> Grafana
```

### 5.1 Bật trong ứng dụng

```sh
npm install @opentelemetry/api@^1.10.0 @opentelemetry/sdk-logs@^3.2.0 \
  @opentelemetry/resources@^3.2.0 @opentelemetry/exporter-logs-otlp-http@^0.303.0
```

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { AccessStatsModule } from '@internal/nestjs-common-lib/access-stats';
import { LoggingModule } from '@internal/nestjs-common-lib/logging';

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      excludePaths: ['/health'], // không ghi log và không thống kê
      resolvePrincipal: (request: any) =>
        request.user ? { id: request.user.id, name: request.user.username } : null,
    }),
    AccessStatsModule.forRoot({
      serviceName: 'fin-knowledge',
      endpoint: process.env.ACCESS_STATS_ENDPOINT,
    }),
  ],
})
export class AppModule {}
```

```ts
// main.ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib/logging';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  installHttpLogging(app); // bắt buộc, nguồn của sự kiện
  app.enableShutdownHooks(); // gửi nốt sự kiện đang chờ khi nhận SIGTERM
  await app.listen(3000, '127.0.0.1');
}
void bootstrap();
```

```sh
ACCESS_STATS_ENDPOINT=http://otel-collector:4319
```

Sửa `resolvePrincipal` theo object mà auth guard gán vào `request.user`. Request là anonymous khi hàm trả `null`, ném lỗi, hoặc thiếu `id` hay `name`. Đăng ký `AccessStatsModule` một lần, vì đăng ký hai lần thì mỗi request được đếm hai lần.

| Tùy chọn | Mặc định | Tác dụng |
| --- | --- | --- |
| `serviceName` | bắt buộc | Tên service trong báo cáo |
| `endpoint` | không | URL Collector. Chỉ có host thì tự thêm `/v1/logs`. Không đặt hoặc chuỗi rỗng thì module không hoạt động |
| `headers` | `{}` | Header gửi tới Collector, ví dụ `{ authorization: 'Bearer ...' }` |
| `maxQueueSize` | `20000` | Số sự kiện chờ gửi tối đa trong bộ nhớ, từ 512 đến 1.000.000 |

Lấy cấu hình từ Config Server bằng `AccessStatsModule.forRootAsync({ imports, inject, useFactory })`, cách viết giống [3.6](#36-cấu-hình-logging-từ-config-server).

### 5.2 Dữ liệu được gửi

| Thuộc tính | Ví dụ |
| --- | --- |
| `http.request.method` | `GET` |
| `http.route` | `/users/:id`. Không có khi 404 hoặc middleware trả response trước |
| `http.response.status_code` | `200` |
| `duration_ms` | `12.4` |
| `outcome` | `success`, `client_error`, `server_error`, `aborted`, `unknown` |
| `user.type` | `user` hoặc `anonymous` |
| `user.id` | `7`. Không có với anonymous |
| `request.id` | Trùng với `requestId` trong log |
| `log.record.uid` | UUID để loại sự kiện bị gửi trùng |

- Không gửi path thật, query, header, body, IP hay tên user. User ID là dữ liệu cá nhân, nên giới hạn người xem dashboard.
- Không đếm request `OPTIONS`.
- Collector lỗi hoặc ngừng thì response không bị ảnh hưởng. Khi mất sự kiện, log có cảnh báo `Access statistics were lost`, tối đa một dòng mỗi phút. `dropped` là số bị bỏ do hàng đợi đầy, `failed` là số không gửi được.
- Khi tắt ứng dụng, module chờ gửi tối đa 5 giây.
- Tiến trình bị kill đột ngột thì mất các sự kiện đang chờ. Dùng số liệu cho thống kê, không dùng để tính tiền.

### 5.3 Cài đặt Collector, ClickHouse và Grafana

Làm một lần cho mọi service. File nằm trong [deploy/access-stats](deploy/access-stats) của repo thư viện, không có trong npm package.

1. **ClickHouse:** chạy [1-schema.sql](deploy/access-stats/clickhouse/1-schema.sql). Dữ liệu tự xoá sau 90 ngày, đổi ở dòng `TTL`. Sửa mật khẩu trong [2-users.sql](deploy/access-stats/clickhouse/2-users.sql) rồi chạy để tạo một tài khoản chỉ ghi cho Collector và một tài khoản chỉ đọc cho Grafana.
2. **Collector:** thêm các mục trong [otel-collector.yaml](deploy/access-stats/otel-collector.yaml) vào cấu hình đang có. Nối thêm `file_storage/access_stats` vào danh sách `service.extensions` hiện tại. Đặt ba biến `ACCESS_STATS_CLICKHOUSE_*`, mở cổng 4319 và gắn ổ đĩa lâu dài cho thư mục `/var/lib/otelcol/access-stats`. Kiểm tra bản đang chạy có ClickHouse exporter:

   ```sh
   docker exec <container> /otelcol-contrib components | grep -i clickhouse
   ```

3. **Grafana:** cài plugin ClickHouse, tạo data source bằng tài khoản chỉ đọc, rồi import [access-stats.json](deploy/access-stats/grafana/dashboards/access-stats.json).
4. Đặt `ACCESS_STATS_ENDPOINT` cho ứng dụng sau khi ba bước trên đã xong.

Đã kiểm thử với ClickHouse 25.8, Collector contrib 0.167.0, Grafana 12.3.0 và plugin ClickHouse 4.26.0.

Tự truy vấn thì dùng `FINAL` để sự kiện gửi trùng chỉ được đếm một lần:

```sql
SELECT if(user_type = 'user', user_id, 'anonymous') AS caller, method, route, count() AS calls
FROM access_stats.access_events FINAL
WHERE service = 'fin-knowledge' AND ts >= now() - INTERVAL 7 DAY
GROUP BY caller, method, route
ORDER BY calls DESC
LIMIT 100;
```

### 5.4 Chạy thử trên máy

Trong repo thư viện, cần Docker:

```sh
docker compose -f deploy/access-stats/docker-compose.yml up -d --wait
```

Chạy ứng dụng với `ACCESS_STATS_ENDPOINT=http://127.0.0.1:4319`, gọi vài API rồi mở `http://127.0.0.1:13000/d/access-stats`. Số liệu xuất hiện sau vài giây. Dừng và xoá dữ liệu thử:

```sh
docker compose -f deploy/access-stats/docker-compose.yml down -v
```
