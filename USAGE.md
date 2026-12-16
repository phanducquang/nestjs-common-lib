# Hướng dẫn sử dụng NestJS Common Lib

Package `@internal/nestjs-common-lib` cung cấp các module dùng chung cho dự án NestJS 11 trên Node.js 22.12.0 trở lên. Ví dụ HTTP dùng Fastify. Module logging cũng hỗ trợ Express.

| Nhu cầu | Ví dụ áp dụng |
| --- | --- |
| Xem mỗi request trả status gì, mất bao lâu | [Ghi log HTTP tự động trên Fastify](#2-ghi-log-http-tự-động) |
| Đọc access log dạng text, kèm danh tính khi có | [Access log dạng text](#access-log-dạng-text) |
| Gửi log JSON từng dòng cho hệ thống thu thập log | [Ghi log định dạng JSON](#ghi-log-định-dạng-json) |
| Đối chiếu log trong controller hoặc service với request HTTP | [Log ứng dụng và request ID](#log-ứng-dụng-và-request-id) |
| Gắn caller sau khi xác thực và dùng lại trong mọi log của request | [Gắn thông tin theo request](#gắn-thông-tin-theo-request) |
| Thêm method, path hoặc IP vào log | [Ghi thông tin HTTP](#ghi-thông-tin-http) |
| Ghi lỗi kèm exception và stack trace | [Ghi exception bằng AppLogger](#ghi-exception-bằng-applogger) |
| Lọc theo mức log và che trường nhạy cảm trong JSON hoặc text | [Lọc và che dữ liệu bằng Pino](#lọc-và-che-dữ-liệu-bằng-pino) |
| Chọn nơi nhận log đã định dạng | [Đích xuất tùy chỉnh](#đích-xuất-tùy-chỉnh) |
| Định dạng lại access log cho một service | [Dựng access log riêng từ JSON](#dựng-access-log-riêng-từ-json) |
| Dùng chung Config Server với các service Java | [Spring Cloud Config Client](#3-đọc-cấu-hình-từ-spring-cloud-config-server) |
| Khởi tạo logging từ cấu hình tập trung | [Cấp cấu hình cho logging qua DI](#cấp-cấu-hình-cho-logging-qua-di) |
| Inject cấu hình có kiểu từ Config Server qua `@nestjs/config` | [Dùng cùng @nestjs/config](#dùng-cùng-nestjsconfig) |
| Kiểm tra địa chỉ ví từ API hoặc dữ liệu import | [Nhận diện địa chỉ blockchain](#4-nhận-diện-địa-chỉ-blockchain) |

## 1. Cài đặt vào ứng dụng NestJS

Chạy trong repo thư viện để tạo gói cài đặt.

```sh
npm ci
npm run build
npm pack --pack-destination /tmp
```

Sau đó chạy trong repo ứng dụng. Dùng đúng tên file mà `npm pack` in ra nếu phiên bản đã thay đổi.

```sh
npm install /tmp/internal-nestjs-common-lib-0.4.0.tgz
```

Nếu package đã có trên npm registry của tổ chức, cấu hình npm dùng registry đó rồi chạy `npm install @internal/nestjs-common-lib`.

Pino được cài cùng thư viện. Định dạng mặc định là text. Đặt `format: 'json'` để xuất JSON từng dòng.

## 2. Ghi log HTTP tự động

Nếu ứng dụng NestJS 11 chưa cài adapter Fastify, chạy lệnh sau trong repo ứng dụng.

```sh
npm install '@nestjs/platform-fastify@^11'
```

Ví dụ dưới đây tạo một endpoint để thử access log text mặc định. Trong ứng dụng đã có controller, chỉ cần thêm `LoggingModule.forRoot(...)` một lần vào `imports` của `AppModule`.

```ts
import { Controller, Get, Module } from '@nestjs/common';
import { LoggingModule } from '@internal/nestjs-common-lib';

@Controller('finance')
class FinanceController {
  @Get('trend-industry')
  trendIndustry() {
    return { industry: 'banking' };
  }
}

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      excludePaths: ['/health', '/metrics'],
    }),
  ],
  controllers: [FinanceController],
})
export class AppModule {}
```

Trong `main.ts`, khởi tạo ứng dụng với `FastifyAdapter` rồi gọi `installHttpLogging(app)` trước `app.init()` hoặc `app.listen()`. Lời gọi sau `app.init()` báo lỗi `installHttpLogging(app) must be called before app.init() or app.listen()`. Nếu ứng dụng không gọi hàm này, request HTTP đầu tiên tới controller ghi một cảnh báo `warn` với context `HttpLogLifecycle` và thư viện không ghi access log.

```ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
  );
  installHttpLogging(app);
  await app.listen(3000, '127.0.0.1');
}

void bootstrap();
```

Khởi động ứng dụng rồi gửi request.

```sh
curl -i http://127.0.0.1:3000/finance/trend-industry
```

Response trả HTTP 200 và header `x-request-id`. Stdout ghi một dòng access log lúc request kết thúc với cùng ID.

```text
2026-12-04T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][anonymous(-1)][GET /finance/trend-industry][125ms]
```

Request tới đường dẫn 404 vẫn có log. Ngữ cảnh request được mở trước Nest middleware và trước hook `onRequest` của plugin Fastify đăng ký trong `main.ts`. Log trong middleware có cùng `requestId`. Request bị middleware hoặc plugin trả response sớm, ví dụ 401 hay 429, vẫn có header `x-request-id` và access log. Trong ví dụ, `/health` và `/metrics` được loại khỏi access log theo so khớp chính xác nhưng response vẫn có `x-request-id`. Log HTTP chỉ ghi path, bỏ query string, body, headers, nội dung lỗi và stack trace. Giá trị thật trong path vẫn xuất hiện.

### Access log dạng text

Để đặt nhãn nguồn log và ghi danh tính người gọi, thay lời gọi `LoggingModule.forRoot(...)` ở ví dụ đầu bằng cấu hình sau. Giữ lời gọi `installHttpLogging(app)` trong bootstrap.

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'text',
  loggerName: 'FinanceAccessLog',
  excludePaths: ['/health', '/metrics'],
  resolvePrincipal(request) {
    const { user } = request as { user?: { username: string; id: string | number } };
    return user && { name: user.username, id: user.id };
  },
});
```

Đưa `logging` vào `AppModule.imports`. Ví dụ `resolvePrincipal` áp dụng khi hook xác thực Fastify hoặc Nest guard đã gán `request.user` trên đối tượng request của Fastify. Resolver đồng bộ chạy khi request kết thúc. Chọn trường danh tính được phép ghi log. Với endpoint mẫu chạy chưa có xác thực, dòng log hiển thị `anonymous(-1)`.

```text
2026-12-04T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] FinanceAccessLog                         : [200][anonymous(-1)][GET /finance/trend-industry][125ms]
```

Text mặc định ghi một dòng khi request kết thúc, với thời lượng làm tròn đến mili giây. Khi có danh tính hợp lệ, ô danh tính hiển thị ví dụ `[customer-42(42)]`. Bản ghi JSON chứa danh tính trong trường `principal`.

### Log ứng dụng và request ID

Dùng `AppLogger` trong service khi cần ghi một bước nghiệp vụ. Thêm `FinanceService` vào `AppModule.providers` và thay controller của ví dụ đầu bằng `FinanceController` bên dưới.

```ts
import { Controller, Get, Injectable } from '@nestjs/common';
import { AppLogger, TraceContextService } from '@internal/nestjs-common-lib';

@Injectable()
export class FinanceService {
  constructor(
    private readonly logger: AppLogger,
    private readonly context: TraceContextService,
  ) {}

  loadTrend() {
    this.logger.info('Loaded industry trend', { industry: 'banking' });
    return { industry: 'banking', requestId: this.context.getRequestId() };
  }
}

@Controller('finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('trend-industry')
  trendIndustry() {
    return this.finance.loadTrend();
  }
}
```

`AppLogger.info/warn/error/debug/verbose/fatal` nhận message và fields. `[application.log]` là nhãn sự kiện cho bản ghi do ứng dụng gọi qua các phương thức này. Trong JSON, nhãn nằm ở `event: "application.log"`, nội dung nằm ở `msg` và các trường nghiệp vụ xuất hiện cùng cấp. Khi ghi trong request HTTP, access log và log ứng dụng dùng cùng `requestId`. `TraceContextService.getRequestId()` hữu ích khi cần chuyển ID sang một HTTP call khác. Ngoài ngữ cảnh request, hàm trả `undefined`. Worker hoặc job chỉ cần đăng ký `LoggingModule` và inject `AppLogger`.

Khi cần đặt tên sự kiện riêng, gọi `logger.emit('error', 'finance.trend.failed', { message: 'Failed to load industry trend', err })`. Text hiển thị `[finance.trend.failed]` kèm nội dung message và JSON ghi `event: "finance.trend.failed"`. Với sự kiện tùy chỉnh, JSON giữ `message` là trường dữ liệu như các field khác và không tạo `msg`. Truy vấn log cần đọc `msg` cho `application.log` và `message` cho sự kiện tùy chỉnh. Dùng `logger.error(message, fields)` nếu cần nội dung ở `msg`.

Nếu gateway tin cậy chủ động gắn `x-request-id`, đặt `trustIncomingRequestId: true` để giữ ID từ gateway. Thư viện chấp nhận 1–128 ký tự ASCII gồm chữ cái, chữ số hoặc `_.:-`. Với ID thiếu hoặc sai định dạng, thư viện tạo ID mới.

### Ghi exception bằng AppLogger

Khi bắt lỗi trong service, truyền thông báo nghiệp vụ làm đối số đầu tiên và đặt đối tượng `Error` vào khóa `err` của đối số thứ hai. Pino dùng `errWithCause` mặc định, giữ loại lỗi, thông báo gốc, stack trace, thuộc tính bổ sung và cause lồng nhau. Text hiển thị stack của cause theo các dòng `Caused by:` nếu stack chưa bị redaction loại bỏ. Ví dụ dùng `AppLogger` đã inject như ở trên. [Pino serializers](https://github.com/pinojs/pino/blob/main/docs/api.md#serializers-object)

```ts
import type { AppLogger } from '@internal/nestjs-common-lib';

export async function loadIndustryTrend(
  logger: AppLogger,
  industryId: string,
  loadTrend: (id: string) => Promise<unknown>,
) {
  try {
    return await loadTrend(industryId);
  } catch (err) {
    logger.error('Failed to load industry trend', { err, industryId });
    throw err;
  }
}
```

Nếu lỗi gốc là `Error('Database timeout')`, text in stack trace thành các dòng thụt lề bên dưới bản ghi `ERROR`. Ví dụ sau dùng stack rút gọn. Với `format: 'json'`, stack nằm ở `err.stack` trong một dòng JSON.

```text
2026-12-08T09:01:24.082Z ERROR 1 --- [fin-knowledge] [req:req-42] HttpLogLifecycle                         : [application.log] Failed to load industry trend {"err":{"type":"Error","message":"Database timeout"},"industryId":"banking"}
    Error: Database timeout
        at loadTrend (trend.service.ts:42:11)
```

`throw err` chuyển lỗi tiếp cho luồng xử lý hiện tại. Nếu request kết thúc với HTTP 5xx, access log ghi thêm status và thời lượng với cùng request ID. Chi tiết exception nằm trong dòng do `AppLogger.error()` ghi.

### Ghi log định dạng JSON

Dùng `format: 'json'` khi hệ thống thu thập log cần đọc các trường như `statusCode`, `durationMs` và `requestId`. Thay cấu hình `LoggingModule.forRoot()` trong ví dụ Fastify ở trên bằng cấu hình này.

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'json',
});
```

Thêm `logging` vào `AppModule.imports` và gọi `installHttpLogging(app)` trước `app.listen()`. Khi gọi `GET /finance/trend-industry`, stdout mặc định ghi hai dòng JSON với cùng `requestId`. ID này khớp header phản hồi `x-request-id`.

```jsonl
{"level":30,"method":"GET","path":"/finance/trend-industry","event":"http.request.started","timestamp":"2026-12-08T09:01:24.080Z","service":"fin-knowledge","requestId":"req-42"}
{"level":30,"method":"GET","path":"/finance/trend-industry","statusCode":200,"durationMs":2.4,"slow":false,"outcome":"success","controller":"FinanceController","handler":"trendIndustry","event":"http.request.completed","timestamp":"2026-12-08T09:01:24.082Z","service":"fin-knowledge","requestId":"req-42"}
```

Đặt thêm `logRequestStart: false` nếu chỉ cần bản ghi kết thúc. Cả log HTTP lẫn log từ `AppLogger` đều xuất JSON khi chọn định dạng này.

### Lọc và che dữ liệu bằng Pino

Pino xử lý access log và log ứng dụng theo cùng cấu hình. Đặt `level: 'warn'` để chỉ ghi từ mức cảnh báo trở lên. Đặt `redact` để che giá trị trong các trường, áp dụng cho cả JSON và text.

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'json',
  level: 'info',
  logRequestStart: false,
  excludePaths: ['/health', '/metrics'],
  redact: ['customer.token', 'principal.name'],
});
```

Thêm `logging` vào `AppModule.imports` và giữ `installHttpLogging(app)` trong bootstrap. Với `forRootAsync()`, trả các tùy chọn trên từ factory. Nếu Fastify đã bật access log riêng, đặt `disableRequestLogging: true` trong `new FastifyAdapter(...)` để dùng access log của thư viện. [Fastify server options](https://fastify.dev/docs/v5.7.x/Reference/Server/#disablerequestlogging)

Gọi endpoint mẫu sau khi thêm log nghiệp vụ. Nếu lời gọi `AppLogger.info()` có thêm `customer: { token: 'demo' }`, Pino ghi `"[Redacted]"` ở trường đó. Hai dòng dưới đây dùng chung `requestId`.

```jsonl
{"level":30,"industry":"banking","customer":{"token":"[Redacted]"},"event":"application.log","timestamp":"2026-12-08T09:01:24.080Z","service":"fin-knowledge","requestId":"req-42","msg":"Loaded industry trend"}
{"level":30,"method":"GET","path":"/finance/trend-industry","statusCode":200,"durationMs":2.4,"slow":false,"outcome":"success","controller":"FinanceController","handler":"trendIndustry","event":"http.request.completed","timestamp":"2026-12-08T09:01:24.082Z","service":"fin-knowledge","requestId":"req-42"}
```

Với `format: 'text'`, Pino che dữ liệu trước khi formatter dựng dòng log. Với `principal.name` được che bằng giá trị mặc định, ô danh tính có thể hiện `[\u{5b}Redacted\u{5d}(42)]` do formatter thoát dấu ngoặc nằm trong giá trị. Nếu chọn `remove: true` để xóa tên hoặc ID, ô danh tính hiển thị `anonymous(-1)`. Chọn các đường dẫn cần che dựa trên cấu trúc bản ghi của service. [Pino redaction](https://github.com/pinojs/pino/blob/main/docs/redaction.md)

Khi dùng `NestLoggerAdapter`, stack truyền qua `logger.error(error, stack, context)` được ghi ở `err.stack`. Dùng `redact: { paths: ['err.stack'], remove: true }` để loại stack này khỏi cả JSON và text. Thêm `err.cause.stack` nếu cần loại cả stack của lỗi nguyên nhân.

Trong JSON, `level` là số (`10` trace, `20` debug, `30` info, `40` warn, `50` error, `60` fatal), `msg` chứa nội dung log ứng dụng và `timestamp` giữ dạng ISO. [Pino API](https://github.com/pinojs/pino/blob/main/docs/api.md)

### Đích xuất tùy chỉnh

Mặc định, thư viện ghi log vào `stdout`. Đặt `destination` khi ứng dụng cần gửi các bản ghi đã định dạng và đã qua redaction sang đích khác. Ví dụ dưới đây dùng `stderr` để tách log dạng text khỏi dữ liệu ứng dụng ghi ra `stdout`. Mức log vẫn do tùy chọn `level` quyết định.

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'text',
  destination: process.stderr,
});
```

Thư viện gọi `destination.write(line)` một lần cho mỗi bản ghi và cô lập lỗi đồng bộ khỏi request. Bản ghi text có stack trace gồm nhiều dòng trong cùng chuỗi. Ứng dụng quản lý việc đóng hoặc flush đích mà nó cung cấp.

### Dựng access log riêng từ JSON

Khi chỉ một service cần cấu trúc access log riêng, đặt `format: 'json'` để `destination.write(line)` nhận các trường đã qua xử lý của Pino. Ví dụ dưới đây chuyển sự kiện `http.request.completed` thành text phân cách bằng `|` và chuyển tiếp log ứng dụng dưới dạng JSON.

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

type AccessLog = {
  event: string;
  timestamp: string;
  level: number;
  service: string;
  requestId?: string;
  method?: string;
  path?: string;
  statusCode?: number;
  durationMs?: number;
  outcome?: string;
};

const levelNames: Partial<Record<number, string>> = {
  20: 'DEBUG',
  30: 'INFO',
  40: 'WARN',
  50: 'ERROR',
};

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'json',
  logRequestStart: false,
  destination: {
    write(line) {
      const log = JSON.parse(line) as AccessLog;
      if (log.event !== 'http.request.completed') {
        process.stdout.write(line);
        return;
      }

      const status = log.statusCode ?? (log.outcome === 'aborted' ? 'ABORTED' : '-');
      const duration = log.durationMs === undefined ? '-' : `${Math.round(log.durationMs)}ms`;
      const columns = [
        log.timestamp,
        levelNames[log.level] ?? log.level,
        log.service,
        `${log.method ?? '-'} ${log.path ?? '-'}`,
        status,
        duration,
        `requestId=${log.requestId ?? '-'}`,
      ];
      const text = columns
        .map(value => String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}|]/gu, char =>
          `\\u{${char.codePointAt(0)!.toString(16)}}`,
        ))
        .join(' | ');
      process.stdout.write(`${text}\n`);
    },
  },
});
```

Thêm `logging` vào `AppModule.imports` và giữ bootstrap Fastify như ví dụ đầu. Sau khi gọi endpoint mẫu, dòng access log có dạng sau.

```text
2026-12-08T09:01:24.082Z | INFO | fin-knowledge | GET /finance/trend-industry | 200 | 125ms | requestId=req-42
```

Đổi các phần tử trong `columns` để chọn trường và thứ tự hiển thị. Nếu cần hiển thị danh tính, cấu hình `resolvePrincipal` và lấy trường `principal` từ bản ghi JSON.

### Thay thế nestjs-pino

Có thể giữ `Logger` từ `@nestjs/common` trong các service. Bỏ `LoggerModule` của nestjs-pino khỏi module, đăng ký `LoggingModule` và một hook HTTP duy nhất. Cấu hình dưới đây dùng JSON ở production và text có màu ở development, bỏ HTTP access log cho /health và /fw/* nhưng vẫn tạo request ID và ghi được log nghiệp vụ.

```ts
import { Module } from '@nestjs/common';
import { LoggingModule } from '@internal/nestjs-common-lib';

const production = process.env.NODE_ENV === 'production';
const application = process.env.APP_NAME || 'nestjs-service';

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: application,
      format: production ? 'json' : 'text',
      level: production ? 'info' : 'debug',
      colorize: !production,
      splitErrorStream: true,
      logRequestStart: false,
      excludePaths: ['/health', /^\/fw(?:\/|$)/],
      bindings: {
        application,
        environment: process.env.NODE_ENV || 'development',
        pid: process.pid,
      },
    }),
  ],
})
export class AppModule {}
```

Chỉ bật `trustIncomingRequestId: true` nếu proxy tin cậy cung cấp ID. Trong main.ts:

```ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { NestLoggerAdapter, installHttpLogging } from '@internal/nestjs-common-lib';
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
import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);
  run() {
    this.logger.log('Loading industry trends');
  }
}
```

Khi test bằng Fastify `inject()` hoặc chỉ gọi `await app.init()` thay vì `app.listen()`, gọi thêm `app.flushLogs()` sau init và trước request đầu tiên. NestJS 11 giữ log trong buffer khi bật `bufferLogs: true`; nếu flush sau request, log nghiệp vụ có thể mất request ID do không còn ALS context. Với bootstrap HTTP thông thường dùng `app.listen()`, Nest tự flush mặc định.

Hoặc inject `AppLogger` và gọi `appLogger.withContext(FinanceService.name)` một lần khi khởi tạo service. Facade không thay đổi context của singleton. JSON có trường context; Text dùng tên class thay nhãn logger của application log. HTTP Text vẫn dùng loggerName. Logger không có context giữ fallback loggerName cũ.

`verbose()` tương ứng Pino trace (level 10) nên cần `level: 'trace'` để ghi. `fatal()` tương ứng level 60, không dừng process. Với Nest adapter, object message vào data, extra params vào params, Error vào err. Chuỗi cuối theo quy ước context của Nest; dùng `logger.error(message, stack, context)` nếu cần chỉ định stack rõ ràng. Dùng `TraceContextService.assign()` để gắn field theo request. Bật `legacyObjectFirst: true` nếu có các lời gọi như `new Logger("KafkaConsumer").log({ kafka }, "Heartbeat")`. JSON có `msg: "Heartbeat"`, `context: "KafkaConsumer"` và `kafka` ở cấp gốc. Khi dùng logger static, truyền đủ object, message và context, ví dụ `Logger.warn({ statusCode: 429 }, "Rate limit exceeded", "RateLimiter")`. Dạng hai đối số `Logger.log(object, context)` tiếp tục ghi object vào `data`. Truyền stack bằng chữ ký `logger.error(message, stack, context)` như trên.

Global bindings có trong JSON và phần metadata của application Text, không nối vào access Text. Các key level, msg, message, timestamp, service, requestId, event, context, err và HTTP lifecycle được bỏ qua trong bindings. Redaction áp dụng trước formatter. Chỉ bật colorize khi muốn terminal có ANSI; JSON không được thêm màu. Không cấu hình cùng lúc custom destination và splitErrorStream.

### Tùy chọn logging

| Tùy chọn | Mặc định và tác dụng |
| --- | --- |
| `serviceName` | Bắt buộc. Tên ứng dụng xuất hiện trong log |
| `format` | `text` mặc định ghi dạng văn bản. Chọn `json` để ghi JSON từng dòng |
| `logRequestStart`, `logRequestEnd` | JSON bật cả hai. Text mặc định chỉ bật log lúc kết thúc |
| `excludePaths` | Danh sách rỗng. String khớp chính xác, RegExp so khớp path sau khi bỏ query |
| `slowThresholdMs` | 1.000 ms. Đặt ví dụ `500` để request thành công từ 500 ms được ghi ở mức `warn` |
| `trustIncomingRequestId` | `false`. Bật khi proxy tin cậy cấp ID cho request |
| `loggerName` | `HttpLogLifecycle`. Nhãn nguồn trên dòng text |
| `resolvePrincipal` | Resolver đồng bộ tùy chọn cho danh tính lúc request kết thúc |
| `level` | `debug`. Chọn `trace`, `debug`, `info`, `warn`, `error`, `fatal` hoặc `silent` |
| `redact` | Đường dẫn hoặc tùy chọn redaction của Pino |
| `colorize` | `false`. Chỉ tô màu log level trong text bằng ANSI |
| `splitErrorStream` | `false`. Khi bật, ERROR/FATAL ghi stderr, TRACE–WARN ghi stdout; không kết hợp với `destination` |
| `bindings` | `{}`. Metadata tĩnh cho JSON và application text; field theo từng event ưu tiên, key hệ thống được bảo vệ |
| `destination` | Mặc định ghi stdout. Đích tùy chỉnh nhận chuỗi JSON hoặc text đã định dạng |
| `requestMetadata` | Mặc định tắt. Bật từng trường `method`, `path`, `remoteAddress`, `clientIp` hoặc `queryString` trong `req` |
| `includeRequestBindingsInAccessLog` | `false`. Đặt `true` để đưa field từ `assign()` vào access log |
| `legacyObjectFirst` | `false`. Bật để đưa fields của bộ ba object, message, context lên cấp gốc |
| `exceptionLogging` | Mặc định tắt. Bật `enabled` để thêm `err` vào access log kết thúc. `minStatusCode` mặc định 500 và `includeStack` mặc định `false` |

HTTP 4xx, request chậm và client ngắt kết nối ghi `warn`. HTTP 5xx đã hoàn tất ghi `error`. Text hiển thị `[ABORTED]` nếu client ngắt trước khi gửi headers. Nếu đã gửi headers, dòng log giữ status thực và thêm `[aborted]`. Với SSE, log kết thúc xuất hiện khi stream đóng hoặc client ngắt.

### Gắn thông tin theo request

Sau khi guard xác thực, inject `TraceContextService` và gắn một định danh nghiệp vụ như `caller`. Controller, service và logger dùng chung ngữ cảnh trong chuỗi xử lý bất đồng bộ của request.

```ts
import { Injectable } from '@nestjs/common';
import { AppLogger, TraceContextService } from '@internal/nestjs-common-lib';

@Injectable()
export class FinanceService {
  constructor(
    private readonly trace: TraceContextService,
    private readonly appLogger: AppLogger,
  ) {}

  load(verifiedCaller: string) {
    this.trace.assign({ caller: verifiedCaller });
    this.appLogger.info('Loading industry trend', { sector: 'banking' });
  }
}
```

Gọi `assign()` trước log cần bổ sung field. Các lần gọi sau có thể ghi đè field đã gắn. Giá trị `null` được giữ, `undefined` bị bỏ qua. `getBindings()` trả bản sao nông. Hãy coi object lồng nhau đã gắn là dữ liệu chỉ đọc. Log ngoài request hoặc sau khi response đã đóng có tập bindings rỗng. Truyền request ID tường minh vào `AppLogger.emit()` chỉ dùng ID đã truyền. Để có cả `caller` trong access log kết thúc, bật `includeRequestBindingsInAccessLog: true`.

```text
2026-12-10T09:02:24.140Z  INFO 1234 --- [fin-knowledge] [req:req-42] HttpLogLifecycle                         : [200][anonymous(-1)][GET /finance/trend][18ms] {"caller":"portfolio-api"}
```

### Ghi thông tin HTTP

Dùng khi log trong service cần biết đường dẫn hoặc IP của request. Thêm vào `LoggingModule.forRoot()` trên Fastify.

```ts
LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  requestMetadata: { method: true, path: true, remoteAddress: true, clientIp: true },
  redact: { paths: ['req.clientIp'], remove: true },
});
```

Các trường bật và có giá trị xuất hiện dưới `req` trong log ứng dụng và access log. Text thêm phần dữ liệu này sau dòng access log compact. `remoteAddress` là IP của socket kết nối trực tiếp. `clientIp` lấy từ adapter theo cấu hình tin cậy proxy của ứng dụng. Trên Fastify, dùng `trustProxy` phù hợp với proxy đang triển khai. Trên Express, cấu hình tương ứng là `trust proxy`. Trên Fastify, request bị Nest middleware hoặc plugin trả response trước khi Fastify chạy hook của thư viện không có `clientIp`. Các trường còn lại vẫn được ghi. Với ví dụ trên, Pino xóa `req.clientIp` ở cả JSON lẫn text. Có thể bỏ `clientIp: true` nếu chỉ cần ghi socket peer.

#### Bật query theo cấu hình lúc khởi động

Query mặc định tắt. Khi cần chẩn đoán, đặt `queryString: true` cùng `queryAllowlist: ['page', 'size']`. Với `GET /finance/trend?page=2&token=secret`, chỉ có `req.query.page` với giá trị chuỗi `"2"`. Key lặp có giá trị mảng. Giá trị không thuộc allowlist và các key nhạy cảm như `token` bị bỏ qua. Query lỗi mã hóa, vượt 32 cặp, vượt 8 giá trị cho một key được phép hoặc vượt giới hạn byte sẽ bị bỏ toàn bộ. `maxQueryLength` mặc định 2048 byte và áp dụng riêng cho đầu vào và JSON đầu ra, có thể đặt từ 1 đến 8192. Path hiển thị trong access log luôn bỏ query. Khi ghi message tự dựng, dùng path đã bỏ query.

Ví dụ factory dưới đây đọc `logging.http.query-string.enabled` từ snapshot cấu hình lúc khởi động và lấy allowlist cố định của ứng dụng.

```ts
import {
  LoggingModule, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib';

const remote = SpringCloudConfigModule.forRoot();
const queryKey = 'logging.http.query-string.enabled';

const logging = LoggingModule.forRootAsync({
  imports: [remote],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService) => {
    let queryString = false;
    try {
      if (config.metadata().status === 'remote') {
        const value = config.get(queryKey);
        queryString = value === true ||
          (typeof value === 'string' && value.trim().toLowerCase() === 'true');
      }
    } catch {
      // Giữ query tắt nếu snapshot không đọc được giá trị này.
    }
    return {
      serviceName: 'fin-knowledge',
      requestMetadata: { queryString, queryAllowlist: ['page', 'size'] },
    };
  },
});
```

Đăng ký `logging` trong `AppModule.imports`. Ví dụ dùng một snapshot riêng cho ứng dụng với `defaults` và `overrides` rỗng để giá trị đến từ cấu hình remote. Placeholder không có key tương ứng trong cấu hình sẽ lấy giá trị từ biến môi trường. Nếu không muốn env quyết định toggle, đặt giá trị trực tiếp thay vì dùng placeholder. Nếu ứng dụng đã nạp snapshot tương đương, dùng `forSnapshot(snapshot)` và tái sử dụng module cho mọi consumer. Với snapshot đã trộn defaults hoặc overrides, chỉ bật khi xác định được nguồn remote của giá trị và các placeholder mà nó dùng. Nếu loader chỉ trả cấu hình hợp nhất hoặc env, giữ `queryString: false`. Cần khởi động lại service sau khi thay đổi giá trị trên Config Server. Lỗi tải cấu hình bắt buộc tiếp tục theo thiết lập startup của module.

### Thêm exception vào access log

Dùng khi cần thấy loại lỗi HTTP ngay trong access log kết thúc. Thêm tùy chọn dưới đây vào `LoggingModule.forRoot()`.

```ts
exceptionLogging: { enabled: true, minStatusCode: 500, includeStack: false },
```

Khi handler ném lỗi và response thực tế là 500, access log có `err` gồm loại lỗi và message chung theo status. Đặt `minStatusCode` từ 400 đến 599 để chọn ngưỡng. Bật `includeStack` để ghi các frame của lỗi và tối đa hai cấp nguyên nhân. Pino có thể che từng trường qua `err.stack` và `err.cause.stack`. Text in stack bên dưới dòng access log.

Interceptor ghi nhận lỗi đi qua handler hoặc pipe. Để ghi nhận cả lỗi guard, thêm lời gọi sau trong exception filter hiện có của ứng dụng, trước lệnh gửi response. Inject `HttpLogLifecycle` vào filter qua DI, hoặc lấy instance bằng `app.get(HttpLogLifecycle)` khi tạo filter ở bootstrap.

```ts
// Bên trong catch(exception, host) của filter đang dùng
const request = host.switchToHttp().getRequest();
this.httpLogLifecycle.recordException(request, exception);
// Tiếp tục xử lý và gửi response theo logic của filter.
```

Thư viện dùng exception được ghi nhận đầu tiên và thêm vào tối đa một access log kết thúc. Nếu filter cũng tự ghi lỗi, điều chỉnh phần log của filter để tránh lặp thông tin. Các lỗi parser hoặc routing chỉ có `err` nếu ứng dụng đã ghi nhận một exception cho request đó trước khi gửi response.

## 3. Đọc cấu hình từ Spring Cloud Config Server

Dùng khi service NestJS cần đọc cùng bộ cấu hình với các service Java. Ví dụ Config Server trỏ tới một repository có file `fin-knowledge-prod.yml` với nội dung sau.

```yaml
database:
  host: db.prod.example.test
  port: 5432
  max-size: 20
  ssl: true
observability:
  service-name: fin-knowledge
```

Trong ứng dụng NestJS, đặt các biến dưới đây. Thay URL và profile bằng giá trị trong môi trường của bạn. Biến có thể đến từ môi trường triển khai, từ `node --env-file=.env dist/main.js`, hoặc từ file `.env` do `ConfigModule.forRoot()` của `@nestjs/config` nạp.

```dotenv
SPRING_APPLICATION_NAME=fin-knowledge-api
SPRING_CLOUD_CONFIG_NAME=fin-knowledge
SPRING_PROFILES_ACTIVE=prod,postgres
SPRING_CONFIG_IMPORT=configserver:https://config.example.test/config
SPRING_CLOUD_CONFIG_LABEL=main
```

| Nhu cầu | Mục |
| --- | --- |
| Inject object cấu hình có kiểu qua `@nestjs/config` | [Dùng cùng @nestjs/config](#dùng-cùng-nestjsconfig), [Khai báo kiểu cấu hình](#khai-báo-kiểu-cấu-hình) |
| Đọc từng key trong provider | [Bật tải cấu hình và đăng ký module](#bật-tải-cấu-hình-và-đăng-ký-module) |
| Biết giá trị nào thắng khi env và Config Server cùng có key | [Thứ tự ưu tiên và biến môi trường](#thứ-tự-ưu-tiên-và-biến-môi-trường) |
| Đọc cấu hình trong CLI hoặc trước `NestFactory.create()` | [Đọc cấu hình trước khi tạo ứng dụng](#đọc-cấu-hình-trước-khi-tạo-ứng-dụng) |

### Chọn tên cấu hình trên Config Server

`SPRING_CLOUD_CONFIG_NAME` tương đương `spring.cloud.config.name` và chọn phần `{application}` trong URL `/{application}/{profile}/{label}`. Cấu hình trên gọi `/config/fin-knowledge/default/main` trước, rồi gọi `/config/fin-knowledge/prod,postgres/main`. [Tài liệu Spring Cloud Config Client](https://docs.spring.io/spring-cloud-config/reference/client.html#_locating_remote_configuration_resources)

Thứ tự ưu tiên là option `name` trong `SpringCloudConfigModule.forRoot({ name: 'fin-knowledge' })`, rồi `SPRING_CLOUD_CONFIG_NAME`, cuối cùng là `SPRING_APPLICATION_NAME`. Đặt ít nhất một trong ba khi bật tải remote.

Để tải cấu hình riêng và một bộ cấu hình dùng chung, đặt `SPRING_CLOUD_CONFIG_NAME=fin-knowledge,shared-db`. Nest gửi cả hai tên trong cùng một request cho mỗi pha profile, ví dụ `/config/fin-knowledge,shared-db/prod,postgres/main`. Nếu cả hai bộ cấu hình cùng định nghĩa một key trong một pha, Config Server ưu tiên tên đứng sau. Trong ví dụ này, `shared-db` đứng sau `fin-knowledge`. [Chia sẻ cấu hình giữa các ứng dụng](https://docs.spring.io/spring-cloud-config/reference/client.html#_sharing_configuration_across_applications)

### Bật tải cấu hình và đăng ký module

| Cấu hình import | Hành vi |
| --- | --- |
| Thiếu hoặc rỗng `SPRING_CONFIG_IMPORT` | Env view: đọc `process.env` hiện tại theo tên biến của Spring, ví dụ `database.host` đọc `DATABASE_HOST`. Bỏ qua HTTP, options factory, `requiredKeys` và `validate`. `metadata().status` là `disabled` |
| `configserver:https://…` | Tải lúc startup. App dừng nếu remote không khả dụng hoặc cấu hình không hợp lệ |
| `optional:configserver:https://…` | Có thể dùng `defaults`, `overrides` và env khi remote không khả dụng hoặc thiếu label. Lỗi xác thực, chứng thư TLS, response sai cấu trúc và thiếu key bắt buộc vẫn dừng startup |
| `configserver:` | Lấy URI từ option `uris` hoặc `SPRING_CLOUD_CONFIG_URI`. Mặc định là `http://localhost:8888` |

Module đọc `SPRING_CONFIG_IMPORT` khi provider `SpringCloudConfigService` được tạo, sau khi Nest đã xử lý mọi module trong `imports`. Vì vậy biến nạp từ `.env` qua `ConfigModule.forRoot()` luôn được thấy, không phụ thuộc thứ tự khai báo hay phiên bản `@nestjs/config`.

Đăng ký module trong `AppModule` và inject `SpringCloudConfigService` vào provider cần đọc cấu hình. Nếu đã có HTTP logging, bổ sung module cấu hình vào cùng danh sách `imports`. Với feature module riêng, khai báo `const remote = SpringCloudConfigModule.forRoot(...)` ở một file dùng chung rồi import cùng instance `remote` ở các nơi cần service. Khi dùng `@nestjs/config`, đăng ký bằng `forSource()` như mục [Dùng cùng @nestjs/config](#dùng-cùng-nestjsconfig) để hai bên đọc cùng một lần tải.

```ts
import { Injectable, Module } from '@nestjs/common';
import {
  SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib';

@Injectable()
export class DatabaseSettings {
  constructor(private readonly config: SpringCloudConfigService) {}

  get host() {
    const host = this.config.require('database.host');
    if (typeof host !== 'string' || !host.trim()) {
      throw new Error('database.host phải là chuỗi có giá trị');
    }
    return host;
  }
}

@Module({
  imports: [SpringCloudConfigModule.forRoot({
    requiredKeys: ['database.host'],
  })],
  providers: [DatabaseSettings],
})
export class AppModule {}
```

`DatabaseSettings.host` đọc `db.prod.example.test` với cấu hình mẫu. Để kiểm tra ứng dụng đã lấy cấu hình từ đâu, gọi `metadata()` trong provider. Kết quả khi tải remote có `status: 'remote'`, `name: 'fin-knowledge'`, `profiles: ['prod', 'postgres']` và `label: 'main'`. Khi dùng fallback có `status: 'local-only'`. Khi tắt tải có `status: 'disabled'`.

`get(key)` trả giá trị hoặc `undefined`. `require(key)` báo lỗi nếu thiếu. Key được tra theo [thứ tự ưu tiên](#thứ-tự-ưu-tiên-và-biến-môi-trường) dưới đây, trong đó biến môi trường đứng trên Config Server. Ở các nguồn remote, key phải đúng tên: `get('database.maxSize')` không đọc `database.max-size`. Dùng [`bind`](#khai-báo-kiểu-cấu-hình) khi cần ghép tên nới lỏng và chuyển kiểu như `@ConfigurationProperties`. Dữ liệu remote giữ kiểu JSON, ví dụ `get('database.port')` trả số `5432`. Giá trị từ env luôn là chuỗi.

Client tải profile `default` trước rồi tải profile hoạt động nếu cần. Nếu cả hai phản hồi có `version` và hai giá trị khác nhau, client tải lại cả hai pha theo thiết lập `retry` trong giới hạn `deadlineMs`. Khi hết lượt thử, client dừng startup với mã `response` và `reason: 'version-mismatch'`, kể cả trong chế độ `optional`. Không bật `retry` thì client dừng ngay ở lần lệch đầu tiên. Khởi động lại process để tải snapshot mới.

Placeholder dạng `${database.port:5432}` được xử lý khi đọc, theo cùng thứ tự ưu tiên với `get()`. `${pool.size}` lấy `POOL_SIZE` nếu môi trường có biến này, kể cả khi remote có `pool.size`, giống Java. Giá trị sau dấu `:` chỉ dùng khi không nguồn nào có key. Tránh đặt tên placeholder trùng biến hệ thống: `${path:api}` nhận giá trị của `PATH`, giống service Java đọc cùng cấu hình. Placeholder không phân giải được làm `get()` và `require()` báo lỗi `placeholder` với `reason: 'unresolved'` và `key` là tên placeholder.

### Thứ tự ưu tiên và biến môi trường

Thứ tự từ cao xuống thấp giống Spring Boot, nên service Nest và service Java dùng chung Config Server và cùng env đọc cùng giá trị.

| Thứ tự | Nguồn | Tương ứng bên Java |
| --- | --- | --- |
| 1 | `overrides` trong options | Command-line args, system properties |
| 2 | Biến môi trường | `systemEnvironment` |
| 3 | Remote theo profile hoạt động, giữ thứ tự Config Server trả về | Config Data từ `configserver:` có profile |
| 4 | Remote profile `default` | Config Data từ `configserver:` không profile |
| 5 | `defaults` trong options | `SpringApplication.setDefaultProperties` |

Một key được tra trong env theo tên chính xác trước, rồi theo tên Spring suy ra: `.` và `-` đổi thành `_`, chữ hoa, và dạng bỏ `-`. Ví dụ `database.max-size` đọc `DATABASE_MAX_SIZE` hoặc `DATABASE_MAXSIZE`. Chỉ số danh sách `database.replicas[0]` đọc `DATABASE_REPLICAS_0` hoặc `DATABASE_REPLICAS_0_`. Snapshot remote giữ env tại lúc tải, nên đổi `process.env` sau đó không đổi giá trị. Env view đọc `process.env` tại lúc gọi.

Các cờ `allow-override`, `override-none`, `override-system-properties` trên remote không đổi thứ tự này, giống Spring Boot với `spring.config.import=configserver:`. Muốn ép một giá trị thắng env thì đặt trong `overrides` của options.

Lưu ý khi triển khai:

- **Giá trị env là chuỗi.** `get('pool.size')` trả số `8` khi lấy từ remote nhưng trả chuỗi `"99"` khi môi trường có `POOL_SIZE=99`. Dùng `bind` để luôn nhận số, hoặc tự chuyển kiểu sau `get()`.
- **Biến trùng tên ngoài ý muốn.** Biến có sẵn như `PATH`, `HOME`, `PORT` ghi đè key `path`, `home`, `port`. Kubernetes tự thêm biến service link cho mỗi Service trong namespace: Service `database` tạo `DATABASE_PORT=tcp://10.0.0.12:5432`, ghi đè `database.port` và làm `bind` báo `bind-type`. Service Java trong cùng pod gặp đúng lỗi này. Đặt `enableServiceLinks: false` trong Pod spec và tránh key một segment trùng biến hệ thống.
- **Override của Config Server.** Với `spring.cloud.config.server.overrides`, Config Server trả nguồn override ở đầu cả hai pha. Client Java chỉ giữ nguồn này ở vị trí của pha `default`, nên khi tải hai pha, override xếp dưới các file chỉ có ở profile hoạt động. Nest làm giống vậy. Khi chỉ tải profile `default`, override đứng đầu nhóm remote. Env vẫn thắng override trong cả hai trường hợp.

### Dùng cùng @nestjs/config

Dùng khi ứng dụng đã đọc cấu hình qua `ConfigService` hoặc `@Inject(config.KEY)` của `@nestjs/config`. Thư viện không phụ thuộc `@nestjs/config`, ứng dụng tự cài bản 4.x hoặc 12.x.

```sh
npm install @nestjs/config
```

Tạo một source dùng chung cho mọi namespace. Mỗi factory của `registerAs` lấy một phần của cùng snapshot, nên Config Server chỉ nhận một lần tải cho mỗi pha profile dù có nhiều namespace. Schema `databaseSchema` được khai báo ở [Khai báo kiểu cấu hình](#khai-báo-kiểu-cấu-hình).

```ts
// config/spring.ts
import { registerAs } from '@nestjs/config';
import { createSpringCloudConfigSource } from '@internal/nestjs-common-lib';
import { databaseSchema } from './database.schema';

export const spring = createSpringCloudConfigSource({
  requiredKeys: ['database.host'],
});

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
import { LoggingModule, SpringCloudConfigModule } from '@internal/nestjs-common-lib';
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
    SpringCloudConfigModule.forSource(spring),
    LoggingModule.forRootAsync(loggingConfig.asProvider()),
  ],
  providers: [DatabaseSettings],
})
export class AppModule {}
```

Bootstrap giữ như mục 2 với `FastifyAdapter`.

```ts
// main.ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
  );
  installHttpLogging(app);
  await app.listen(3000, '127.0.0.1');
}

void bootstrap();
```

Với cấu hình mẫu ở đầu mục 3:

- `DatabaseSettings.database` có kiểu `DatabaseConfig` và nhận `{ host: 'db.prod.example.test', port: 5432, maxSize: 20, ssl: true, mode: 'primary', replicas: [], labels: {}, pool: { min: 0 } }`.
- `ConfigService.get('database.maxSize')` trả số `20`. `ConfigService.get('observability.service-name')` trả `'fin-knowledge'`.
- Access log và log ứng dụng có `service` là `fin-knowledge`, lấy từ `loggingConfig`.
- `SpringCloudConfigService` inject ở provider khác đọc cùng snapshot với các namespace.

| Factory | Kết quả |
| --- | --- |
| `spring.bind(prefix, schema)` | Object có kiểu theo schema, ghép tên nới lỏng và chuyển kiểu như `@ConfigurationProperties`. Cách khuyến nghị |
| `spring.namespace(prefix)` | Object gom mọi key dưới prefix, không chuyển kiểu, tên key giữ nguyên (`service-name`). Truyền `{ keys: 'camelCase' }` để đổi thành `serviceName` |
| `spring.map(fn)` | Kết quả của `fn(snapshot)`, dùng khi cần tự dựng object |

Lưu ý:

- **`namespace()` giống Spring bind `Map<String, Object>`.** Object có thể chứa cả `max-size` lẫn `maxSize` nếu nguồn có cả hai tên, thêm `max: { size: '9' }` từ biến `X_MAX_SIZE`, và phần tử danh sách có chỉ số được trộn giữa các nguồn. Khi một nguồn có cả `a` và `a.b`, `a` thắng. Dùng `bind` khi cần object gọn và danh sách lấy nguyên từ một nguồn.
- **Object đã đóng băng.** `ConfigService.set('database.host', ...)` không đổi được giá trị trong namespace.
- **Options cần tính lúc chạy.** Truyền hàm: `createSpringCloudConfigSource(() => ({ headers: { Authorization: 'Bearer ' + readToken() } }))`. Hàm chỉ được gọi khi có `SPRING_CONFIG_IMPORT`. Options cần DI thì dùng `SpringCloudConfigModule.forRootAsync()` và đọc cấu hình qua `SpringCloudConfigService`.
- **Source dùng chung trong process.** Source khai báo ở module scope trả cùng snapshot cho mọi app trong cùng process, kể cả các test e2e. Tạo source trong một hàm khi mỗi test cần options khác nhau. Lần tải lỗi không được giữ lại, nên lần bootstrap sau tải lại.
- **Khởi động lỗi.** Thiếu `requiredKeys`, field bắt buộc của schema, hoặc giá trị sai kiểu làm bootstrap dừng với `SpringCloudConfigError`, ví dụ `Spring Cloud Config: validation [bind-type, key "database.port"]`.

### Khai báo kiểu cấu hình

Interface TypeScript không tồn tại lúc chạy, nên thư viện cung cấp bộ dựng schema `cfg`. Có hai cách khai báo, kết quả lúc chạy như nhau.

Cách 1: interface là nguồn kiểu. `ConfigSchema<DatabaseConfig>` báo lỗi biên dịch khi schema thiếu field, thừa field, sai loại node, `default` sai kiểu, hoặc field bắt buộc lại khai báo `optional: true`. Field tùy chọn như `timeoutMs?` cần `optional: true` hoặc `default`.

```ts
// config/database.schema.ts
import { cfg, type ConfigSchema } from '@internal/nestjs-common-lib';

export interface DatabaseConfig {
  host: string;
  port: number;
  maxSize: number;
  ssl: boolean;
  mode: 'primary' | 'replica';
  replicas: string[];
  labels: Record<string, string>;
  pool: { min: number };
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
  pool: cfg.object({ min: cfg.integer({ default: 0 }) }),
  timeoutMs: cfg.integer({ optional: true }),
});
```

Cách 2: schema là nơi khai báo duy nhất, kiểu được suy ra bằng `InferConfig`. Thêm field vào schema thì kiểu cập nhật theo. Khi chỉ inject qua `ConfigType<typeof cacheConfig>` thì không cần `InferConfig`.

```ts
import { cfg, type InferConfig } from '@internal/nestjs-common-lib';

export const cacheSchema = cfg.object({
  host: cfg.string(),
  ttlSeconds: cfg.integer({ default: 60 }),
  prefix: cfg.string({ optional: true }),
});

export type CacheConfig = InferConfig<typeof cacheSchema>;
// { host: string; ttlSeconds: number; prefix?: string }
```

| Builder | Kiểu TypeScript | Tùy chọn |
| --- | --- | --- |
| `cfg.string()` | `string` | `default`, `optional`, `nonEmpty` (chuỗi chỉ có khoảng trắng coi như chưa đặt) |
| `cfg.integer()`, `cfg.number()` | `number` | `default`, `optional`, `min`, `max` |
| `cfg.boolean()` | `boolean` | `default`, `optional` |
| `cfg.enumOf(values)` | Union các literal trong `values` | `default`, `optional` |
| `cfg.list(item)` | `T[]` | `default`, `optional` |
| `cfg.record(item)` | `Record<string, T>` | `default`, `optional` |
| `cfg.object(shape)` | Object lồng nhau | `optional` |

Field thiếu giá trị nhận `default`, bị bỏ khỏi object nếu `optional`, hoặc báo `bind-missing`. Field có `default` luôn có giá trị nên không mang dấu `?` trong kiểu.

**Ghép tên.** Field camelCase được tìm theo tên kebab như Spring: `maxSize` dưới prefix `database` khớp `database.max-size`, `database.maxSize`, `database.max_size` và `database.maxsize`. Giá trị lấy từ nguồn ưu tiên cao nhất có một trong các tên này. Ở env, field này đọc `DATABASE_MAX_SIZE` hoặc `DATABASE_MAXSIZE`, nên cùng schema chạy được với `.env` local và với Config Server. Prefix cũng so theo tên nới lỏng. Key dưới prefix không thuộc schema bị bỏ qua.

**Chuyển kiểu.** Kết quả đã được đối chiếu với `@ConfigurationProperties` của Spring Boot 3.5 trên cùng dữ liệu.

| Node | Giá trị nhận | Ghi chú |
| --- | --- | --- |
| `string` | Chuỗi. Số và boolean JSON được đổi bằng `String()` | Object hoặc mảng báo `bind-type` |
| `integer` | Số nguyên JSON, hoặc chuỗi số nguyên sau khi trim | `"5432"` → `5432`. `"12.5"`, `"0x10"`, `"1e3"`, chuỗi chỉ có khoảng trắng báo `bind-type` |
| `number` | Số hữu hạn JSON, hoặc chuỗi thập phân, có thể có số mũ | `"Infinity"`, `"NaN"` báo `bind-type` |
| `boolean` | Boolean JSON. Chuỗi không phân biệt hoa thường `true`/`on`/`yes`/`1` và `false`/`off`/`no`/`0` | `"maybe"` báo `bind-type` |
| `enumOf` | Chuỗi so với từng literal, bỏ qua hoa thường, `-` và `_` | `REPLICA` trả `'replica'` |
| `list` | Key có chỉ số (`replicas[0]`), mảng JSON, hoặc chuỗi CSV. Ở env: `DATABASE_REPLICAS_0` hoặc CSV `DATABASE_REPLICAS` | Danh sách lấy nguyên từ một nguồn, env có danh sách thì thay nguyên danh sách remote. Phần tử CSV được trim, phần tử rỗng vẫn giữ (`"a,,b"` → `['a', '', 'b']`). Chuỗi rỗng là danh sách rỗng. Chỉ số phải liên tục từ 0 |
| `record` | Các key con, ví dụ `labels.team`. Ở env: biến bắt đầu bằng `DATABASE_LABELS_`, tên key viết thường | Gộp entry từ mọi nguồn theo thứ tự ưu tiên |
| `object` | Các field con theo schema | Object `optional` không có key nào được bỏ khỏi kết quả |

Chuỗi rỗng ở node khác `string` và `list` nghĩa là field chưa đặt, nên áp dụng `default` mà không đọc tiếp nguồn thấp hơn, giống Spring.

Kết quả là object thường, đóng băng sâu, chỉ có field trong schema. `get('database.replicas[1]')` vẫn đọc theo key phẳng như `Environment.getProperty()` của Java, nên có thể khác `bind` khi danh sách có độ dài khác nhau giữa các nguồn.

| `reason` với mã `validation` | Nguyên nhân |
| --- | --- |
| `bind-type` | Giá trị không chuyển được sang kiểu của node, hoặc ngoài `min`/`max` |
| `bind-missing` | Thiếu field bắt buộc, hoặc phần tử danh sách không có giá trị |
| `bind-schema` | Schema sai cấu trúc khi gọi từ JavaScript, hoặc `default` không hợp lệ |
| `namespace-key` | Key dưới prefix sai cấu trúc, chỉ số danh sách không liên tục, hoặc segment `__proto__`/`constructor`/`prototype` |
| `namespace-unsupported` | Gọi `bind`/`namespace` trên snapshot tự dựng, không do thư viện tải |

`key` trong lỗi là đường dẫn đầy đủ, ví dụ `database.max-size`. Message không chứa giá trị cấu hình.

Không dùng `@nestjs/config` thì gọi `bindConfig(config, 'database', databaseSchema)` với `config` là `SpringCloudConfigService` hoặc snapshot từ `loadSpringCloudConfig()`.

### Chạy local bằng env hoặc cấu hình dự phòng

Khi phát triển local, bỏ `SPRING_CONFIG_IMPORT` và đặt giá trị trong `.env`.

```dotenv
DATABASE_HOST=127.0.0.1
DATABASE_MAX_SIZE=5
```

Cùng mã ở trên chạy không cần sửa và không gửi request nào. `databaseConfig` nhận `host = '127.0.0.1'` và `maxSize = 5`. `SpringCloudConfigService.get('database.host')` trả `'127.0.0.1'`. Khi triển khai có Config Server, biến môi trường trùng tên vẫn thắng giá trị remote như ở mục thứ tự ưu tiên.

`forRootAsync()` không gọi `useFactory` khi thiếu `SPRING_CONFIG_IMPORT`. Module trong `imports` và provider trong `inject` của nó vẫn được Nest tạo như mọi provider khác, kể cả `onModuleInit`. Nếu chúng kết nối hệ thống ngoài lúc khởi tạo, ví dụ client Vault, local cần cấu hình cho kết nối đó hoặc không đăng ký chúng.

Khi vẫn muốn kết nối Config Server ở local nhưng cho phép dùng giá trị dự phòng nếu server không khả dụng, đặt `SPRING_CONFIG_IMPORT=optional:configserver:http://127.0.0.1:8888`. Giữ cấu hình tên ứng dụng và truyền options dưới đây cho `forRoot(...)` hoặc `createSpringCloudConfigSource(...)`.

```ts
import { SpringCloudConfigModule } from '@internal/nestjs-common-lib';

export const remote = SpringCloudConfigModule.forRoot({
  defaults: { 'database.host': '127.0.0.1' },
  requiredKeys: ['database.host'],
  retry: { maxAttempts: 2, initialDelayMs: 250 },
});
```

Nếu server truy cập được, `database.host` từ remote được ưu tiên hơn `defaults`. Khi dùng địa chỉ dự phòng, `metadata().status` là `local-only`. Dùng `overrides` thay cho `defaults` khi cần ép một giá trị local thắng cả remote lẫn env.

### Kết nối Config Server có xác thực hoặc nhiều replica

| Tình huống | Cấu hình trong ứng dụng |
| --- | --- |
| Basic Auth | Cấp `SPRING_CLOUD_CONFIG_USERNAME` và `SPRING_CLOUD_CONFIG_PASSWORD` qua secret của môi trường |
| Bearer token | Truyền `headers: { Authorization: 'Bearer ' + token }` trong options, với `token` lấy từ secret local |
| Config Server yêu cầu `X-Config-Token` | Cấp `SPRING_CLOUD_CONFIG_TOKEN` |
| HTTPS dùng CA nội bộ | Đặt `NODE_EXTRA_CA_CERTS` trỏ tới tệp PEM trước khi chạy Node |
| Hai replica | Đặt `SPRING_CONFIG_IMPORT=configserver:` và `SPRING_CLOUD_CONFIG_URI=https://config-a.example.test,https://config-b.example.test` |
| Label dự phòng | Đặt ví dụ `SPRING_CLOUD_CONFIG_LABEL=release/2026,main`. Khi server trả 404 cho label đầu, client thử label tiếp theo |
| Ghi đè danh sách profile | Đặt `SPRING_CLOUD_CONFIG_PROFILE=prod,postgres` để ưu tiên hơn `SPRING_PROFILES_ACTIVE` |
| Thử lại khi gặp lỗi tạm thời | Đặt `retry: true` hoặc truyền object như ví dụ trên. Mặc định timeout mỗi request là 5 giây, với ngân sách 30 giây cho cả lần tải |

Khi tùy chọn kết nối lấy từ một provider local, dùng `SpringCloudConfigModule.forRootAsync({ imports, inject, useFactory })` để chọn URI, secret hoặc thiết lập retry. `useFactory` chỉ chạy khi có `SPRING_CONFIG_IMPORT`. Không cần DI thì truyền hàm cho `forRoot()` hoặc `createSpringCloudConfigSource()`.

Dùng `onDiagnostic` để nhận mã lỗi khi tải hoặc kiểm tra phản hồi từ Config Server. Sự kiện có thêm `reason` khi client biết nguyên nhân cụ thể, ví dụ `version-mismatch` hoặc `invalid-json`. Client tiếp tục xử lý retry hoặc fallback theo cấu hình kể cả khi callback ném lỗi hoặc trả Promise bị reject.

`SpringCloudConfigError` có `code` và `reason` ổn định, không chứa secret. Message có dạng `Spring Cloud Config: options [insecure-transport]`. Lỗi `missing-key`, `placeholder` và `validation` khi bind có thêm `key`. Các `reason` của `validation` khi bind nằm ở [Khai báo kiểu cấu hình](#khai-báo-kiểu-cấu-hình).

| `reason` với mã `options` | Nguyên nhân |
| --- | --- |
| `missing-name`, `invalid-name` | Thiếu tên ứng dụng khi bật tải remote, hoặc tên chứa ký tự không hợp lệ |
| `invalid-profile`, `invalid-label` | Profile hoặc label rỗng, là `.`/`..`, hoặc chứa ký tự không hợp lệ |
| `invalid-enabled`, `invalid-import` | `SPRING_CLOUD_CONFIG_ENABLED` khác `true`/`false`, hoặc `SPRING_CONFIG_IMPORT` không phải một `configserver:` |
| `invalid-uri`, `uri-credentials` | URI không phải HTTP(S) hợp lệ, hoặc chứa username/password |
| `header-conflict`, `invalid-header` | Header trùng header thư viện đặt (không phân biệt hoa thường, gồm `Accept`, `Authorization` khi có Basic Auth, `X-Config-Token`), hoặc header sai cú pháp |
| `invalid-credentials`, `insecure-transport` | Basic Auth thiếu thành phần, hoặc gửi credential qua `http:` tới host không phải loopback |
| `invalid-timeout`, `invalid-deadline`, `invalid-retry` | Giá trị thời gian hoặc retry ngoài khoảng cho phép |

### Cấp cấu hình cho logging qua DI

Dùng khi các service lấy tên hiển thị trong log từ cùng Config Server. Thay khai báo `LoggingModule.forRoot(...)` bằng `logging` dưới đây, thêm `remote` vào `AppModule.imports` và gọi `installHttpLogging(app)` ở bootstrap như mục 2.

```ts
import { Module } from '@nestjs/common';
import {
  LoggingModule, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib';

const remote = SpringCloudConfigModule.forRoot();
const logging = LoggingModule.forRootAsync({
  imports: [remote],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService) => {
    const name = config.get('observability.service-name');
    return {
      serviceName: typeof name === 'string' && name.trim()
        ? name
        : process.env.SERVICE_NAME || 'fin-knowledge',
      format: 'text',
    };
  },
});

@Module({ imports: [remote, logging] })
export class AppModule {}
```

Khi gửi request thử ở mục 2, tên lấy từ `observability.service-name` xuất hiện trong phần `[service]` của dòng text. Dùng cùng cách inject cho factory của database hoặc module nghiệp vụ. Khi ứng dụng dùng `@nestjs/config`, có thể thay bằng `LoggingModule.forRootAsync(loggingConfig.asProvider())` như mục [Dùng cùng @nestjs/config](#dùng-cùng-nestjsconfig).

### Đọc cấu hình trước khi tạo ứng dụng

Dùng loader độc lập khi viết CLI, worker hoặc cần cấu hình trước `NestFactory.create()`. Ví dụ nạp snapshot trong bootstrap và cung cấp lại cho các provider Nest bằng `forSnapshot()`.

```ts
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadSpringCloudConfig, SpringCloudConfigModule } from '@internal/nestjs-common-lib';

async function main() {
  const snapshot = await loadSpringCloudConfig();
  console.log(snapshot.metadata().status);

  @Module({ imports: [SpringCloudConfigModule.forSnapshot(snapshot)] })
  class WorkerModule {}

  const app = await NestFactory.createApplicationContext(WorkerModule);
  try {
    // Thực thi job bằng provider của WorkerModule.
  } finally {
    await app.close();
  }
}

void main();
```

Với CLI chỉ cần đọc cấu hình, dùng trực tiếp `snapshot.get(key)` và `snapshot.require(key)`, hoặc `bindConfig(snapshot, 'database', databaseSchema)` để nhận object có kiểu. Các provider dùng `forSnapshot(snapshot)` đọc cùng snapshot đã tải.

## 4. Nhận diện địa chỉ blockchain

Thư viện kiểm tra định dạng và checksum theo từng loại địa chỉ ngay trong ứng dụng. Hàm chạy đồng bộ và dùng trực tiếp sau khi cài package. Với địa chỉ EVM, ứng dụng lấy mạng nhận từ lựa chọn của người dùng hoặc cấu hình của service.

| Mạng hoặc họ định dạng | `target` | Địa chỉ được chấp nhận |
| --- | --- | --- |
| Bitcoin mainnet | `bitcoin` | P2PKH, P2SH, P2WPKH, P2WSH và P2TR (Taproot) |
| EVM | `evm`, `ethereum`, `bsc`, `arbitrum`, `base`, `optimism`, `polygon`, `avalanche-c-chain`, `robinhood-chain` | `0x` và 40 ký tự hex. Dạng trộn hoa thường phải đúng EIP-55 |
| Solana | `solana` | Base58 giải mã thành 32 byte, gồm cả public key và PDA |
| TRON | `tron` | Base58Check bắt đầu bằng `T`, hoặc 42 ký tự hex bắt đầu bằng `41` |

Tên mạng EVM tương ứng với Ethereum, BNB Smart Chain, Arbitrum One, Base, OP Mainnet, Polygon PoS, Avalanche C-Chain và Robinhood Chain. Cả tám mạng dùng chung quy tắc địa chỉ. Kết quả kiểm tra mô tả định dạng, còn quyền sở hữu và trạng thái tài khoản cần xác minh riêng.

### Kiểm tra địa chỉ khi chạy job

Dùng `detectBlockchainAddress` nếu job cần lưu loại địa chỉ hoặc địa chỉ chuẩn hóa. Dùng `isBlockchainAddress` với `target` khi đã biết mạng nhận.

```ts
import { detectBlockchainAddress, isBlockchainAddress } from '@internal/nestjs-common-lib';

const address = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';
console.log(isBlockchainAddress(address, 'polygon')); // true
console.log(isBlockchainAddress(address, 'tron')); // false
console.log(detectBlockchainAddress(address));
// { valid: true, family: 'evm', canonicalAddress: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }

console.log(detectBlockchainAddress('418840E6C55B9ADA326D211D818C34A994AECED808'));
// { valid: true, family: 'tron', format: 'hex', canonicalAddress: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' }

console.log(detectBlockchainAddress('0x1234')); // { valid: false }
```

Khi bỏ qua `target`, hàm kiểm tra lần lượt Bitcoin, EVM, TRON và Solana. Kết quả Bitcoin có `network: 'mainnet'` và loại địa chỉ trong `type`. `canonicalAddress` của EVM dùng EIP-55, của TRON dùng Base58Check và của Solana giữ nguyên cách viết Base58. Truyền nguyên chuỗi địa chỉ. Khoảng trắng hoặc ký tự xuống dòng làm kết quả kiểm tra thành `false`.

### Kiểm tra địa chỉ qua HTTP trên Fastify

Import `BlockchainAddressModule` trong module chứa controller rồi inject `BlockchainAddressService`. Ví dụ dưới đây dùng một endpoint dành cho form nhập địa chỉ BNB Smart Chain.

```ts
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { BlockchainAddressModule, BlockchainAddressService } from '@internal/nestjs-common-lib';

@Controller('addresses')
class AddressController {
  constructor(private readonly addresses: BlockchainAddressService) {}

  @Post('bsc')
  check(@Body() body?: { address?: unknown }) {
    return { valid: this.addresses.isValid(body?.address, 'bsc') };
  }
}

@Module({ imports: [BlockchainAddressModule], controllers: [AddressController] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  await app.listen(3000);
}

void bootstrap();
```

```sh
curl -X POST http://localhost:3000/addresses/bsc \
  -H 'Content-Type: application/json' \
  -d '{"address":"0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"}'
# {"valid":true}
```

Gửi địa chỉ TRON vào cùng endpoint sẽ nhận `{"valid":false}`. Dùng `addresses.detect(value)` khi controller cần trả cả thông tin định dạng như ví dụ job.
