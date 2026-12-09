# Logging Enhancement — kế hoạch triển khai

Baseline: `b614e6230f413b5da7c722edbdc802ee5ae75610`. Giữ NestJS 11, Node >=22, Pino, Fastify/Express và Spring Cloud Config. Không refactor hiệu năng, không thêm nestjs-pino/pino-http/pino-pretty; không đổi schema HTTP sang pino-http.

## Hợp đồng
- L01: AppLogger.withContext(name) trả facade bất biến dùng chung backend, context xuất hiện trong JSON và nhãn Text application log; HTTP vẫn dùng loggerName. Không setContext trên singleton.
- L02: colorize (false mặc định), chỉ ANSI cho level Text; JSON không thêm ANSI.
- L03: excludePaths nhận string exact hoặc RegExp, so khớp path bỏ query; clone regex, reset lastIndex cho g/y; vẫn giữ request ID/ALS và application log.
- L04: mặc định stdSerializers.errWithCause, giữ nested cause và custom properties; Text in stack/cause trên dòng thụt lề sau redaction; HTTP access vẫn chỉ có errorType.
- L05: splitErrorStream (false mặc định), trace/debug/info/warn -> stdout, error/fatal -> stderr, không duplicate; không kết hợp custom destination với split.
- L06: NestLoggerAdapter implements LoggerService, export/provider opt-in app.useLogger(), bufferLogs; hỗ trợ message string/object/Error, context, stack và optional params; không thay đổi global logger tự động.
- L07: bindings static, application fields ưu tiên hơn bindings, reserved system keys được bảo vệ, không duplicate JSON keys. Không thêm bindings vào phần access Text; application Text có fields. Redaction áp dụng trước định dạng.
- L08: AppLogger.fatal và verbose (Pino trace); trace/fatal level và silent; giữ default debug; fatal không exit.
- Không tự động thêm full request metadata hoặc đổi timestamp/timezone; không hỗ trợ toàn bộ Pino transport hay PinoLogger API.

## Phase và nghiệm thu
- [ ] G-LE0: lưu kế hoạch; npm ci/npm test baseline; graphify query nếu graph có sẵn.
- [ ] G-LE1: L03/L04/L07/L08; unit test regex g/y, nested cause, bindings collision, level filtering.
- [ ] G-LE2: L01/L06; test context đồng thời, Nest Logger startup, error stack, object/params và request correlation.
- [ ] G-LE3: L02/L05; kiểm tra ANSI, stream routing và không mất/duplicate event, destination compatibility.
- [ ] G-LE4: npm test toàn bộ, migration smoke test, npm pack, cập nhật README/USAGE, version 0.2.0 (không publish). Graphify update tại mỗi mốc nếu có CLI.

## Nhật ký
- 2026-12-09: baseline main b614e62; 23 test pass được ghi trong tài liệu cũ, chưa chạy lại. GitHub connector cho phép chỉnh source nhưng môi trường shell không phân giải DNS github.com/npm registry và không có graphify CLI hoặc graphify-out. Baseline test/graph bị chặn; không giả lập kết quả.
- G-LE1: commit 5bba6ef — implementation L03/L04/L07/L08 và unit tests đã viết; chưa chạy được test/Graphify (thiếu deps/CLI, DNS).
- G-LE2: commit e13d627 — implementation L01/L06, export adapter, facade và test Nest/Fastify; chưa chạy được test/Graphify.
- G-LE3: commit 43b7b33 — implementation L02/L05, nested cause text và test output routing/redaction; chưa chạy được test/Graphify.
- G-LE4: cập nhật README/USAGE, thêm HTTP regex integration cho Express/Fastify, chuẩn bị version 0.2.0 đồng bộ lockfile. Chưa có runtime verification; không đánh dấu phase nghiệm thu hoàn thành. PR cần chạy npm ci, npm test, npm pack --dry-run và graphify update . trong môi trường có dependencies/CLI trước merge. Không publish Nexus.

- 2026-12-09: user báo integration test `Nest bootstrap and native Logger use the adapter with Fastify request correlation` fail tại assertion log `inside`. NestJS 11 HTTP app tự flush startup buffer tại `listen()`, còn test chỉ `init()` và `inject()`. Bổ sung `app.flushLogs()` trước request, kiểm tra startup log trước request và kiểm tra riêng số log, context, requestId. Cập nhật README/USAGE. Chưa chạy lại runtime test hoặc Graphify; cần xác nhận trên máy có dependencies/CLI. Không sửa production source hoặc version.
