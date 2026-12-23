# Kế hoạch module thống kê lượt truy cập (access-stats)

- Trạng thái: đã triển khai giai đoạn 1 đến 4 ngày 2026-12-23. Còn giai đoạn 5 (thí điểm). Cách dùng ở [USAGE mục 5](../USAGE.md#5-thống-kê-lượt-truy-cập).
- Phiên bản: 0.6.0.
- Ngày lập: 2026-12-23.

## 1. Kết luận

Dùng cả OpenTelemetry và Grafana, thêm một kho lưu trữ ở giữa. Hai công cụ này không thay thế nhau: OpenTelemetry thu thập và gửi dữ liệu, Grafana hiển thị, còn dữ liệu phải nằm ở một kho truy vấn được.

```text
NestJS + access-stats ──OTLP──> OpenTelemetry Collector ──> ClickHouse ──> Grafana
```

- Mỗi request hoàn tất tạo **một sự kiện truy cập** gồm API, người dùng, status và thời gian xử lý. Mọi thống kê được tính từ sự kiện này bằng truy vấn, nên thêm báo cáo mới không cần sửa ứng dụng.
- Gửi sự kiện bằng tín hiệu **Logs** của OpenTelemetry, không dùng Metrics. Đếm theo từng user bằng metrics làm số time series tăng theo số user (mục 3).
- Collector, ClickHouse và Grafana đều đã có sẵn, không phải vận hành thêm thành phần nào.

## 2. Yêu cầu

| Thống kê | Dữ liệu cần |
| --- | --- |
| Tổng lượt gọi từng API | method, route mẫu |
| Tổng lượt gọi từng user và anonymous | loại user, user ID |
| Lượt gọi từng user và anonymous trên từng API | tất cả trường trên |
| Mở rộng: tỉ lệ lỗi, độ trễ p95, API không ai dùng, số user hoạt động theo ngày, giờ cao điểm | thêm status, thời gian xử lý, thời điểm |

Ngoài phạm vi: tính tiền hoặc giới hạn quota theo lượt gọi (cần độ chính xác tuyệt đối), và đếm số người anonymous khác nhau (cần IP hoặc cookie để phân biệt).

## 3. So sánh phương án

| Phương án | Theo API | Theo user, user × API | Lưu dài hạn | Hạ tầng thêm | Đánh giá |
| --- | --- | --- | --- | --- | --- |
| OTel Metrics + Prometheus + Grafana | Tốt | Không phù hợp | Tốt nếu ít series | Prometheus | Hợp với cảnh báo, không đáp ứng yêu cầu theo user |
| OTel Logs + Loki + Grafana | Tốt | Được trong khoảng ngắn | Hạn chế | Loki, Collector | Không cần, vì đã có ClickHouse |
| **OTel Logs + ClickHouse + Grafana** | Tốt | Tốt, truy vấn bằng SQL | Tốt | Không, đã có đủ | **Đã chọn** |
| Sự kiện vào PostgreSQL + Grafana | Tốt | Tốt khi ít dữ liệu | Hạn chế | PostgreSQL | Dùng được ở quy mô nhỏ, phải tự viết phần ghi (mục 3.1) |

Lý do loại metrics cho thống kê theo user:

- Mỗi tổ hợp nhãn là một time series. 5.000 user × 40 API đã là tối đa 200.000 series cho mỗi instance, chưa nhân status.
- Tài liệu Prometheus khuyến cáo không dùng user ID làm nhãn [1].
- SDK JavaScript giới hạn mặc định 2.000 tổ hợp mỗi metric. Phần vượt bị gộp vào một nhóm chung, nên mất số liệu của từng user [2].
- `increase()` của Prometheus ngoại suy và có thể trả số lẻ [3], không hợp với báo cáo "tổng số lượt".

Giới hạn mặc định của Loki [4]: một truy vấn metric trả tối đa 500 series và quét tối đa khoảng 30 ngày. Bảng user × API dễ vượt 500 series.

### 3.1 Có bắt buộc dùng ClickHouse không?

Không. PostgreSQL trả lời được cả ba thống kê, và Grafana đọc được PostgreSQL. ClickHouse được chọn vì đã có sẵn và cần ít code hơn:

| | ClickHouse | PostgreSQL |
| --- | --- | --- |
| Ghi từ Collector | Có exporter | Không có exporter trong bản contrib [9]. Phải tự viết phần ghi theo lô, gửi lại và chống trùng |
| Xoá dữ liệu cũ | TTL của bảng | Chia partition theo ngày và tự lên lịch xoá |
| Truy vấn tổng hợp nhiều dòng | Lưu theo cột, chỉ đọc cột cần dùng | Lưu theo dòng, quét cả dòng |
| Ảnh hưởng hệ thống khác | Tách khỏi DB nghiệp vụ | Tranh tài nguyên nếu dùng chung DB nghiệp vụ |

Đo trên PostgreSQL 17 trong container cục bộ (12 CPU), 5 triệu sự kiện giả lập trong 90 ngày, 40 API, khoảng 5.000 user:

| Phép đo | Kết quả |
| --- | --- |
| Dung lượng, chỉ có index BRIN theo thời gian | 651 MB, khoảng 136 byte mỗi dòng |
| Tổng theo API, 90 ngày | 0,9 giây |
| User × API, 90 ngày | 4,1 giây |
| Gộp theo ngày | Còn 3,4 triệu dòng, chỉ giảm khoảng 32% |

- 5 triệu sự kiện trong 90 ngày tương đương khoảng 55.000 request/ngày. Ở mức này PostgreSQL đủ dùng.
- Ước tính tuyến tính cho 1 triệu request/ngày: 90 triệu dòng, khoảng 12 GB, và hơn 1 phút cho truy vấn user × API đủ 90 ngày. Đây là ngoại suy, chưa đo.
- Dữ liệu giả lập phân bố đều nên gộp theo ngày ít hiệu quả. Lưu lượng thật thường tập trung vào ít user và API hơn, nên có thể gộp tốt hơn.
- Chưa đo ClickHouse trên cùng dữ liệu.

Nên chọn PostgreSQL khi không có ClickHouse và lưu lượng chỉ khoảng vài trăm nghìn request/ngày trở xuống. Sự kiện gửi qua OTLP nên đổi kho lưu trữ sau này không cần sửa module.

## 4. Hiện trạng thư viện

| Dữ liệu | Hiện có | Việc cần làm |
| --- | --- | --- |
| Method, status, thời gian xử lý, kết quả | Có trong `http.request.completed` | Không |
| User | Có `principal` khi cấu hình `resolvePrincipal`. Anonymous thì thiếu trường này | Ghi rõ loại `user` hoặc `anonymous` |
| Route mẫu | Chưa có. Log ghi path thật như `/api/users/1` | Đọc route từ adapter lúc request kết thúc |
| Dạng dữ liệu | Mặc định là text, khó phân tích tự động | Gửi sự kiện riêng qua OTLP, không đổi format log |
| Điểm nối cho module khác | Chưa có, logging chỉ ghi ra Pino | Thêm API public để nhận sự kiện hoàn tất |

Đã chạy thử trên cả Fastify và Express, có global prefix `api`. Hai adapter cho kết quả giống nhau:

| Request | Status | Route đọc được | Controller/handler |
| --- | --- | --- | --- |
| `/api/users/1` | 200 | `/api/users/:id` | có |
| `/api/users/3/secret` bị guard chặn | 403 | `/api/users/:id/secret` | không |
| `/api/users/4/boom` | 500 | `/api/users/:id/boom` | có |
| `/nope/5` | 404 | không có | không |

Vì vậy dùng route làm khoá thống kê, không dùng controller/handler: request bị guard chặn không có handler.

## 5. Thiết kế

### 5.1 Thay đổi trong `logging`

Thêm vào `HttpLogLifecycle` một phương thức public:

```ts
onRequestCompleted(listener: (event: HttpRequestCompleted) => void): () => void;

interface HttpRequestCompleted {
  requestId: string;
  method: string;
  route?: string;       // không có khi 404 hoặc bị trả sớm trước khi khớp route
  statusCode?: number;
  durationMs: number;
  outcome: 'success' | 'client_error' | 'server_error' | 'aborted' | 'unknown';
  principal?: LogPrincipal;
}
```

- Gọi listener kể cả khi `logRequestEnd: false` hoặc `level` lọc mất access log. Tắt log không được làm sai thống kê.
- Path thuộc `excludePaths` không phát sự kiện, nên health check không bị đếm.
- `resolvePrincipal` vẫn chỉ được gọi một lần mỗi request.
- Lỗi trong listener bị chặn lại, không ảnh hưởng response và access log.

### 5.2 Module `src/access-stats/`

```ts
@Module({
  imports: [
    LoggingModule.forRoot({
      serviceName: 'fin-knowledge',
      resolvePrincipal: request => (request as any).user,
    }),
    AccessStatsModule.forRoot({ serviceName: 'fin-knowledge', endpoint: 'http://otel-collector:4319' }),
  ],
})
export class AppModule {}
```

| Tùy chọn | Mặc định | Tác dụng |
| --- | --- | --- |
| `serviceName` | bắt buộc | Phân biệt service trong báo cáo |
| `endpoint` | không | URL OTLP/HTTP. Không đặt thì module tắt, tiện cho local và test |
| `headers` | `{}` | Xác thực với Collector |
| `maxQueueSize` | `20000` | Số sự kiện chờ gửi tối đa trong bộ nhớ |

Có thêm `forRootAsync` để lấy cấu hình từ Config Server. Module import logging qua `from '../logging'`, đúng quy tắc trong [AGENTS.md](../AGENTS.md#cấu-trúc-module), và chỉ được publish tại `@internal/nestjs-common-lib/access-stats`.

### 5.3 Sự kiện `http.access`

| Thuộc tính | Ví dụ | Ghi chú |
| --- | --- | --- |
| `http.request.method` | `GET` | |
| `http.route` | `/api/users/:id` | Bỏ trống khi không khớp route. Không thay bằng path thật, đúng quy ước OpenTelemetry [5] |
| `http.response.status_code` | `200` | |
| `duration_ms` | `12.4` | Tên riêng của thư viện |
| `outcome` | `success` | Tên riêng của thư viện |
| `user.type` | `user`, `anonymous` | Tên riêng của thư viện |
| `user.id` | `7` | Chỉ có khi `user.type` là `user` |
| `request.id` | UUID | Tra ngược sang log ứng dụng |
| `log.record.uid` | UUID | Loại bản ghi trùng khi gửi lại |

- Không gửi tên user, path thật, query, IP hay body. User ID vẫn là dữ liệu cá nhân, nên cần giới hạn quyền xem và thời gian lưu.
- Bỏ qua `OPTIONS`, vì preflight CORS của trình duyệt làm tăng số lượt giả.
- 401 thường được tính là anonymous, vì lúc đó chưa xác định được user.

### 5.4 Độ chính xác

Đo bằng SDK 3.2.0, gửi tới một HTTP server cục bộ:

| Tình huống | Gửi | Nhận | Mất |
| --- | --- | --- | --- |
| Đều đặn, tối đa khoảng 1.000 request/giây, cấu hình mặc định | 3.000 | 3.000 | 0 |
| Dồn 10.000 sự kiện cùng lúc, cấu hình mặc định | 10.000 | 2.560 | **7.440** |
| Dồn 10.000 sự kiện, hàng đợi 20.000 | 10.000 | 10.000 | 0 |
| Collector không chạy | 500 | 0 | 500 |

- Đặt `maxQueueSize` mặc định 20.000 và ghi cảnh báo khi gửi lỗi, có giới hạn tần suất.
- Gửi nốt hàng đợi trong `onApplicationShutdown`, có giới hạn thời gian. Ứng dụng cần gọi `app.enableShutdownHooks()` để xử lý SIGTERM.
- Collector dùng hàng đợi trên đĩa để không mất dữ liệu khi ClickHouse gián đoạn.
- Vẫn mất dữ liệu khi tiến trình bị kill đột ngột hoặc Collector ngừng lâu. Số liệu đủ cho thống kê, không đủ để tính tiền.
- Lệnh `emit` tốn khoảng 2–19 µs, mỗi sự kiện khoảng 0,5 KB JSON trước khi nén. 10 triệu request/ngày tương đương khoảng 5 GB/ngày trên đường truyền.

### 5.5 Dependency

`@opentelemetry/api`, `@opentelemetry/sdk-logs`, `@opentelemetry/resources` và `@opentelemetry/exporter-logs-otlp-http` khai báo là optional peer dependency. Ứng dụng không dùng module thì không cần cài.

- Logs đã ổn định trong SDK 3.0 và API 1.10 [6]. Exporter vẫn ở dòng 0.x (0.303.0), nên cần khoá khoảng phiên bản.
- **SDK 3 cần Node.js ≥ 22.15.0, thư viện đang hỗ trợ từ 22.12.0.** Bản 0.6.0 nâng mức tối thiểu lên 22.15.0.

## 6. Lưu trữ và dashboard

Các file nằm trong [deploy/access-stats](../deploy/access-stats). Exporter ghi vào bảng `otel_logs` dùng engine `Null`, không lưu dữ liệu. Materialized view chuyển từng dòng sang `access_events`, nên bảng thống kê không phụ thuộc cột của từng phiên bản Collector.

- `access_events` dùng `ReplacingMergeTree`. Collector gửi lại một lô thì các dòng trùng có cùng khoá, và truy vấn với `FINAL` chỉ đếm một lần.
- Partition theo ngày, TTL 90 ngày.
- Tài khoản ghi cần `INSERT` và `SELECT` trên `otel_logs`, vì materialized view chạy bằng quyền của người ghi. Bảng `Null` không trả dữ liệu nên quyền này không làm lộ gì. Tài khoản của Grafana chỉ đọc được `access_events`.
- Collector giữ hàng đợi trên đĩa và thử lại không giới hạn thời gian.
- Exporter ClickHouse cho logs đang ở mức beta [7]. Khoá phiên bản Collector.
- Data source ClickHouse do Grafana Labs phát triển và chạy được trên Grafana tự vận hành [8].
- Chỉ thêm bảng tổng hợp theo giờ khi truy vấn bảng gốc chậm hoặc cần giữ số liệu lâu hơn dữ liệu gốc.

Dashboard gồm bộ lọc service, thời gian, API, user và các biểu đồ: tổng lượt gọi theo thời gian, top API, top user, tỉ lệ user/anonymous, bảng user × API, tỉ lệ lỗi và p95 theo API, API không có lượt gọi.

"API không có lượt gọi" cần danh sách route để so sánh, vì sự kiện chỉ có route đã được gọi. Để sau bản đầu tiên.

## 7. Các giai đoạn

| Giai đoạn | Việc | Tiêu chí hoàn thành |
| --- | --- | --- |
| 1. Logging | Thêm `route` và `onRequestCompleted` | Test Fastify và Express: 200, 403 từ guard, 404, 500, ngắt kết nối, `excludePaths`, `logRequestEnd: false`, listener ném lỗi. Test cũ vẫn đạt và output log không đổi |
| 2. Lưu trữ và dashboard | Cấu hình Collector, script tạo bảng có TTL 90 ngày, dashboard Grafana dạng JSON để import. `docker compose` chỉ để kiểm thử cục bộ | Gửi một số request biết trước, truy vấn ra đúng số lượt trên cùng phiên bản ClickHouse đang chạy thật |
| 3. Module | `src/access-stats/`, subpath, optional peer dependency, `forRoot`/`forRootAsync`. Nâng `engines` và CI lên Node.js 22.15.0 | Test với server OTLP giả: đúng thuộc tính, dồn 10.000 sự kiện không mất, gửi nốt khi tắt, Collector ngừng không ảnh hưởng response |
| 4. Bàn giao | USAGE, README, bản 0.6.0 | Ví dụ trong USAGE chạy được với bộ `docker compose` |
| 5. Thí điểm | Bật trên một service ở staging, sau đó production | Lệch dưới 0,1% so với số dòng access log của cùng khoảng thời gian |

Giai đoạn 1 không phụ thuộc lựa chọn hạ tầng nên làm được ngay.

## 8. Quyết định đã chốt

| # | Câu hỏi | Quyết định |
| --- | --- | --- |
| 1 | Kho lưu trữ | ClickHouse và Grafana đã có sẵn |
| 2 | Ai xem số liệu | Nội bộ, qua Grafana. Không làm API đọc số liệu |
| 3 | Node.js tối thiểu | Nâng từ 22.12.0 lên 22.15.0 trong 0.6.0 |
| 4 | Thời gian giữ | 90 ngày |
| 5 | User ID | Lưu ID gốc, giới hạn quyền xem |

Lưu lượng: khoảng 4 triệu request mỗi 30 ngày, tức khoảng 133.000 request/ngày và 12 triệu sự kiện trong 90 ngày. Ở mức này chưa cần bảng tổng hợp theo giờ.

Phiên bản ClickHouse, Grafana và Collector sẽ được cung cấp sau:

- Giai đoạn 1 và 3 không phụ thuộc các phiên bản này.
- Giai đoạn 2 làm trước theo cú pháp ClickHouse phổ biến, rồi kiểm tra lại trên đúng phiên bản. Phần có thể phải sửa là script tạo bảng, cấu hình Collector và dashboard, không phải module.
- Chỉ đặt `endpoint` cho ứng dụng sau khi bảng đã sẵn sàng.

Cần kiểm tra trên Collector hiện có:

- Bản đang chạy có ClickHouse exporter (bản contrib hoặc bản tự build có kèm exporter này).
- Sự kiện truy cập đi qua receiver và pipeline riêng, để không lẫn vào pipeline logs hiện có và không bị sampling hoặc filter làm sai số đếm.

### Kết quả kiểm thử ngày 2026-12-23

`npm run test:access-stats-e2e` đạt với ClickHouse 25.8, Collector contrib 0.167.0, Grafana 12.3.0 và plugin ClickHouse 4.26.0:

- Số lượt từ mọi panel khớp với số request đã gửi, kể cả 403 từ guard, 404 và 500.
- Một lô gửi hai lần chỉ được đếm một lần.
- 10 sự kiện gửi khi ClickHouse ngừng vẫn tới đủ sau khi khởi động lại cả Collector và ClickHouse.
- Dashboard hiển thị đúng trên trình duyệt, có và không có bộ lọc.

Chưa kiểm thử trên phiên bản ClickHouse, Grafana và Collector của tổ chức.

## 9. Nguồn

1. [Prometheus: Metric and label naming](https://prometheus.io/docs/practices/naming/)
2. [OpenTelemetry: Metric cardinality limits](https://opentelemetry.io/blog/2026/cardinality-limits-in-opentelemetry/)
3. [Prometheus: Query functions](https://prometheus.io/docs/prometheus/latest/querying/functions/)
4. [Grafana Loki: Configuration](https://grafana.com/docs/loki/latest/configure/)
5. [OpenTelemetry: HTTP attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/http/)
6. [OpenTelemetry JavaScript SDK 3.0](https://opentelemetry.io/blog/2026/otel-js-sdk-3-0/)
7. [ClickHouse exporter](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/exporter/clickhouseexporter/README.md)
8. [ClickHouse data source cho Grafana](https://grafana.com/grafana/plugins/grafana-clickhouse-datasource/)
9. [Danh sách exporter của Collector contrib](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/exporter)
