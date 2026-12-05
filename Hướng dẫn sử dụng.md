# Hướng dẫn sử dụng NestJS Lib

Package `@internal/nestjs-aop-log` cung cấp logging HTTP, logger ứng dụng và Spring Cloud Config Client cho NestJS 11 trên Node.js 22 trở lên. Có thể đăng ký từng module theo nhu cầu của ứng dụng. Logging HTTP hỗ trợ Express và Fastify.

## 1. Cài đặt vào ứng dụng NestJS

Chạy trong repo thư viện để tạo gói cài đặt.

```sh
npm ci
npm run build
npm pack --pack-destination /tmp
```

Sau đó chạy trong repo ứng dụng. Dùng đúng tên file mà `npm pack` in ra nếu phiên bản đã thay đổi.

```sh
npm install /tmp/internal-nestjs-aop-log-0.1.0.tgz
```

Nếu tổ chức đã phát hành package lên Nexus, cấu hình npm dùng registry group của tổ chức rồi chạy `npm install @internal/nestjs-aop-log`. [Cấu hình Nexus](README.md#nexus)

## 2. Ghi log HTTP tự động

Đăng ký `AopLogModule` một lần trong `app.module.ts`. Chọn `format: 'text'` cho access log dạng văn bản hoặc `format: 'json'` cho JSON từng dòng. Mặc định là JSON.

```ts
import { Module } from '@nestjs/common';
import { AopLogModule } from '@internal/nestjs-aop-log';

@Module({
  imports: [AopLogModule.forRoot({
    serviceName: 'fin-knowledge',
    format: 'text',
    excludePaths: ['/health', '/metrics'],
    slowThresholdMs: 1000,
  })],
})
export class AppModule {}
```

Trong `main.ts`, gọi `installAopLog(app)` trước `app.init()` hoặc `app.listen()`.

```ts
import { NestFactory } from '@nestjs/core';
import { installAopLog } from '@internal/nestjs-aop-log';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  installAopLog(app);
  await app.listen(3000);
}

void bootstrap();
```

Nếu app dùng Fastify, tạo app bằng `NestFactory.create(AppModule, new FastifyAdapter())` với `FastifyAdapter` từ `@nestjs/platform-fastify`. Có thể gọi `app.get(HttpLogLifecycle).install(app)` để cài cùng HTTP hook. Dùng `AopLogModule.forRootAsync({ imports, inject, useFactory })` khi tùy chọn logging lấy từ DI.

Thử bằng `curl -i http://localhost:3000/`. Header phản hồi `x-request-id` chứa ID dùng để đối chiếu với stdout. Endpoint trả 404 vẫn có access log.

| Tùy chọn | Mặc định và tác dụng |
| --- | --- |
| `serviceName` | Bắt buộc. Tên ứng dụng xuất hiện trong log |
| `format` | `json` ghi mỗi bản ghi một dòng JSON. `text` ghi access log dạng văn bản |
| `logRequestStart`, `logRequestEnd` | JSON bật cả hai. Text mặc định chỉ bật log lúc kết thúc |
| `excludePaths` | Bỏ log HTTP tự động cho đường dẫn khớp chính xác. Request vẫn có ID |
| `slowThresholdMs` | 1.000 ms. Từ ngưỡng này trở lên, response thành công ghi mức `warn` |
| `trustIncomingRequestId` | Mặc định lib tạo ID mới. Chỉ bật khi proxy tin cậy cấp `x-request-id` hợp lệ |
| `loggerName`, `resolvePrincipal` | Tên logger và cách lấy danh tính, giải thích bên dưới |
| `writer` | Hàm `write(record)` đồng bộ nhận bản ghi có cấu trúc. Khi cấu hình, writer nhận log thay cho stdout mặc định |

JSON dùng các sự kiện `http.request.started` và `http.request.completed`. Bản ghi kết thúc chứa method, path, thời gian xử lý, kết quả, HTTP status nếu đã gửi headers và tên controller/handler khi có. Log HTTP tự động bỏ body, query string, headers, nội dung lỗi và stack trace. Giá trị thật trong path vẫn xuất hiện.

```json
{"method":"GET","path":"/finance/trend-industry","statusCode":200,"durationMs":125.4,"slow":false,"outcome":"success","controller":"FinanceController","handler":"trendIndustry","level":"info","event":"http.request.completed","timestamp":"2026-12-04T09:01:24.082Z","service":"fin-knowledge","requestId":"05221353-9fd2-4949-9a24-29e6b8055999"}
```

Text dùng thứ tự `[status][user(id)][METHOD path][duration]`. Phần `[req:…]` chứa request ID. Tên logger mặc định là `HttpLogLifecycle`.

```text
2026-12-04T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][anonymous(-1)][GET /finance/trend-industry][125ms]
```

Lỗi 4xx, request chậm và client ngắt kết nối ghi `warn`. Lỗi 5xx đã hoàn tất ghi `error`. Text hiển thị `[ABORTED]` nếu client ngắt trước khi headers được gửi. Nếu đã gửi headers, dòng log giữ status thực và thêm `[aborted]`. Với SSE, log kết thúc xuất hiện khi stream đóng hoặc client ngắt.

### Danh tính và logger của ứng dụng

Thêm tùy chọn sau vào `AopLogModule.forRoot()` nếu auth guard hoặc middleware đã gán `request.user`. Chọn trường danh tính phù hợp với dữ liệu được phép ghi log.

```ts
resolvePrincipal(request: unknown) {
  const { user } = request as { user?: { name: string; id: string | number } };
  return user && { name: user.name, id: user.id };
}
```

Resolver đồng bộ chạy khi request kết thúc. Text hiển thị `anonymous(-1)` khi thiếu danh tính hợp lệ. Nếu có danh tính, JSON và writer tùy chỉnh nhận `principal: { name, id }` trong bản ghi kết thúc.

Inject `AopLogger` vào provider để gọi `info`, `warn`, `error` hoặc `debug` với message và fields. Các log này tự dùng cùng request ID trong ngữ cảnh HTTP. Dùng `TraceContextService.getRequestId()` khi cần lấy ID để đối chiếu hoặc truyền sang hệ thống khác.

```ts
import { Injectable } from '@nestjs/common';
import { AopLogger, TraceContextService } from '@internal/nestjs-aop-log';

@Injectable()
export class FinanceService {
  constructor(
    private readonly logger: AopLogger,
    private readonly context: TraceContextService,
  ) {}

  loadTrend() {
    this.logger.info('Loading industry trend', { source: 'finance' });
    return { requestId: this.context.getRequestId() };
  }
}
```

## 3. Đọc cấu hình từ Spring Cloud Config Server

Dùng cùng Config Server với service Java. Nạp các biến env trước khi Nest khởi tạo. Nếu ứng dụng dùng file `.env`, có thể chạy `node --env-file=.env dist/main.js` sau khi build app.

```dotenv
SPRING_APPLICATION_NAME=fin-knowledge
SPRING_PROFILES_ACTIVE=prod,postgres
SPRING_CONFIG_IMPORT=configserver:https://config.example.test/config
SPRING_CLOUD_CONFIG_LABEL=main
```

| Cấu hình import | Hành vi |
| --- | --- |
| Thiếu hoặc rỗng `SPRING_CONFIG_IMPORT` | Ứng dụng dùng cơ chế env hiện có. `SpringCloudConfigService` đọc trực tiếp `process.env[key]` nếu được gọi. Module bỏ qua HTTP, async options factory và validation remote |
| `configserver:https://…` | Tải lúc startup. App dừng nếu remote không khả dụng hoặc cấu hình không hợp lệ |
| `optional:configserver:https://…` | Có thể dùng `defaults` và `overrides` khi remote không khả dụng hoặc thiếu label. Lỗi xác thực, chứng thư TLS, response sai cấu trúc và thiếu key bắt buộc vẫn dừng startup |
| `configserver:` | Lấy URI từ option `uris` hoặc `SPRING_CLOUD_CONFIG_URI`. Mặc định là `http://localhost:8888` |

Đăng ký module và inject service vào các provider cần cấu hình.

```ts
import { Injectable, Module } from '@nestjs/common';
import {
  SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-aop-log';

@Injectable()
export class DatabaseSettings {
  constructor(private readonly config: SpringCloudConfigService) {}

  get host() {
    return this.config.require('database.host');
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

`get(key)` trả giá trị hoặc `undefined`. `require(key)` báo lỗi nếu thiếu. `metadata()` trả trạng thái `remote`, `local-only` hoặc `disabled` cùng thông tin profile, label và phiên bản khi có. Key phân biệt đúng tên, ví dụ `database.host` và `DATABASE_HOST` là hai key riêng. Dữ liệu remote giữ kiểu JSON. Env trả chuỗi.

Client tải profile `default` trước rồi tải profile hoạt động nếu cần. Thứ tự ưu tiên từ cao xuống thấp là `overrides` local, cấu hình remote theo profile hoạt động, remote mặc định, rồi `defaults` local. Placeholder dạng `${database.port:5432}` được xử lý khi đọc. Snapshot remote được tải lại khi khởi động lại process.

### Xác thực, retry và tích hợp với DI

- Basic Auth dùng `SPRING_CLOUD_CONFIG_USERNAME` và `SPRING_CLOUD_CONFIG_PASSWORD`. Bearer token dùng option `headers.Authorization`. `SPRING_CLOUD_CONFIG_TOKEN` được gửi qua `X-Config-Token`. Nếu server dùng CA nội bộ, đặt `NODE_EXTRA_CA_CERTS` trỏ đến tệp PEM trước khi chạy Node.
- `SPRING_CLOUD_CONFIG_NAME` và `SPRING_CLOUD_CONFIG_PROFILE` ghi đè tên app và danh sách profile mặc định. Dùng danh sách URI để thử các replica và `SPRING_CLOUD_CONFIG_LABEL` dạng CSV để có label dự phòng. Đặt `retry: true` để thử lại có backoff. Mặc định timeout từng request là 5 giây và ngân sách toàn bộ lần tải là 30 giây.
- Dùng `SpringCloudConfigModule.forRootAsync({ imports, inject, useFactory })` khi tùy chọn kết nối lấy từ DI local. Tái sử dụng cùng instance dynamic module trong root và feature module để các provider dùng chung snapshot.
- Với ứng dụng CLI, worker hoặc cấu hình cần trước khi tạo Nest app, gọi `await loadSpringCloudConfig(options)`. Có thể truyền snapshot vào `SpringCloudConfigModule.forSnapshot(snapshot)` để các provider Nest dùng kết quả đã tải.

Ví dụ dùng config cho logger lúc khởi tạo. Gọi `installAopLog(app)` ở bootstrap như mục 2.

```ts
import { Module } from '@nestjs/common';
import {
  AopLogModule, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-aop-log';

const remote = SpringCloudConfigModule.forRoot();
const logging = AopLogModule.forRootAsync({
  imports: [remote],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService) => ({
    serviceName: String(config.get('observability.service-name') ?? process.env.SERVICE_NAME ?? 'fin-knowledge'),
    format: 'text',
  }),
});

@Module({ imports: [remote, logging] })
export class AppModule {}
```

Dùng cùng cách inject cho factory của database hoặc module nghiệp vụ. Kiểm tra kiểu dữ liệu trước khi truyền cấu hình vào driver. [Cấu hình Spring Cloud Config Client](README.md#spring-cloud-config-client)
