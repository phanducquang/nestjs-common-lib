# Rà soát NestJS Common Lib 0.3.0

Rà soát ngày 10/12/2026 tại commit `1c3226c` (merge PR #3, phiên bản `0.3.0`). Phạm vi gồm HTTP/application logging, Spring Cloud Config Client, nhận diện địa chỉ blockchain và quy trình kiểm thử. Toàn bộ 66 ca của `npm test` đạt trên Node.js 22.22.2. Các kiểm tra bổ sung dùng public API của package đã build (`dist`), Nest 11, `@nestjs/platform-fastify` 11.2.12, Fastify 5.12.8 và `@fastify/middie` 9.3.9.

Sáu vấn đề trong [bản rà soát trước](LOGIC-REVIEW-2026-12-10.md) đã được xử lý trong mã hiện tại. Tài liệu này chỉ ghi các vấn đề mới, đã tái hiện được hoặc kiểm chứng trực tiếp trên mã.

## Tóm tắt

Các thay đổi xử lý nằm trên nhánh `fix/library-review-0.3.0`. `npm test` đạt 73 ca, gồm 7 ca mới cho các vấn đề 1, 2, 3, 5 và 6.

| # | Mức độ | Tính năng | Vấn đề | Trạng thái |
| --- | --- | --- | --- | --- |
| 1 | Cao | HTTP logging trên Fastify | Middleware và hook `onRequest` đăng ký trước chạy ngoài ngữ cảnh request. Request bị chặn sớm không có access log và `x-request-id` | Đã sửa. Context mở bằng middleware đầu tiên qua `app.use()`, trước Nest middleware và hook đăng ký trong `main.ts` |
| 2 | Cao | Spring Cloud Config | Placeholder không đọc biến môi trường. `${DB_HOST:localhost}` âm thầm trả `localhost` | Đã sửa. Thứ tự snapshot, env, giá trị dự phòng; snapshot giữ env lúc tải |
| 3 | Trung bình | HTTP logging trên Express | Gọi `installHttpLogging` sau `app.init()` hoặc quên gọi thì không ghi log và không báo lỗi | Đã sửa. Báo lỗi khi cài sau `init()`, cảnh báo một lần khi chưa cài |
| 4 | Thấp | Application logging | Sự kiện tùy chỉnh ghi nội dung vào `message`, còn `application.log` ghi vào `msg` | Giữ hành vi theo quyết định trong PINO-LOGGING-PLAN, đã ghi rõ trong USAGE |
| 5 | Thấp | Spring Cloud Config | Lỗi `options` không cho biết option nào sai | Đã sửa. Thêm `reason` và `key`, giữ nguyên `code` |
| 6 | Thấp | Spring Cloud Config | Lệch `version` giữa hai pha tải làm dừng startup, kể cả khi đã bật `retry` | Đã sửa. Thử lại cả cặp theo `retry`, hết lượt vẫn là `response` |
| 7 | Thấp | Kiểm thử | Bộ đối chiếu với Spring không tái lập được và không chạy trong CI | Đã thêm `npm run test:spring-interop`, workflow CI và ca placeholder env. Chưa chạy được trên máy rà soát vì thiếu Maven |

## Các vấn đề nên sửa trước

### 1. Fastify: request context mở sau Nest middleware

`installHttpLogging(app)` thêm hook `onRequest` của thư viện vào Fastify. `NestFactory.create()` đã đăng ký `@fastify/middie` trước khi `main.ts` chạy, nên hook `onRequest` của middie luôn chạy trước hook của thư viện. Mọi Nest middleware (`consumer.apply(...)`) và mọi plugin hoặc hook `onRequest` đăng ký trước `installHttpLogging` vì vậy chạy khi chưa có request context. [HttpLogLifecycle.install](../src/logging/http-lifecycle.ts#L39) · `FastifyAdapter.registerMiddie()` trong `@nestjs/platform-fastify` 11.2.12

Đã đo thứ tự bằng một ứng dụng Fastify có một Nest middleware, một hook thêm trước và một hook thêm sau `installHttpLogging`:

```text
nest middleware, ctx= false
hook added BEFORE install, ctx= false
hook added AFTER install, ctx= true
preHandler hook, ctx= true
```

Hệ quả quan sát được:

- `AppLogger` gọi trong Nest middleware không có `requestId`, với cả GET và POST. `TraceContextService.assign()` trong middleware không có tác dụng. Guard, interceptor và handler vẫn có ID. Express không gặp vấn đề này.
- Nếu middleware trả response mà không gọi `next()`, chẳng hạn middleware xác thực trả 401, chuỗi `onRequest` dừng trước hook của thư viện. Kết quả đo: Express trả 401 có `x-request-id` và 2 dòng access log. Fastify trả 401 **không có** `x-request-id` và **0** dòng log.
- Hành vi tương tự xảy ra với plugin Fastify trả response trong `onRequest`, như giới hạn tốc độ hoặc xác thực, nếu ứng dụng đăng ký plugin trước `installHttpLogging`.

USAGE dùng Fastify làm adapter chính và cam kết "Request tới đường dẫn 404 vẫn có log". Các request bị từ chối ở tầng middleware, thường là request cần theo dõi nhất, hiện không xuất hiện trong access log.

**Hướng xử lý.**

1. Mở context trước middie. Cách chắc chắn nhất là cho phép gắn hook lên adapter trước `NestFactory.create()`, ví dụ API mới `prepareHttpLogging(adapter)`. Hook này đặt request vào hàng đợi rồi `HttpLogLifecycle` xử lý sau khi DI sẵn sàng. `installHttpLogging(app)` khi đó chỉ liên kết lifecycle với hook đã gắn. Cách nhẹ hơn là đăng ký một middie middleware qua `instance.use()` trong `install()`. Middleware này đứng trước Nest middleware vì Nest chỉ thêm middleware khi `app.init()`, nhưng vẫn đứng sau plugin `onRequest` đăng ký trước.
2. Khi mở context sớm từ raw request, giữ cách lấy `clientIp` và principal từ Fastify request ở hook `onRequest` hiện tại. Có thể gắn Fastify request vào context đã mở thay vì tạo context mới.
3. Ghi rõ trong USAGE thứ tự gọi so với `app.register(...)` của plugin Fastify.

**Nghiệm thu.** Thêm test Fastify với (a) Nest middleware ghi log, kiểm tra `requestId` trùng header `x-request-id`; (b) middleware trả 401 không gọi `next()`, kiểm tra response có `x-request-id` và có đúng một access log `client_error`; (c) plugin `onRequest` trả 429 đăng ký trước bước cài logging, kiểm tra kết quả theo thứ tự đã ghi trong USAGE. Giữ các test Express hiện có.

### 2. Placeholder của Config Server không đọc biến môi trường

`resolveValue` chỉ tra placeholder trong các giá trị của snapshot gồm `overrides`, nguồn remote và `defaults`. Spring phân giải placeholder trên toàn bộ `Environment`, gồm biến môi trường và cách map tên linh hoạt, ví dụ `db.host` đọc được từ `DB_HOST`. Repository cấu hình dùng chung với service Java thường đặt secret và host theo môi trường dưới dạng `${DB_PASSWORD}` hoặc `${DB_HOST:localhost}`. [resolveValue](../src/config-client/snapshot.ts#L59)

Đã giả lập Config Server trả `db.url: jdbc://${DB_HOST:localhost}/x` và `db.password: ${DB_PASSWORD}`, với env `DB_HOST=db.prod` và `DB_PASSWORD=s3cret`:

```text
db.url => "jdbc://localhost/x"
db.password => get() THROWS Spring Cloud Config: placeholder
requiredKeys startup => Spring Cloud Config: placeholder
```

Trường hợp đầu nguy hiểm hơn vì không báo lỗi. Service production nhận giá trị dự phòng dành cho local, trong khi service Java dùng chung cấu hình nhận `db.prod`. Trường hợp thứ hai làm `get()` ném lỗi, trái với mô tả "`get(key)` trả giá trị hoặc `undefined`", và dừng startup khi key nằm trong `requiredKeys`. Fixture đối chiếu Spring chỉ có placeholder trỏ tới key cấu hình (`${fixture.host}`), nên không phát hiện được khác biệt này. USAGE chỉ nêu ví dụ `${database.port:5432}` và không nói placeholder có đọc env hay không.

**Hướng xử lý.**

1. Thêm env vào chuỗi phân giải placeholder theo thứ tự của Spring. Tra snapshot trước, sau đó `process.env` theo đúng tên, rồi tên đã map kiểu Spring (chữ hoa, `.` và `-` thành `_`). Chỉ dùng giá trị sau dấu `:` khi không có nguồn nào cung cấp key. Đọc env mỗi lần `get()` để giống chế độ env-only, hoặc chụp env lúc tạo snapshot và ghi rõ lựa chọn trong USAGE.
2. Chỉ áp dụng cho phần phân giải placeholder, không đổi thứ tự ưu tiên của key đã được tài liệu hóa.
3. Cập nhật đoạn USAGE về bật query theo cấu hình. Đoạn này yêu cầu "các placeholder đến từ cấu hình remote", nên cần nói rõ placeholder có thể nhận giá trị từ env sau thay đổi.
4. Cân nhắc cho `get()` trả lỗi có thông tin key thiếu thay vì mã `placeholder` chung. Có thể dùng cùng cơ chế với vấn đề 5.

**Nghiệm thu.** Test bốn ca: env có giá trị thì placeholder dùng env; env vắng mặt thì dùng giá trị dự phòng; không có cả hai thì báo `placeholder`; key trong snapshot thắng env cùng tên. Bổ sung vào fixture Spring một placeholder trỏ tới biến môi trường và so khớp kết quả hai client.

## Các vấn đề về độ tin cậy và trải nghiệm sử dụng

### 3. Express: cài logging sai thời điểm thì mất toàn bộ log mà không báo lỗi

Trên Express, `install()` gọi `app.use(...)`. Nếu ứng dụng gọi `installHttpLogging(app)` sau `app.init()`, middleware nằm sau router của Nest và không bao giờ chạy. Kết quả đo: lời gọi không báo lỗi, response không có `x-request-id` và có 0 dòng log. Fastify cùng kịch bản vẫn ghi log. Khi ứng dụng quên gọi `installHttpLogging`, interceptor không tìm được context và cũng bỏ qua log mà không cảnh báo. [HttpLogLifecycle.install](../src/logging/http-lifecycle.ts#L44) · [HttpLogInterceptor](../src/logging/interceptor.ts#L12)

**Hướng xử lý.** Trong `install()`, phát hiện ứng dụng Express đã init và ném lỗi có hướng dẫn. Thêm cảnh báo một lần qua `AppLogger` khi interceptor gặp request HTTP mà lifecycle chưa được cài, hoặc khi `onApplicationBootstrap` chạy mà `installed` vẫn là `false`.

**Nghiệm thu.** Test Express gọi cài đặt sau `app.init()` nhận lỗi rõ ràng. Test ứng dụng không gọi cài đặt ghi đúng một cảnh báo. Luồng cài đặt đúng không phát sinh cảnh báo.

### 4. Nội dung log nằm ở hai trường khác nhau trong JSON

`AppLogger.info()` và các phương thức cùng loại đưa nội dung vào `msg` của Pino. `logger.emit('error', 'finance.trend.failed', { message })`, cách được USAGE hướng dẫn cho sự kiện tùy chỉnh, giữ nội dung ở trường `message`. [AppLogger.write](../src/logging/logger.ts#L55)

```json
{"level":30,"event":"application.log","service":"s","msg":"app message"}
{"level":50,"message":"custom event message","event":"finance.trend.failed","service":"s"}
```

Pipeline log map theo `msg` sẽ thấy sự kiện tùy chỉnh không có nội dung. Text không bị ảnh hưởng vì formatter đọc cả hai.

**Hướng xử lý.** Chuyển `message` dạng chuỗi sang `msg` cho mọi event, hoặc ghi rõ trong USAGE rằng sự kiện tùy chỉnh dùng `message`. Cách thứ nhất thay đổi đầu ra JSON, nên đưa vào ghi chú phát hành của phiên bản kế tiếp.

**Nghiệm thu.** Test JSON cho `info()` và `emit()` có cùng trường chứa nội dung. Test Text giữ nguyên định dạng hiện tại.

### 5. Lỗi cấu hình Config Client không cho biết nguyên nhân

Mọi lỗi trong `normalizeOptions` đều thành `SpringCloudConfigError('options')` với message `Spring Cloud Config: options`. Mã này bao gồm nhiều nguyên nhân khác nhau: tên hoặc profile chứa ký tự không hợp lệ, `SPRING_CLOUD_CONFIG_ENABLED` không phải `true`/`false`, URI có credential, gửi credential qua HTTP tới host không phải loopback, timeout ngoài khoảng, header trùng với header thư viện tự đặt. Ví dụ `headers: { Accept: 'application/json' }` bị từ chối vì trùng không phân biệt hoa thường với header `accept` mặc định. Người vận hành không phân biệt được các trường hợp này từ log startup. [normalizeOptions](../src/config-client/options.ts#L77)

**Hướng xử lý.** Thêm trường `reason` ổn định và không chứa secret vào `SpringCloudConfigError`, ví dụ `insecure-credentials`, `header-conflict`, `invalid-profile`, và đưa vào message. Giữ nguyên `code` để không ảnh hưởng code đang bắt lỗi. Truyền `reason` qua `onDiagnostic`.

**Nghiệm thu.** Mỗi nhánh từ chối trong `normalizeOptions` có test kiểm tra `code === 'options'` và `reason` tương ứng. Message không chứa password, token hoặc giá trị header.

### 6. Lệch version giữa hai pha tải không được thử lại

Bản sửa trước chọn dừng startup với mã `response` khi phản hồi `default` và phản hồi profile hoạt động có `version` khác nhau. USAGE đã ghi hành vi này. Tuy vậy, lỗi không được thử lại kể cả khi ứng dụng bật `retry` và còn thời gian trong `deadlineMs`. Một commit vào repository cấu hình đúng lúc pod khởi động sẽ làm pod lỗi dù lần tải tiếp theo, vài trăm mili giây sau, sẽ nhất quán. [ConfigLoader.snapshot](../src/config-client/client.ts#L84)

**Hướng xử lý.** Khi lệch version, tải lại cả cặp theo cấu hình `retry` và trong giới hạn `deadlineMs`. Chỉ dừng startup với mã `response` khi hết lượt thử. Cập nhật câu tương ứng trong USAGE.

**Nghiệm thu.** Test lệch version ở lần đầu và khớp ở lần hai, có bật `retry`, trả snapshot `remote` với version mới. Test không bật `retry` giữ hành vi hiện tại. Test lệch liên tục dừng startup trong `deadlineMs`.

### 7. Bộ đối chiếu với Spring không tái lập được

[compare.cjs](../test/fixtures/spring-config/compare.cjs) là kiểm tra duy nhất so khớp hành vi với Spring Cloud Config 4.3.0. Script đọc `target/classpath.txt` gồm đường dẫn tuyệt đối tới bộ cache Maven trong `/private/tmp/nest-config-m2`. Thư mục này đã bị hệ điều hành dọn, nên script không chạy được trên máy rà soát. Máy hiện không có `mvn` để dựng lại, script không nằm trong `npm test` hay [CI](../.github/workflows/verify.yml), và [MAINTAINING.md](MAINTAINING.md) không có hướng dẫn chạy. Vấn đề 2 không bị phát hiện một phần vì không có quy trình chạy và mở rộng bộ đối chiếu thường xuyên.

**Hướng xử lý.** Thêm script dựng classpath từ [pom.xml](../test/fixtures/spring-config/pom.xml) vào thư mục trong repository đã được ignore, kèm hướng dẫn trong MAINTAINING.md. Thêm job CI riêng với Java 17 và cache Maven, chạy khi thay đổi `src/config-client` hoặc fixture.

**Nghiệm thu.** Trên một máy sạch có JDK 17 và Maven, một lệnh được ghi trong MAINTAINING.md chạy hết `compare.cjs`. Job CI chạy được trên pull request đổi `src/config-client`.

## Các mục đã kiểm tra, chưa phát hiện vấn đề

- **Nhận diện địa chỉ blockchain.** Đã đọc lại toàn bộ module. Checksum Base58Check, phân biệt bech32/bech32m theo phiên bản witness, độ dài chương trình witness, EIP-55 và thứ tự nhận diện TRON trước Solana đều đúng hợp đồng đã công bố.
- **Luồng tải hai pha `default` rồi profile hoạt động.** Fixture `activation` cho thấy Spring cũng giữ nguồn của pha `default`, nên việc trộn hai pha tương đương với Spring.
- **Thứ tự ưu tiên option trong code trước biến môi trường** cho `name`, `profiles` và `labels` là lựa chọn đã ghi trong USAGE.
- **Sáu vấn đề của bản rà soát trước** đã được sửa: stack từ `NestLoggerAdapter` gộp vào một trường `err.stack`, chế độ env-only dùng `forSnapshot(createEnvView())`, diagnostic bất đồng bộ được bắt lỗi, `engines` là `>=22.12.0` và CI chạy cả 22.12.0, env view kiểm tra `Object.hasOwn`.

## Ghi chú nhỏ

- Workflow CI vẫn kích hoạt khi push lên nhánh `fix/nest-logger-buffer-flush`, nhánh của PR #2 đã merge. Có thể bỏ khỏi `on.push.branches`. [verify.yml](../.github/workflows/verify.yml#L6)
