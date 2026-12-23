# Kế hoạch NestJS Common Lib

## Thống kê lượt truy cập (0.6.0)

Xem [ACCESS-STATS-PLAN.md](docs/ACCESS-STATS-PLAN.md) để xem lý do chọn OpenTelemetry Logs, ClickHouse và Grafana, thiết kế và kết quả kiểm thử. Bản 0.6.0 thêm module `access-stats`, `HttpLogLifecycle.onRequestCompleted()` và nâng Node.js tối thiểu lên 22.15.0.

## Module hoá tính năng (0.5.0)

Mỗi tính năng nằm trong `src/<feature>/` và có đường import riêng `@internal/nestjs-common-lib/<feature>`. Logging chuyển từ `src/` vào `src/logging/`, hành vi không đổi. Root vẫn export ba tính năng đã có, còn import thẳng vào `dist/` bị chặn. Quy tắc thêm tính năng nằm trong [AGENTS.md](AGENTS.md#cấu-trúc-module).

## Spring Cloud Config với @nestjs/config (0.4.0)

Xem [SPRING-CLOUD-CONFIG-NESTJS-CONFIG-PLAN.md](docs/SPRING-CLOUD-CONFIG-NESTJS-CONFIG-PLAN.md) để xem thiết kế, kết quả đối chứng Java và kết quả kiểm thử. Bản 0.4.0 thêm source dùng chung cho `registerAs` (`bind` theo schema `cfg`, `namespace`, `map`), `SpringCloudConfigModule.forSource()`, biến môi trường ưu tiên hơn Config Server như Spring Boot, và quyết định env view lúc provider chạy.

## Logging Migration Parity (0.3.0)

Xem [LOGGING-MIGRATION-PARITY-PLAN.md](docs/LOGGING-MIGRATION-PARITY-PLAN.md) để xem thiết kế và tiêu chí nghiệm thu. Bản 0.3.0 triển khai request-scoped bindings, HTTP metadata cho JSON và text, chế độ object-first, policy exception và cấu hình query lúc khởi động.

## Kế hoạch Logging Enhancement

Xem [LOGGING-ENHANCEMENT-PLAN.md](docs/LOGGING-ENHANCEMENT-PLAN.md) — mở rộng logging tương thích NestJS Logger; không refactor hiệu năng.

`@internal/nestjs-common-lib` cung cấp các module hạ tầng có thể dùng lại giữa các dự án NestJS 11 chạy trên Node.js 22 trở lên. Ứng dụng đăng ký module theo nhu cầu. Phạm vi hiện tại gồm ghi log HTTP, log ứng dụng và đọc cấu hình từ Spring Cloud Config Server.

## Kế hoạch tích hợp Pino

Pino xử lý log HTTP và log ứng dụng. `format` chọn đầu ra JSON hoặc text kiểu Spring. [Thiết kế chuyển đổi và kiểm chứng](docs/PINO-SPRING-TEXT-PLAN.md)

## Kế hoạch Spring Cloud Config Client

Thiết kế module cấu hình dùng chung Spring Cloud Config Server với các service Java, gồm hợp đồng HTTP, bootstrap NestJS, thứ tự ưu tiên, xử lý lỗi và bộ kiểm thử đối chứng. [Kế hoạch triển khai chi tiết](docs/SPRING-CLOUD-CONFIG-CLIENT-PLAN.md)

## Phạm vi module logging
- Hỗ trợ Fastify và Express qua adapter. Ví dụ sử dụng ưu tiên Fastify.
- Tự động log HTTP started/completed (một terminal event/request), status cuối, duration monotonic, outcome success/client_error/server_error/aborted, requestId, controller/handler nếu có. Không log body, query, headers, error message/stack mặc định. Không nhận requestId từ bên ngoài mặc định; cho phép opt-in với kiểm tra định dạng. Không gọi requestId là traceId chuẩn.
- Logger injectable và AsyncLocalStorage. Pino lọc mức và che dữ liệu trước khi ghi JSON hoặc text. `destination.write(line)` nhận dòng đã định dạng và lỗi đồng bộ được cô lập khỏi request.
- Exclude exact paths; slow threshold; `forRoot` / `forRootAsync`; public API; một registration mỗi app; HTTP only. SSE log khi kết thúc/ngắt, không giới hạn timeout.

### Kiến trúc logging
- Context service singleton (ALS), HTTP lifecycle component đăng ký sớm trước app.init/listen qua `app.get(HttpLogLifecycle).install(app)` hoặc helper. Express app.use; Fastify onRequest hook. Explicit bootstrap được chọn thay vì middleware route wildcard để bao phủ 404, malformed body và Guard. Interceptor toàn cục APP_INTERCEPTOR chỉ bổ sung metadata/lỗi, không ghi completion. Native response finish/close dedup; closure giữ context, raw status, không ghi status giả khi chưa gửi headers.
- Module options + injection tokens, logger writer, context API, interceptor, lifecycle, public exports. Nest packages/rxjs là peers; dependencies dev cho test.
- `requestId` response header x-request-id, chỉ dùng inbound ID nếu trust opt-in. Không serialize request/response raw.

### Các giai đoạn triển khai logging
- [x] P0: PLAN.md, scaffold, dependency policy, gitignore, Graphify G0.
- [x] P1: options, ALS, logger, HTTP lifecycle, interceptor, module; unit test; Graphify G1.
- [x] P2: integration Express/Fastify: 200, 201, 400 validation, 403 guard, 404, 500, malformed JSON, concurrent context, excluded path, writer error, aborted connection, no duplicate; Graphify G2 sau integration/release config.
- [x] P3: README, CI test/build/pack and protected tag publish, npm hosted/group, credentials masked, version matching, private CA guide. Không publish thật khi chưa có registry/credentials; `npm pack --dry-run` để xác nhận artifact. Nest 10 compatibility ngoài phạm vi MVP.
- [ ] P4 (future): benchmark production, optional sampling, body logging allowlist/redaction (opt-in), OpenTelemetry integration W3C, version matrix.

## Kế hoạch định dạng access log dạng văn bản

`LoggingModule.forRoot()` và `forRootAsync()` mặc định dùng `format: 'text'` và ghi một dòng access log lúc request kết thúc. Đặt `logRequestStart: true` để thêm dòng bắt đầu. Chọn `format: 'json'` để dùng JSON, mặc định ghi cả hai sự kiện HTTP ở chế độ đó. Cả hai định dạng đi qua Pino và có thể chuyển đầu ra sang `destination`.

### Định dạng đầu ra

```text
2026-12-03T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][customer@example.test(user-42)][GET /fin-knowledge/finance/trend-industry][125ms]
2026-12-03T09:02:24.345Z  INFO 1 --- [fin-knowledge] [req:6e0d5d1a-ef45-4481-acc4-ac0bc4596943] HttpLogLifecycle                         : [200][anonymous(-1)][GET /fin-knowledge/v2/news/info][384ms]
```

| Thành phần | Giá trị |
| --- | --- |
| Timestamp, level, PID | ISO 8601 UTC, level viết hoa và canh cột, PID lấy từ `process.pid` |
| Tên ứng dụng | Lấy từ `serviceName` |
| Ô tương ứng với tên thread trong mẫu | Dùng `req:<requestId>` để đối chiếu với header `x-request-id` |
| Tên logger | Mặc định `HttpLogLifecycle`, có thể đặt qua `loggerName` |
| Status và thời gian | Status thực tế của response và `durationMs` làm tròn đến mili giây khi hiển thị |
| Danh tính | `name(id)` do ứng dụng cung cấp hoặc `anonymous(-1)` |
| Method và path | Method và đường dẫn thực tế, loại query string như hiện tại |

### Các bước triển khai

- [x] Thêm tùy chọn và formatter stdout trong `AppLogger`. Định dạng dòng access log từ `http.request.completed` hiện có. Dùng cùng phần đầu dòng cho `application.log` và sự kiện bắt đầu khi được bật, với nội dung phù hợp từng sự kiện. Giữ mức `WARN` cho 4xx, request chậm hoặc ngắt kết nối, và `ERROR` cho 5xx đã hoàn tất.
- [x] Thêm `resolvePrincipal(request)` tùy chọn, đồng bộ, trả về `{ name, id }` lấy từ danh tính đã được middleware hoặc guard xác minh. Gọi lúc tạo bản ghi kết thúc với request Express hoặc wrapper Fastify tương ứng để đọc được danh tính kể cả khi guard chặn trước controller. Nếu thiếu danh tính, dữ liệu không hợp lệ hoặc resolver ném lỗi, dùng `anonymous(-1)`. Ứng dụng chỉ trả về email nếu chủ động chọn ghi email. Không đọc token hoặc header xác thực để suy ra danh tính.
- [x] Giữ một bản ghi kết thúc mỗi request bằng cơ chế `finish`/`close` hiện có. Với ngắt kết nối trước khi gửi headers, in `[ABORTED]` ở ô status. Nếu ngắt sau khi gửi status, giữ status đó và thêm `[aborted]` cuối dòng. Với trường hợp khác thiếu status, in `[-]`. Chuyển ký tự xuống dòng, ký tự điều khiển và dấu phân cách trong giá trị động sang dạng an toàn để mỗi sự kiện chiếm đúng một dòng.
- [x] Kiểm thử formatter theo từng dòng mẫu và chạy integration trên cả Express lẫn Fastify. Bao phủ 200 có danh tính và anonymous, 401/403 bị guard chặn, 404, 500, request chậm, ngắt trước/sau headers, request đồng thời và dữ liệu chứa ký tự xuống dòng. Kiểm tra hồi quy mặc định JSON, `writer` tùy chỉnh, `excludePaths` và header `x-request-id`.
- [x] Cập nhật README với cấu hình `format: 'text'` và ví dụ resolver từ auth guard.

Ngày 2026-12-03, `npm test` thoát `0` với 9/9 bài kiểm thử đạt. `npm pack --dry-run --json` thoát `0` và liệt kê 18 tệp, gồm formatter và khai báo TypeScript. `graphify update .` thoát `0`, tạo 181 node, 281 edge và 13 community.

## Graphify checkpoints
- G0: scaffold baseline; G1: core dependency/call graph; G2: test/release graph. Mỗi lần dùng Graphify CLI thực tế nếu có, ghi command, exit status, output; không thay bằng sơ đồ tự tạo rồi gọi là Graphify.
- Cài `uv tool install graphifyy`; kiểm tra CLI help. Chỉ chạy AST/local mode, không gửi source private tới external LLM. Loại node_modules, dist, secrets. Tham khảo https://github.com/Graphify-Labs/graphify . Nếu môi trường không cho install, ghi blocker và cung cấp cách chạy lại.

## Nexus / CI
- Tên và URL do user xác nhận, ví dụ `npm-hosted` (publish), `npm-group` (install), npm-proxy upstream. Không hardcode URL chưa biết; CI biến NEXUS_NPM_HOSTED/NEXUS_NPM_GROUP và NEXUS_NPM_AUTH (Basic Base64) hoặc dùng npm login bearer local; không commit credentials. CA nội bộ NODE_EXTRA_CA_CERTS, không disable TLS. Tag vX.Y.Z khớp package.json, npm ci, test, build, npm publish --registry. Không `private:true`. Lockfile bắt buộc CI.

## Nhật ký lần triển khai đầu
- P0: scaffold created, Node 22.16/npm 10.9.2. G0 blocked: `uv tool install graphifyy` exited nonzero (PyPI DNS failure); no graph generated. `npm install --ignore-scripts --fetch-retries=0` timed out; no lockfile or dependencies yet.
- P1: core source implemented; build/test pending npm dependencies. G1 blocked: `command -v graphify` absent following failed G0 install.
- P2: added Node test runner integration suites for Express and Fastify and core tests; JS/shell syntax checks passed. `npm test` failed during TypeScript build due to missing dependencies (`TS2307`, missing Node types); runtime tests did not execute. No claim of compatibility until tests pass. G2: checkpoint script exit 127 (Graphify missing).
- P3: added README, Nexus config generator and guard against accidental public registry publish. `npm pack --dry-run --json` returned 0 but contained only README and package.json (no dist). No lockfile or publish. Source draft created in a workspace without Git metadata.

## Xác minh MVP ngày 2026-11-29

- P0: tạo `package-lock.json`, `.gitignore` và `.graphifyignore`. `npm ci --offline --no-audit` thoát `0`, cài 155 package từ cache đã tải theo lockfile. G0 khởi tạo từ bản mã nguồn hiện có bằng `graphify extract . --code-only`, thoát `0`, tạo 137 node, 222 edge và 10 community.
- P1: bổ sung export `HttpLogLifecycle`, giữ cờ log mặc định khi option là `undefined` và so sánh ngưỡng chậm với thời gian đo trước khi làm tròn. G1 chạy `graphify update .`, thoát `0`, tạo 172 node, 256 edge và 12 community.
- P2: `npm test` thoát `0`, đạt 6/6 test trên Node 22.22.2 và NestJS 11.2.12. Cả Express và Fastify được kiểm tra thêm request ID opt-in, validation bằng pipe, SSE, ngắt kết nối trước và sau khi gửi headers, và cấu hình bất đồng bộ qua DI. G2 chạy `sh scripts/graphify-checkpoint.sh` gọi `graphify update .`, thoát `0`, tạo 173 node, 257 edge và 12 community.
- P3: thêm `.gitlab-ci.yml`. Job verify chạy `npm ci`, build/test và đóng gói. Job publish nhận đúng tarball đã kiểm tra và yêu cầu protected tag khớp phiên bản. YAML, shell, kiểm tra tag và chặn registry sai đã được xác minh cục bộ. `npm pack --dry-run --json` và `npm pack --json` thoát `0`, cho cùng danh sách 16 tệp, gồm JavaScript, khai báo TypeScript và README. API public tải được từ tarball đã giải nén.
- Phát hành trên hạ tầng thật còn chờ GitLab, scope chính thức, URL và quyền truy cập Nexus. `npm publish --dry-run` với tarball và cấu hình giả lập thoát `0`, chọn đúng URL hosted giả lập. Chưa chạy pipeline trên GitLab hoặc publish lên registry.
