# Kế hoạch dùng Pino cho JSON và access log kiểu Spring

**Đã triển khai.** Mọi bản ghi HTTP tự động và log ứng dụng qua `AppLogger` đều đi qua Pino. Service chọn `format: 'json'` hoặc `format: 'text'` trong `LoggingModule`. Nest framework có logger riêng cho các sự kiện bootstrap và lifecycle của Nest.

## Hợp đồng sử dụng

```ts
import { LoggingModule } from '@internal/nestjs-common-lib';

export const logging = LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'text',
  loggerName: 'v.a.s.c.security.RequestFilter',
  level: 'info',
  excludePaths: ['/health', '/metrics'],
  redact: ['customer.token'],
  resolvePrincipal(request) {
    const { user } = request as { user?: { username: string; id: string | number } };
    return user && { name: user.username, id: user.id };
  },
});
```

Thêm `logging` vào `AppModule.imports`. Khởi tạo Fastify và gọi `installHttpLogging(app)` trước `app.init()` hoặc `app.listen()`. `resolvePrincipal` chạy lúc request kết thúc và đọc `request.user` nếu hook xác thực Fastify hoặc Nest guard đã gán giá trị. Access log chỉ sử dụng các trường danh tính mà resolver trả về.

| Tùy chọn | Hành vi dự kiến |
| --- | --- |
| `format` | `text` mặc định xuất dòng kiểu Spring. Chọn `json` để ghi JSON từng dòng của Pino |
| `level` | Ngưỡng lọc của Pino. Mặc định `debug` để giữ việc xuất bốn mức log hiện có. Hỗ trợ thêm `silent` để tắt xuất log. Ví dụ dùng `info` |
| `redact` | Đường dẫn trường hoặc cấu hình redaction của Pino. Áp dụng trước khi xuất JSON hoặc dựng text |
| `destination` | Nơi nhận chuỗi đã định dạng, mặc định là stdout. Hợp đồng đồng bộ `write(line: string)`, mỗi lần nhận một bản ghi có ký tự xuống dòng ở cuối |
| `logRequestStart` | Mặc định `true` cho JSON, `false` cho text. Có thể truyền giá trị rõ ràng |
| `logRequestEnd` | Mặc định `true` cho cả hai định dạng |

Pino nằm trong `dependencies` để npm cài cùng thư viện. Service dùng `createPinoWriter(logger)` ở bản cũ chuyển mức log và redaction sang `LoggingModule`. Service cần đích tùy chỉnh chuyển sang `destination.write(line)`. Mọi bản ghi đi qua bộ lọc và redaction của một Pino logger trước khi định dạng.

## Đầu ra và tương thích

Với `format: 'text'`, PID, service, request ID và tên nguồn log xuất hiện theo thứ tự của mẫu Spring. Node.js điền `req:<requestId>` vào vị trí tên thread trong mẫu Java. ID này khớp header phản hồi `x-request-id`. Với request thành công và cấu hình trên, một request có danh tính và một request anonymous cho đầu ra ví dụ dưới đây.

```text
2026-12-03T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:85c6663b-2518-41a2-83f3-d9c9b5e261eb] v.a.s.c.security.RequestFilter           : [200][customer@example.test(user-42)][GET /fin-knowledge/finance/trend-industry][125ms]
2026-12-03T09:02:24.345Z  INFO 1 --- [fin-knowledge] [req:3f115eab-1b48-4daf-b396-d5f4032293a8] v.a.s.c.security.RequestFilter           : [200][anonymous(-1)][GET /fin-knowledge/v2/news/info][384ms]
```

Canh mức log rộng tối thiểu 5 ký tự, tên nguồn rộng tối thiểu 40 ký tự, làm tròn thời lượng tới mili giây, dùng `[ABORTED]` khi ngắt trước headers và thêm `[aborted]` nếu đã gửi status. Access log chiếm một dòng cho mỗi sự kiện. Log ứng dụng dùng cùng phần đầu dòng với nhãn `[application.log]`, nội dung và trường nghiệp vụ. Stack trace từ `err.stack` xuất thành các dòng thụt lề trong cùng bản ghi text.

Với `format: 'json'`, phát trực tiếp chuỗi Pino với `level` dạng số (20, 30, 40, 50) và `msg` cho nội dung của `AppLogger.info/warn/error/debug`. Giữ `timestamp` ISO, `event`, `service`, `requestId` và metadata HTTP. Đặt `base: null` và `timestamp: false` trên Pino để tránh thêm PID, hostname và timestamp Pino vào JSON. Bộ thu log đang đọc `level` dạng chuỗi hoặc trường `message` của JSON mặc định cần cập nhật truy vấn trước khi chuyển. [Pino API](https://github.com/pinojs/pino/blob/main/docs/api.md)

## Các bước triển khai

1. **Chuyển quyền sở hữu logger về module.** Chuẩn hóa options qua cùng luồng của `forRoot()` và `forRootAsync()`. Mỗi singleton `AppLogger` tạo một Pino logger từ options được inject. Dùng lại ánh xạ mức và đối số message của adapter trước đây. Luồng ghi đi qua Pino và các export writer cũ đã được xóa. Mức Pino chỉ xuất hiện một lần, `msg` là trường dành cho nội dung ứng dụng.
2. **Thiết lập hai đích xuất.** Với JSON, gửi chuỗi Pino trực tiếp tới đích. Với text, đặt một `DestinationStream` nội bộ nhận JSON của Pino, parse một lần, ánh xạ mức số về nhãn và `msg` về `message`, rồi chuyển record vào `formatTextLog` hiện có. Dùng dữ liệu đã qua redaction cho cả nội dung log và danh tính. Bỏ bản ghi lỗi nếu parse hoặc format thất bại để tránh in lại payload. Pino cung cấp `DestinationStream.write(msg)` cho chuỗi đầu ra và yêu cầu hook `streamWrite` trả JSON hợp lệ. [Pino destination API](https://github.com/pinojs/pino/blob/main/docs/api.md#destination-number--string--object--destinationstream--sonicboomopts--writablestream)
3. **Giữ vòng đời và phối hợp cấu hình.** Fastify và Express tiếp tục sử dụng cùng `HttpLogLifecycle` để đo request, chống ghi kết thúc trùng và lấy status thực. Khi đã bật access log mặc định Fastify, đặt `disableRequestLogging: true` trên adapter để chỉ dùng access log của thư viện. Với `forRootAsync()`, ứng dụng có thể lấy `serviceName` và `level` từ `SpringCloudConfigService`, kiểm tra giá trị rồi áp dụng fallback local. Tải remote chỉ chạy khi có `SPRING_CONFIG_IMPORT`. [Fastify server options](https://fastify.dev/docs/v5.7.x/Reference/Server/#disablerequestlogging)
4. **Xác minh và cập nhật hướng dẫn.** Chạy `npm test`, cài tarball vào ứng dụng NestJS 11 sạch và chạy ví dụ Fastify trên cả JSON lẫn text. Rà schema của JSON với ví dụ đang dùng Pino, chạy `graphify update .` và cập nhật `Hướng dẫn sử dụng.md`, README cùng thay đổi code. Tài liệu cài đặt phải thể hiện Pino được cài theo dependency của thư viện và cách chuyển cấu hình writer cũ sang cấu hình mới.

## Tiêu chí nghiệm thu

| Kiểm tra | Kết quả cần quan sát |
| --- | --- |
| Fastify, `format: 'text'`, HTTP 200 có danh tính và anonymous | So khớp toàn dòng với fixture cố định. Có timestamp UTC, level, PID, service, request ID, tên nguồn, status, danh tính, method/path và thời lượng đúng mẫu |
| Pino ở cả hai định dạng | Mức `warn` lọc request nhanh 200 và log `info`. Các trường nghiệp vụ và `principal.name` được che trước khi ghi. Trường `msg` và mức log chỉ xuất hiện một lần trong JSON |
| Request đồng thời và lỗi | Fastify và Express giữ đúng ID cho access log và `AppLogger`. Kiểm tra 4xx, 5xx, request chậm, 404, ngắt trước/sau headers, SSE, path bị loại trừ và query string đã bỏ |
| Log bắt đầu và nhiều dòng | Text có một access log kết thúc theo mặc định. `logRequestStart: true` thêm đúng một dòng bắt đầu. Ký tự xuống dòng và dấu phân cách trong trường động được xử lý an toàn |
| Đích xuất lỗi và đóng gói | Lỗi đồng bộ từ đích xuất được cô lập khỏi request. Cài tarball vào ứng dụng NestJS 11 sạch và chạy cả hai định dạng. So tốc độ JSON và text trong cùng kịch bản Fastify, ghi lại chi phí của bước parse/format |
| DI và env | `forRootAsync()` đọc tùy chọn logging từ snapshot khi remote được bật. Khi thiếu hoặc rỗng `SPRING_CONFIG_IMPORT`, logger vẫn chạy với env local và bộ kiểm thử thấy 0 request tới Config Server |

## Kết quả kiểm chứng

- `npm test` đạt 23/23 trên Node.js 22.22.2 và Pino 10.4.0. Kiểm tra cả Express và Fastify, định dạng text, redaction, ngưỡng log, request đồng thời và Spring Cloud Config có import hoặc dùng env local.
- Cài tarball vào ứng dụng NestJS 11 dùng Fastify với Pino là dependency của thư viện. Cả 11 ví dụ TypeScript trong hướng dẫn qua kiểm tra kiểu. Hai định dạng trả HTTP 200 và giữ cùng ID giữa response, access log và log ứng dụng. Kiểm tra thêm `logRequestStart: true` trên text và dữ liệu đã được che trước khi xuất.
- Đo cục bộ bằng `Fastify.inject()`, với một log ứng dụng và một access log mỗi request, cùng cấu hình redaction và đích chỉ đếm số dòng. Sau 2.000 lượt khởi động mỗi định dạng, chạy sáu lượt 4.000 request và luân phiên thứ tự JSON/text. Trung vị mỗi lượt là 617,6 ms cho JSON và 763,3 ms cho text. Số đo bao gồm toàn bộ luồng HTTP nội bộ, với chi phí parse và định dạng text, và bỏ I/O của đích xuất.
