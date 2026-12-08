# Kế hoạch tích hợp Pino vào NestJS Common Lib

**Tài liệu lịch sử của giai đoạn adapter.** API `createPinoWriter(logger)` ở tài liệu này đã được thay bằng các tùy chọn logging trực tiếp. [Thiết kế Pino hiện tại](PINO-SPRING-TEXT-PLAN.md)

## Đối chiếu với API và luồng hiện tại

- `LoggingModule.forRoot()` và `forRootAsync()` là hai điểm cấu hình writer. `AppLogger` tạo cùng một `LogRecord` trước khi giao cho writer. Pino chỉ xuất bản ghi đã tạo.
- `installHttpLogging(app)` vẫn là bước cài access log. Fastify gọi hook hiện có, interceptor bổ sung metadata khi vào handler và vòng đời HTTP ghi kết quả một lần. Nếu đã bật access log của Fastify, dùng `disableRequestLogging: true` trên adapter để dùng access log của thư viện. [Fastify server options](https://fastify.dev/docs/v5.7.x/Reference/Server/#disablerequestlogging)
- Có thể cấp `serviceName` hoặc mức log qua `SpringCloudConfigService` trong `LoggingModule.forRootAsync()`. Điều kiện bật remote vẫn là `SPRING_CONFIG_IMPORT`. Writer dùng được cả với cấu hình local.

## Điểm tích hợp

| Thành phần hiện tại | Trách nhiệm khi dùng Pino |
| --- | --- |
| `src/http-lifecycle.ts` | Express và Fastify cùng phát `http.request.started` nếu được bật và tối đa một `http.request.completed` khi response kết thúc hoặc client ngắt. Đây vẫn là nơi quyết định status, duration, principal và mức log. |
| `src/logger.ts` | `AppLogger.emit()` tạo `LogRecord` với timestamp ISO, service, requestId và các trường sự kiện. `info/warn/error/debug` của ứng dụng đi qua cùng đường này với event `application.log`. |
| `src/options.ts`, `src/module.ts` | Cả `forRoot` và `forRootAsync` đã nhận `writer: LogWriter`. Writer nhận object trước bước định dạng và gọi stdout. |
| Adapter Pino | Chuyển mỗi bản ghi thành một lời gọi Pino tại mức log tương ứng. |

Phạm vi đầu tiên là các sự kiện đi qua `AppLogger`. Nest framework/bootstrap logs dùng logger của Nest như hiện tại. Trên Fastify, nếu service đã bật access log tự động của Fastify hoặc một middleware khác, chọn một nơi phát access log để tránh hai bản ghi cho cùng request. Tích hợp này chỉ cần package `pino`.

## Cấu hình và đầu ra

Service cài `npm install 'pino@^10.4.0'` và đăng ký như sau. Ví dụ chọn stdout, giữ timestamp ISO của thư viện, bật cả bốn mức log và che đường dẫn `customer.token` trong các trường do ứng dụng gửi. [API Pino](https://github.com/pinojs/pino/blob/main/docs/api.md) · [Redaction](https://github.com/pinojs/pino/blob/main/docs/redaction.md)

```ts
import { Module } from '@nestjs/common';
import pino from 'pino';
import { LoggingModule, createPinoWriter } from '@internal/nestjs-common-lib';

const logger = pino({
  level: 'debug',
  timestamp: false,
  base: null,
  redact: ['customer.token'],
});

@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      logRequestStart: false,
      writer: createPinoWriter(logger),
    }),
  ],
})
export class AppModule {}
```

Khởi tạo ứng dụng với `FastifyAdapter` và gọi `installHttpLogging(app)` trước `app.init()` hoặc `app.listen()`. Với `forRootAsync`, tạo writer một lần trong `useFactory`, có thể dùng logger singleton được inject từ module của service. Cấu hình này độc lập với `SPRING_CONFIG_IMPORT`. [Ví dụ bootstrap Fastify](<../Hướng dẫn sử dụng.md#2-ghi-log-http-tự-động>)

Ví dụ controller gọi `appLogger.info('Đã tải tin', { customer: { token: 'demo' } })` trong một request thành công. Với cấu hình trên, stdout có hai dòng JSON cùng `requestId`. Timestamp, thời lượng và tên handler dưới đây là dữ liệu minh họa.

```jsonl
{"level":30,"customer":{"token":"[Redacted]"},"event":"application.log","timestamp":"2026-12-08T09:01:24.080Z","service":"fin-knowledge","requestId":"req-42","msg":"Đã tải tin"}
{"level":30,"method":"GET","path":"/fin-knowledge/v2/news/info","statusCode":200,"durationMs":125,"slow":false,"outcome":"success","controller":"NewsController","handler":"info","event":"http.request.completed","timestamp":"2026-12-08T09:01:24.082Z","service":"fin-knowledge","requestId":"req-42"}
```

**Ảnh hưởng đến dashboard.** Khi chuyển sang writer này với cấu hình mẫu, Pino xuất `level` dạng số và nội dung log ứng dụng ở `msg`. Dashboard đang lọc `level = "info"` hoặc đọc `message` cần đổi truy vấn tương ứng. Service cần dòng access log kiểu Spring tiếp tục dùng `format: 'text'` với stdout mặc định. Nếu đặt cả `writer` và `format: 'text'`, writer quyết định định dạng đầu ra, còn `format` vẫn ảnh hưởng mặc định của `logRequestStart`.

## Các bước triển khai

1. **Thêm adapter và public export.** Tạo `src/pino-writer.ts`, export `createPinoWriter` từ `src/index.ts`. Factory trả về `LogWriter` hiện có. Logger đầu vào chỉ cần bốn phương thức `debug/info/warn/error` nhận object và message tùy chọn. Dùng kiểu TypeScript theo hợp đồng này để package chính dùng được khi service chưa cài Pino. Thêm Pino vào `devDependencies` và lockfile để kiểm thử với bản thực tương thích Node 22. Kiểm tra declaration đã build có thể được consumer sử dụng độc lập.
2. **Ánh xạ bản ghi.** Tách `level` trước khi chuyển object vào `logger[level](...)` để mỗi dòng chỉ có một khóa mức log. Với `application.log` có `message` dạng chuỗi, tách trường đó làm đối số message của Pino. Với sự kiện khác, chuyển metadata nguyên dạng, kể cả trường `message` do caller cung cấp. Giữ `timestamp`, `event`, `service`, `requestId`, `principal` và các trường nghiệp vụ. Thao tác trên object mới để giữ nguyên record đầu vào. Chỉ truyền các trường đã có trong record, tránh đưa cả request, response hoặc exception vào access log.
3. **Giữ quyền quản lý logger ở service.** Adapter gọi phương thức trên đúng instance để giữ bindings, redaction và ngưỡng lọc của Pino. Một service đặt ngưỡng `warn` sẽ chỉ nhận request chậm, request bị ngắt, HTTP 4xx/5xx hoặc application log đạt ngưỡng. Service sở hữu destination/transport tự xử lý lỗi stream và hoàn tất việc ghi khi shutdown. Lỗi đồng bộ khi writer được gọi tiếp tục nằm trong biên xử lý lỗi của `AppLogger.emit()`. [Pino transports](https://github.com/pinojs/pino/blob/main/docs/transports.md)
4. **Phát hành và chuyển đổi.** Cập nhật mục logging trong `Hướng dẫn sử dụng.md` cùng thay đổi code, gồm cách cài Pino, ví dụ trên và bảng đối chiếu trường cho dashboard. Chạy `npm test`, kiểm tra package bằng `npm pack`, chạy `graphify update .`. Bật thử trên một service, đối chiếu số lượng access log, request ID và bộ lọc cảnh báo. Để quay lại output cũ, bỏ `writer: createPinoWriter(...)` và khôi phục các tùy chọn log của service trước khi thử.

## Tiêu chí nghiệm thu

| Kiểm tra | Kết quả cần quan sát |
| --- | --- |
| Adapter với Pino thật ghi vào stream bộ nhớ | Parse được từng dòng JSON. Kiểm tra bốn mức (debug=20, info=30, warn=40, error=50), message, timestamp, metadata và redaction. Kiểm tra khóa `level` chỉ xuất hiện một lần trên dòng thô. |
| Hai request đồng thời trên Express và Fastify | Với mỗi adapter, mỗi response có đúng một completed log, đúng `x-request-id` của response đó. Application log trong request dùng cùng ID. Khi bật log bắt đầu có thêm đúng một started log mỗi request. |
| Request 4xx, 5xx, chậm, ngắt kết nối và path bị exclude | Mức log khớp quyết định của lifecycle. Với ngưỡng Pino `warn`, request nhanh 200 được lọc. Path bị exclude không sinh access log. Access log chỉ chứa path đã bỏ query. |
| Hồi quy và đóng gói | Test stdout JSON, formatter text và custom writer hiện tại vẫn đạt. Consumer sạch dùng được tarball với NestJS 11, Node 22 khi chưa cài Pino trực tiếp. Consumer có Pino compile và chạy được ví dụ tích hợp. |

## Kết quả kiểm chứng

- `npm test` đạt 21/21 trên Node.js 22 với Pino 10.4.0. Các bài test Express và Fastify đối chiếu output Pino với bản ghi lifecycle cho request đồng thời, 4xx, 5xx, request chậm, client ngắt và path loại trừ. Bài test DI bao phủ cả lấy cấu hình remote và đọc env khi thiếu import.
- Tarball cài được trong ứng dụng NestJS sạch chưa có Pino và ghi JSON stdout. Sau khi cài Pino và Fastify, 11 ví dụ TypeScript trong hướng dẫn biên dịch được. Ví dụ HTTP trả 200, ghi một dòng log ứng dụng và một dòng access log với cùng `x-request-id`, đồng thời che giá trị thử nghiệm và bỏ query string.
