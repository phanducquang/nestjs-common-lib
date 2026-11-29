# Kế hoạch NestJS AOP Logging

## Mục tiêu và phạm vi
- Package `@internal/nestjs-aop-log` (tên tạm), NestJS 11, Node >=22, TypeScript, Fastify ưu tiên, Express tương thích qua adapter. Không xây AOP tổng quát, database log, hay distributed tracing tự chế.
- Tự động log HTTP started/completed (một terminal event/request), status cuối, duration monotonic, outcome success/client_error/server_error/aborted, requestId, controller/handler nếu có. Không log body, query, headers, error message/stack mặc định. Không nhận requestId từ bên ngoài mặc định; cho phép opt-in với kiểm tra định dạng. Không gọi requestId là traceId chuẩn.
- Logger injectable và AsyncLocalStorage; writer synchronous contract, không làm hỏng request nếu writer ném lỗi; stdout JSON mặc định, custom adapter (Pino etc). Không log trực tiếp DB. Không bảo đảm delivery khi process crash.
- Exclude exact paths; slow threshold; `forRoot` / `forRootAsync`; public API; một registration mỗi app; HTTP only. SSE log khi kết thúc/ngắt, không giới hạn timeout.

## Kiến trúc
- Context service singleton (ALS), HTTP lifecycle component đăng ký sớm trước app.init/listen qua `app.get(HttpLogLifecycle).install(app)` hoặc helper. Express app.use; Fastify onRequest hook. Explicit bootstrap được chọn thay vì middleware route wildcard để bao phủ 404, malformed body và Guard. Interceptor toàn cục APP_INTERCEPTOR chỉ bổ sung metadata/lỗi, không ghi completion. Native response finish/close dedup; closure giữ context, raw status, không ghi status giả khi chưa gửi headers.
- Module options + injection tokens, logger writer, context API, interceptor, lifecycle, public exports. Nest packages/rxjs là peers; dependencies dev cho test.
- `requestId` response header x-request-id, chỉ dùng inbound ID nếu trust opt-in. Không serialize request/response raw.

## Các phase và acceptance criteria
- [x] P0: PLAN.md, scaffold, dependency policy, gitignore, Graphify G0.
- [x] P1: options, ALS, logger, HTTP lifecycle, interceptor, module; unit test; Graphify G1.
- [x] P2: integration Express/Fastify: 200, 201, 400 validation, 403 guard, 404, 500, malformed JSON, concurrent context, excluded path, writer error, aborted connection, no duplicate; Graphify G2 sau integration/release config.
- [x] P3: README, CI test/build/pack and protected tag publish, npm hosted/group, credentials masked, version matching, private CA guide. Không publish thật khi chưa có registry/credentials; `npm pack --dry-run` để xác nhận artifact. Nest 10 compatibility ngoài phạm vi MVP.
- [ ] P4 (future): benchmark production, optional sampling, body logging allowlist/redaction (opt-in), OpenTelemetry integration W3C, version matrix.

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
