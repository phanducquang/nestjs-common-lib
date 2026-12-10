# Kế hoạch nâng cấp logging: tương thích migration nestjs-pino

- Ngày lập: 2026-12-10 (GMT+7).
- Trạng thái: PROPOSED / REVIEW ONLY. Chưa triển khai, chưa xác nhận thiết kế bằng test.
- Repository: https://github.com/phanducquang/nestjs-common-lib
- Baseline: main @ [ba25f7381c4fba0f8b1a431371ffa7d74fde2a7b](https://github.com/phanducquang/nestjs-common-lib/commit/ba25f7381c4fba0f8b1a431371ffa7d74fde2a7b), package 0.2.1, commit 10/12/2026 08:15 GMT+7.
- Phiên bản mục tiêu đề xuất: 0.3.0, một PR triển khai (có thể chia commit theo phase).
- Đối tượng review: maintainer hoặc AI reviewer độc lập. Các API trong tài liệu này là đề xuất, không phải API đã phát hành.

## 1. Context, yêu cầu và dữ liệu đầu vào

### 1.1. Bối cảnh ứng dụng

Chain Integration Service (NestJS 11 + Fastify) đang chuyển từ nestjs-pino / pino-http / pino-pretty sang @internal/nestjs-common-lib. Common Lib có HTTP lifecycle, request correlation, Native Nest Logger adapter, Pino backend, Spring-style text và JSON. Mục tiêu migration là giữ thông tin có giá trị vận hành, giảm sửa Controller/Service/Guard/KafkaConsumer, không sao chép máy móc mọi hành vi của nestjs-pino.

Cấu hình cũ: pinoHttp.quietReqLogger=false; level info production/debug ngoài production; pino-pretty local timestamp, singleLine, context; mixin application/environment; serializers req={id,method,url,remoteAddress}, res={statusCode}, err=errWithCause; genReqId ưu tiên x-request-id rồi UUID; ignore /health và /^\/fw(\/|$)/; multistream stdout/stderr (error/fatal). LoggerErrorInterceptor của nestjs-pino gắn exception vào response logger. LoggerContextMiddleware khởi tạo req.customProps={} và gọi pino.assign(req.customProps). InternalAuthGuard gán request.caller và pino.assign({caller}) sau xác thực. Nơi khác dùng Logger từ @nestjs/common theo signature object-first.

Bootstrap ứng dụng được cung cấp: tạo bootstrap logger -> Logger.overrideLogger -> ConfigurationServiceLoader.fetchAndApplyConfig() -> NestFactory.create(AppModule, FastifyAdapter({trustProxy,bodyLimit,logger:false,genReqId}), {logger,rawBody:true}) -> global prefix api -> app.useLogger -> interceptors/filter -> middleware -> forwarder routes -> Swagger -> listen. Trong migration dùng NestLoggerAdapter, bufferLogs/flushLogs và installHttpLogging(app) trước đăng ký route/init/listen. Giữ config loader, guard nghiệp vụ, filter, Fastify, forwarder. genReqId cũ không tương đương hoàn toàn với Common Lib; nếu còn sử dụng FastifyRequest.id phải kiểm tra riêng. Không thay đổi cơ chế xác thực.

### 1.2. Log quan sát được trước migration (rút gọn, ẩn ID/IP/host và query value)

~~~text
[2026-12-10 10:27:50.735] WARN: 8 --- [chain-integration-service] [HttpExceptionFilter] : GET /api/v1/dataleak-explorer/search?q=<masked>&size=50 rejected with 400: size must not be greater than 10 {"req":{"id":"req-A","method":"GET","url":"/api/v1/dataleak-explorer/search?q=<masked>&size=50","remoteAddress":"<peer-ip>"},"statusCode":400}
[2026-12-10 10:27:50.735] INFO: 8 --- [chain-integration-service] [] : request errored {"req":{"id":"req-A","method":"GET","url":"/api/v1/dataleak-explorer/search?q=<masked>&size=50","remoteAddress":"<peer-ip>"},"res":{"statusCode":400},"responseTime":1}
    err: {type: "Object", message: "Bad Request Exception", stack: "...ValidationPipe...", response: {message: ["size must not be greater than 10"],error:"Bad Request",statusCode:400},status:400,name:"BadRequestException"}
[2026-12-10 10:31:23.948] INFO: 8 --- [chain-integration-service] [KafkaConsumer] : kafkajs: Response Heartbeat(key: 12, version: 3) {"kafka":{"timestamp":"2026-12-10T10:31:23.948Z","logger":"kafkajs","broker":"<broker>","clientId":"chain-integration-service","error":"The group is rebalancing, so a rejoin is needed","correlationId":75970,"size":10}}
~~~

Log cũ là dữ liệu quan sát từ người dùng, không phải output đã tái tạo trong repository. Stack rút gọn, không sao chép toàn bộ log production. Source HttpExceptionFilter và KafkaConsumer của ứng dụng chưa được cung cấp, nên không khẳng định chính xác mọi signature hoặc cách filter ghi exception.

Các code mẫu có trong trao đổi:

~~~ts
request.caller = caller;
this.pino?.assign({ caller });
this.logger.log({ caller, ip: request.ip }, `Accepted ${request.method} ${request.url} from ${caller}`);
// Kafka object-first là ví dụ đại diện cần xác minh:
this.logger.log({ kafka }, message);
~~~

### 1.3. Yêu cầu đã chốt

| ID | Hạng mục | Phạm vi |
| --- | --- | --- |
| P1 | Request-scoped bindings | Tương đương mục tiêu PinoLogger.assign(), dùng ALS hiện có |
| P2 | HTTP request metadata | Method/path, remote address tùy chọn, tự động vào application logs |
| P3 | HTTP access enrichment | Request bindings / request metadata opt-in, cả JSON và Text |
| P4 | Structured logger compatibility | Object-first opt-in cho migration, không đổi native mode mặc định |
| P5 | HTTP exception logging | Policy status/stack, tránh ghi trùng; xác định rõ phạm vi capture |
| Q | Query string logging | Bật/tắt bằng remote config, mặc định false, có giới hạn an toàn |
| OUT | Timestamp format (P6 của đề xuất ban đầu) | Loại khỏi kế hoạch; giữ ISO UTC hiện tại |

Không refactor hiệu suất đã hoãn; không thêm dependency nếu không cần; không sửa blockchain address; không thay đổi core Spring Cloud Config Client hoặc thêm runtime refresh; không publish Nexus/merge main trong giai đoạn lập kế hoạch. Các quyết định chi tiết dưới đây cần reviewer xác nhận, không phải mọi quyết định đều do user chỉ định.

## 2. Baseline source đã đọc và gap analysis

Tất cả đường dẫn source trong bảng là ở baseline SHA nêu trên; khi review nhánh plan, src vẫn là baseline.

| File | Hành vi thực tế 0.2.1 | Gap |
| --- | --- | --- |
| [src/context.ts](../src/context.ts) | RequestContext có requestId, method, path, startedAt, excluded, controller/handler/errorType; ALS run/get/getRequestId | Chưa có assign/getBindings hoặc metadata |
| [src/logger.ts](../src/logger.ts) | AppLogger singleton; kiểm tra isLevelEnabled trước merge; global bindings + fields + event/timestamp/service/requestId; bỏ level/msg; Pino emit; withContext immutable facade | Chưa merge request-scoped metadata, cần tránh sai context với explicit requestId |
| [src/options.ts](../src/options.ts) | normalizeOptions, normalizeBindings, reserved keys, redact, regex exclusions, principal resolver; forRootAsync factory đã có | Thêm option opt-in và validate tập trung |
| [src/http-lifecycle.ts](../src/http-lifecycle.ts) | Fastify onRequest / Express middleware; header ID; raw URL bỏ query; WeakMap raw request; finish/close dedup; start log trước context.run; terminal closure giữ ctx, resolvePrincipal(adapterRequest) | Không lấy remoteAddress, không có query option, không enrich từ ctx, không giữ exception |
| [src/interceptor.ts](../src/interceptor.ts) | APP_INTERCEPTOR dùng lookup raw req rồi ALS; catchError chỉ đặt errorType | Không bắt lỗi Guard trước interceptor, parser/router lỗi ngoài Nest handler |
| [src/nest-logger.adapter.ts](../src/nest-logger.adapter.ts) | Message string -> msg; object -> data; args -> params; cuối string -> context; Error/explicit stack xử lý riêng | Object-first metadata không flatten, signature mơ hồ |
| [src/pino-writer.ts](../src/pino-writer.ts) | Pino 10.4.x, errWithCause, errorWithStack symbol, redact trước text, split stdout/stderr, Text parse JSON | Phải giữ bảo mật/redaction; kiểm tra stack/cause mới |
| [src/text-formatter.ts](../src/text-formatter.ts) | ISO UTC prefix, req ID, class context, HTTP compact [status][principal][method path][duration], application JSON attributes + stack | HTTP branch bỏ attributes, cần suffix có kiểm soát |
| [src/module.ts](../src/module.ts), [src/index.ts](../src/index.ts) | Global providers, LoggingModule.forRoot/forRootAsync, public exports | Wiring option/new types; không request-scoped DI |
| [src/config-client/module.ts](../src/config-client/module.ts), [src/config-client/snapshot.ts](../src/config-client/snapshot.ts) | Snapshot khi startup, get(key) giữ JSON type, env-only khi thiếu SPRING_CONFIG_IMPORT, không runtime refresh | Đọc toggle bằng factory, không gọi remote trong hot path |

Hiện có request ID, class context, stack/cause serialization, structured fields trực tiếp qua AppLogger, stdout/stderr, redaction, slow/aborted handling. Kafka background logs hoạt động nhưng Native Logger object-first giữ data/params thay vì kafka root field. HTTP access log 4xx WARN thay vì INFO cũ là hành vi chủ đích, giữ nguyên. Remote IP chưa có; request URL chỉ path trong access log. App message do ứng dụng tự tạo vẫn có thể chứa query. Việc tắt query trong lib không thể tự xóa query trong arbitrary message.

CI baseline: [run 48446829378](https://github.com/phanducquang/nestjs-common-lib/actions/runs/48446829378) status success (đã kiểm tra qua GitHub API); workflow Node 22.12.0 và 22, npm ci/test/pack. Không chạy test mới cho tài liệu này. Graphify CLI/graph không truy cập được trong phiên GitHub connector; đọc trực tiếp source theo AGENTS.md. Không claim đã chạy Graphify.

## 3. Hợp đồng API dự kiến (để review)

~~~ts
export interface RequestMetadataOptions {
  method?: boolean;
  path?: boolean;
  remoteAddress?: boolean; // socket peer, không phải client qua proxy
  clientIp?: boolean;      // adapter-validated IP, opt-in riêng
  queryString?: boolean;   // lấy remote config; false mặc định
  queryAllowlist?: readonly string[]; // chỉ giá trị của key được phép
  maxQueryLength?: number; // đề xuất 2048 ký tự cho dữ liệu đã giới hạn/sanitize
}
export interface HttpExceptionLoggingOptions {
  enabled?: boolean;
  minStatusCode?: number;   // mặc định 500, 400..599
  includeStack?: boolean;  // mặc định false, explicit true để có stack
}
export interface LoggingOptions {
  // ...existing fields giữ nguyên
  requestMetadata?: RequestMetadataOptions;
  includeRequestBindingsInAccessLog?: boolean;
  legacyObjectFirst?: boolean;
  exceptionLogging?: HttpExceptionLoggingOptions;
}
~~~

Tất cả option mới mặc định tắt; riêng minStatusCode/includeStack có ý nghĩa khi exceptionLogging.enabled=true. Không bật method/path cho application logs mặc định (HTTP access vốn đã có method/path). Không thêm mandatory field vào RequestContext công khai. Validate type boolean, allowlist, maxQueryLength (integer dương, hard cap đề xuất 8192) và status ở normalizeOptions; cấu hình lỗi phải fail rõ hoặc fail closed theo policy remote ở mục 6. Các option/types public được export từ src/index.ts nếu cần. Không đổi default format, severity, request-ID trust, slowThreshold, redact, exclusions hoặc timestamp.

## 4. Thiết kế theo từng hạng mục

### P1 — Request-scoped log bindings

- Mở rộng RequestContext với bindings optional; khởi tạo lazy, một object riêng theo request, không key theo requestId (hai request có thể trùng inbound ID).
- TraceContextService.assign(fields: Readonly<Record<string,unknown>>): void và getBindings(): Readonly<Record<string,unknown>>. assign nhiều lần shallow merge, key mới nhất thắng; ngoài context no-op; getBindings trả shallow snapshot, không expose live store. Không deep clone, caller không mutate nested values sau assign. Không thêm singleton mutable metadata. Dùng existing ALS.
- Reuse normalizeBindings hoặc helper chuyên biệt; chặn reserved level/msg/message/event/timestamp/service/requestId/context/method/path/statusCode/durationMs/slow/outcome/controller/handler/errorType/principal/err; thêm req, res, query và __proto__, constructor, prototype cho request bindings để bảo vệ metadata/hạn chế prototype pollution. Tránh vô tình thay đổi global binding contract hiện hữu; dùng filter riêng nếu cần. Chỉ own enumerable keys. Validate input runtime an toàn; undefined policy đề xuất ignore (không xóa), null được giữ.
- AppLogger.emit giữ isLevelEnabled early return, lấy context một lần. Merge: global < request bindings < per-log fields < system fields. System req (khi bật) authoritative ở scope hiện tại, không cho request bindings giả mạo; xử lý collision req của application fields theo contract, ưu tiên metadata lib chỉ khi opt-in. Level/msg vẫn do Pino sở hữu. Redaction áp dụng sau merge. Không lấy bindings theo explicit requestId nếu khác ALS current; explicit ID trùng không chứng minh identity, lifecycle tuyệt đối dùng ctx từ closure, không ambient ALS.
- Áp dụng application/custom events, native Nest Logger, AppLogger.withContext, excluded paths (chỉ access bị exclude). Không tự gắn cho bootstrap/scheduled job ngoài context. Async tasks sinh trong request có thể giữ ALS sau response: đề xuất đóng context ở terminal và không enrich log sau terminal; giữ requestId correlation hiện hữu, assign no-op nếu closed. Cần test terminal race/stream. Không disable ALS toàn cục. Không thay đổi semantics run/get vốn có cho manual context.
- Tránh overhead khi không dùng: optional/lazy bindings, không deep clone mỗi emit; getBindings public snapshot tách với đọc nội bộ. Chỉ tối ưu phần mới, không benchmark/refactor pipeline cũ.

### P2 — HTTP request metadata và remote address

Đề xuất namespace req để gần schema cũ và giữ redaction path ổn định, nhưng chỉ lấy dữ liệu allowlisted:

~~~json
{"req":{"method":"GET","path":"/api/v1/dataleak-explorer/search","remoteAddress":"<peer-ip>","clientIp":"<trusted-client-ip>","query":{"q":"[Redacted]","size":"50"}}}
~~~

- requestId canonical vẫn ở top-level/prefix; không bắt buộc duplicate req.id; req.path thay req.url (không raw URL). query là object riêng, không nối query vào path. Dữ liệu req chỉ xuất hiện khi option tương ứng bật và có giá trị.
- Thu thập sớm trong lifecycle, từ req.method/url/socket.remoteAddress; Fastify clientIp từ request.ip, Express clientIp từ req.ip (đã qua trustProxy của app); không đọc X-Forwarded-For trực tiếp, không tự thay trustProxy. remoteAddress là peer socket, clientIp có thể khác; kiểm thử cả trusted/untrusted proxy. Không lưu raw request, headers/body/cookie hoặc token trong bindings. Chỉ lấy kiểu string/IP hợp lệ, giới hạn kích thước path/metadata phù hợp, không ném lỗi vào business.
- Metadata snapshot nằm trong ctx; AppLogger chỉ lấy đúng ctx. Không sử dụng genReqId của Fastify như source ID của Common Lib. Exclusion kiểm tra path đã bỏ query như hiện tại.
- Khi query tắt: không parse/store query, không đưa raw URL vào JSON/Text. Khi bật: parse bounded query (giới hạn raw input trước parse, giới hạn số keys, repeated values và output); dùng URLSearchParams hoặc API Node built-in; không throw với malformed encoding; xử lý repeated keys có giới hạn bằng array, safe own keys, bỏ prototype keys. Chỉ emit giá trị key trong allowlist; các key còn lại mask hoặc omit (đề xuất mask, bounded key names, không lưu giá trị raw). Denylist credential keys case-insensitive tối thiểu password/token/access_token/refresh_token/authorization/api_key/secret; denylist thắng allowlist; redact Pino req.query.* tùy app vẫn áp dụng. Query allowlist rỗng nghĩa không log giá trị. Review chính sách key names cũng có thể nhạy cảm; có thể chọn omit unknown keys thay mask. Truncation không được cắt một raw secret rồi log; nếu input quá giới hạn bỏ query hoặc marker an toàn, không echo input. Không log query từ body.
- Không thể sanitize arbitrary message tự động; HttpExceptionFilter hiện log request.url, phải đổi sang path an toàn hoặc dùng API metadata, kể cả khi toggle false. Không đảm bảo mọi query trong message do ứng dụng truyền biến mất. Test bằng sentinel secret.

### P3 — HTTP access log enrichment

- requestMetadata options áp dụng application và access log. includeRequestBindingsInAccessLog chỉ điều khiển request-scoped custom fields ở access log, default false. Không tự thêm global bindings vào compact Text suffix. JSON vẫn có global fields như baseline.
- Start log xảy ra trước context.run, terminal finish/close có thể ngoài ALS. Dùng ctx cụ thể trong lifecycle; không gọi ambient context.getBindings cho HTTP started/completed. Khi cần include bindings, lấy snapshot hiện tại từ closure trước terminal cleanup; không re-enter ALS tùy tiện. Start chỉ có metadata đã biết, không giả định caller đã xác thực. Completion có caller đã assign nếu bật.
- Giữ finish/close dedup, status real (headersSent), aborted, SSE, duration monotonic, errorType, resolvePrincipal, severity, exclusion. HTTP event fields ưu tiên trên bindings; không cho caller thay status/path/principal.
- JSON: req namespace và custom bindings ở root (giữ cùng shape với application logs). Text: giữ prefix/compact core, append JSON attributes chỉ dành cho enrichment đã bật, không append toàn bộ fields/global bindings. Cần xác định tập key rõ ràng tại emit/formatter, không dùng ambient state, không bypass Pino. Phương án đề xuất: nội bộ truyền danh sách tên key enrichment (không chứa values) hoặc tách namespace dành riêng cho access bindings; reviewer chọn cách không lộ internal marker trong JSON và giữ redact path nhất quán. Không append khi không có enrichment; output cũ byte-for-byte (trừ timestamp/PID động).
- Redaction trước format, Text lấy dữ liệu đã serialize/redact. Escape control chars như hiện tại, không đưa raw fields trở lại sau redaction. Access log không chứa full stack trừ policy P5 opt-in; terminal vẫn đúng một event.
- Reviewer lưu ý: request metadata key names và access custom fields có thể trùng; cần một contract rõ ràng và test JSON/Text, không invent hidden data bypass redaction. Principal vẫn lấy qua resolver riêng; caller binding không mặc nhiên là user identity.

### P4 — Structured Logger compatibility

- legacyObjectFirst=true kích hoạt adapter nhận plain object-first (object, message, context?) và giữ custom fields như kafka/statusCode ở root. Default false giữ exact behavior object->data, args->params và context heuristic.
- Luồng opt-in: nhận plain own-key record (không Error/array/Date/class instance), lấy message string và optional explicit context cuối, preserve extra params có quy tắc. Không thay đổi các signature string-first/Error-first hiện hữu. Không mutate object gốc. Reserved fields không được giả event/service/requestId/level/msg/context; allow err đặc biệt nếu Error hoặc cấu trúc lỗi hợp lệ, đưa vào serializer hiện hữu; req/res/method/statusCode cần quy tắc rõ khi metadata system đang bật (system thắng; statusCode per-log được phép như baseline). Chặn dangerous prototype keys. Không tự format %s interpolation trong phase này; ghi rõ giới hạn nếu project sử dụng.
- Ambiguity bắt buộc review: Logger.log({kafka}, message) với đúng một string có thể là (object,context) theo Nest native. Native instance new Logger(Class.name) thường append class context, nhưng không phải mọi caller đều có. Đề xuất khi legacy mode bật: plain object + một string hiểu là message; plain object + hai string cuối hiểu message + context. Document rằng native object-only + context có thể đổi nghĩa khi opt-in, cung cấp string-first hoặc AppLogger.withContext(). Nếu muốn giữ native semantics tuyệt đối thì chỉ hỗ trợ unambiguous (object,message,context) và migrate phần còn lại; reviewer quyết định trước implementation. Không tuyên bố 100% drop-in.
- Phải test static Logger lẫn instance Logger thực sự qua app.useLogger, không chỉ gọi adapter trực tiếp; xác nhận class name, warn/error/fatal, params, nested err/cause và explicit stack, no duplicate keys, redact kafka.broker và err.stack. Với warn(Error) serializer hiện hỗ trợ Error secondary; không đổi error handling hiện tại.
- Kafka example: logger.log({kafka}, message) -> msg=message, context=KafkaConsumer, kafka root; không có request metadata nếu background context ngoài HTTP.

### P5 — HTTP exception logging policy

Mục tiêu giữ khả năng điều tra lỗi hệ thống mà không spam stack Validation 400 hoặc duplicate exception. Không thay đổi response/status, không thay thế HttpExceptionFilter của ứng dụng, không thêm global filter có thể nuốt exception.

- Đề xuất enrichment err trên event http.request.completed duy nhất khi enabled, status cuối >= minStatusCode, có error capture; không tạo automatic application exception event riêng. Giữ severity hiện có; default disabled. includeStack false phải bỏ stack của err và nested causes, kể cả serializer tự tạo stack; xử lý trước Pino hoặc serializer có policy riêng, không mutate original Error. includeStack true vẫn tôn trọng redact err.stack/err.cause.stack trước text. Không log response body/exception.response tùy ý; dùng projection allowlisted type/name, message nếu policy cho phép (đề xuất generic cho HttpException hoặc message giới hạn và scrub; không log raw details mặc định), optional code/status và cause có depth/size cap. Error message/stack có thể chứa secret, document opt-in và app responsibility. Text suffix hiển thị err đã redacted + stack multiline chỉ khi bật. Không làm thay đổi serialization application Error thông thường.
- Capture: interceptor hiện catchError chỉ trong Nest handler/pipe/controller/service, không bao phủ Guard trước interceptor, parser/routing lỗi, response close bất thường. Đề xuất thêm HttpLogLifecycle.recordException(request: unknown, error: unknown): void cho existing HttpExceptionFilter gọi rõ ràng (unwrap Fastify.raw, tra WeakMap, không có context -> no-op). Interceptor và filter dùng chung helper, idempotent capture (first error wins hoặc quy tắc explicit; đề xuất first error wins và bounded projection một lần); không store raw error lâu hơn cần thiết. Nếu filter dùng app.get(HttpLogLifecycle) hoặc inject DI, cập nhật bootstrap/filter app riêng ở giai đoạn migration. Không bắt buộc app có filter để các lỗi interceptor thấy hoạt động; document guard coverage cần bridge. Fastify onError hook tự động không được giả định bắt mọi Nest-handled error; không dùng nó làm bảo đảm coverage. Nếu reviewer chọn hook thì chứng minh bằng integration. Parser/404 không có Error capture vẫn giữ status/outcome, không chế tạo stack. Aborted khi chưa status không áp minStatusCode trên status giả. Cleanup WeakMap/listener như baseline.
- Duplicate policy: lib bảo đảm một terminal record và một captured err, không thể biết chắc app đã tự ghi exception; khi bật auto terminal err, app filter nên chỉ ghi validation/business summary hoặc bỏ stack của lỗi 5xx trùng lặp. Có thể expose explicit mark/record option sau review, không dedup bằng message hay requestId. User chưa cung cấp filter source, cần migration guide và kiểm thử app. Không hạ mức log/làm mất error ngoài request.
- Acceptance: controller/service throw 500, validation 400, guard 401/403 (bridge), custom exception filter, malformed body, 404, aborted, filter throws; response không đổi; threshold 400/500, enabled false, stack on/off, redacted cause, exact one completion. Kiểm chứng giới hạn coverage và document.

## 5. Ví dụ migration và output mong muốn

~~~ts
// InternalAuthGuard, khi xác thực thành công:
request.caller = caller;
this.traceContext.assign({ caller });
this.logger.log({ ip: request.ip }, `Accepted ${request.method} ${safePath} from ${caller}`);
// safePath đã bỏ query; object-first opt-in.
// Hoặc native: this.logger.log(message, {ip: request.ip});
~~~

~~~text
# Minh họa, đã rút gọn timestamp/PID và global bindings. Không phải golden output.
INFO [req:req-A] InternalAuthGuard : [application.log] Accepted GET /api/v1/... {"caller":"finance-service","req":{"method":"GET","path":"/api/v1/..."}}
WARN [req:req-A] HttpExceptionFilter : [application.log] GET /api/v1/... rejected with 400: size must not be greater than 10 {"caller":"finance-service","statusCode":400}
WARN [req:req-A] HttpLogLifecycle : [400][anonymous(-1)][GET /api/v1/...][1ms] {"caller":"finance-service","req":{"remoteAddress":"<peer-ip>"}}
INFO [-] KafkaConsumer : [application.log] kafkajs: Response Heartbeat... {"kafka":{"correlationId":75970}}
~~~

Khi query bật, req.query có giá trị size nếu allowlist, q bị mask/omit; access compact path vẫn không query. Khi P5 bật minStatusCode=500, HTTP 400 không kèm stack; HTTP 500 captured có err theo policy. Timestamp thật vẫn ISO UTC, text escaping/padding giữ nguyên. Không dùng các ví dụ này làm expected byte string trước khi chốt contract.

## 6. Remote config cho query string logging

### 6.1. Hợp đồng triển khai

Remote property đề xuất: logging.http.query-string.enabled (boolean hoặc string true/false). Allowlist đề xuất logging.http.query-string.allowlist (JSON string[] hoặc comma-separated string, validate). Key tên tùy app, không hardcode vào core LoggingModule. Quyết định đã chốt: query toggle đọc từ remote config; default false, không mặc định on. Nếu cấu hình thiếu/sai kiểu (null, "yes", 1, object, array...), remote optional fallback không có value, hoặc đọc key lỗi -> false; diagnostic an toàn một lần khi cần (không log giá trị raw/credential). Không dùng Boolean("false"). Các nguồn config phải tuân precedence hiện hữu; tránh một local env vô tình bật khi remote key thiếu. Khuyến nghị strict fail closed cho tính năng nhạy cảm này. Nếu remote require/fail-fast vốn fail startup, không nuốt lỗi loader toàn cục chỉ vì query toggle. Runtime thay đổi bằng restart/redeploy để đọc snapshot mới; không có hot refresh hiện tại, không polling mỗi request. Nếu cần hot toggle, lập kế hoạch riêng với atomic config provider.

### 6.2. Ví dụ Config Server YAML

~~~yaml
logging:
  http:
    query-string:
      enabled: false
      allowlist: size,page
~~~

Trong deployment troubleshooting có thể remote enabled=true và allowlist phù hợp, sau đó restart; q trong ví dụ dataleak không nên nằm allowlist mặc định.

### 6.3. Tích hợp Common Lib Spring Cloud Config (API hiện có)

~~~ts
const remoteLogging = SpringCloudConfigModule.forRoot();
function strictEnabled(value: unknown): boolean {
  return value === true ||
    (typeof value === 'string' && value.trim().toLowerCase() === 'true');
}
function readQueryEnabled(config: SpringCloudConfigService): boolean {
  try {
    // Khi muốn chỉ bật từ remote, không bật từ local-only/disabled.
    return config.metadata().status === 'remote' &&
      strictEnabled(config.get('logging.http.query-string.enabled'));
  } catch {
    return false;
  }
}
const logging = LoggingModule.forRootAsync({
  imports: [remoteLogging],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService): LoggingOptions => ({
    serviceName: process.env.APP_NAME || 'nestjs-service',
    format: 'text',
    level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
    splitErrorStream: true,
    requestMetadata: {
      method: true,
      path: true,
      remoteAddress: true,
      queryString: readQueryEnabled(config),
      queryAllowlist: ['size', 'page'], // ví dụ allowlist cố định an toàn;
      // nếu lấy remote, validate kiểu và denylist như mục P2.
    },
    includeRequestBindingsInAccessLog: true,
    legacyObjectFirst: true,
    exceptionLogging: { enabled: true, minStatusCode: 500, includeStack: true },
  }),
});
~~~

AppModule imports logging và reuse cùng remote module/snapshot nếu provider khác cần config. Không tải Config Server hai lần. Đặt SPRING_CONFIG_IMPORT trước khi đăng ký SpringCloudConfigModule (module hiện quyết định env-only lúc registration). metadata.status=remote có nghĩa đã tải remote, không chứng minh provenance riêng từng key (snapshot overrides/defaults có thể thắng); không cung cấp local overrides/defaults=true cho key nhạy cảm. Nếu yêu cầu nguồn remote-only tuyệt đối, dùng dedicated remote key/contract provenance, reviewer cần chốt; không tự sửa config client trong scope.

### 6.4. Tích hợp project đang có ConfigurationServiceLoader

Ứng dụng hiện tải remote config trước NestFactory.create(). Không bắt buộc thay loader bằng Common Lib Config Client. Dùng createLoggerOptions() trong LoggingModule.forRootAsync({useFactory:createLoggerOptions}) đọc key từ cấu hình đã áp dụng sau await fetchAndApplyConfig(). Nếu loader map property vào process.env.LOG_HTTP_QUERY_STRING_ENABLED, parse strict như trên, default false; cần đảm bảo env key đó thực sự phản ánh remote và được reset/không bật bằng stale local fallback. Nếu loader dùng @nestjs/config, inject ConfigService hoặc snapshot của chính loader. Mapping và precedence chưa xác minh vì chưa có code loader. Bootstrap logger trước remote load luôn đặt queryString=false (không có HTTP context); runtime factory mới đọc toggle. Không gắn network I/O vào logging module hoặc từng request.

## 7. Các giai đoạn triển khai (sau khi review)

| Phase | File/hạng mục | Đầu ra và gate |
| --- | --- | --- |
| R0 | Tài liệu này, PLAN.md | AI review độc lập; chốt các câu hỏi mục 10; rebase/kiểm tra HEAD |
| R1 | options.ts, context.ts, index.ts, logger.ts | P1 API/merge/isolation, unit tests; reserved keys/redaction |
| R2 | options.ts, context.ts, http-lifecycle.ts, logger.ts | P2 metadata/Q parser; strict remote toggle ví dụ và tests, không đổi Config Client |
| R3 | http-lifecycle.ts, logger.ts, text-formatter.ts | P3 access suffix; start/finish/close explicit ctx, parity JSON/Text |
| R4 | nest-logger.adapter.ts, module.ts (nếu cần), options.ts | P4 legacy opt-in; integration native Logger, preserve error/stack |
| R5 | interceptor.ts, http-lifecycle.ts, options.ts, pino-writer.ts/text-formatter.ts (nếu cần) | P5 policy và filter bridge; redaction/duplicate/coverage test |
| R6 | README.md, USAGE.md, PLAN.md, package.json + lockfile | Hướng dẫn Fastify, Express note, migration examples, default behavior, bump đề xuất 0.3.0, graphify update . nếu khả dụng |
| R7 | Toàn bộ test, CI matrix, PR | npm ci, npm test, npm pack --dry-run, xác minh CI thực sự success trước đề xuất merge |

Branch implementation đề xuất feature/logging-migration-parity từ main mới nhất sau khi plan được duyệt. Commit nhỏ theo phase; không push thẳng main. Nếu tách PR, R1 là foundation, R2/R3 phụ thuộc R1, R4 có thể độc lập, R5 phụ thuộc R3. Không triển khai phase này trong PR tài liệu. Không publish tự động; sau merge/release cần user xác nhận theo Nexus CI/tag.

## 8. Test matrix và tiêu chí nghiệm thu

Bộ hiện hữu: test/core.test.cjs, test/http.test.cjs, test/logging-enhancement.test.cjs, test/nest-logger.test.cjs, test/pino-writer.test.cjs. Thêm test/request-bindings.test.cjs và/hoặc test/http-logging-parity.test.cjs; dùng Node test runner, deterministic barriers, capture destination records thay vì stdout thật nếu không test routing.

| Nhóm | Ca bắt buộc |
| --- | --- |
| Default regression | Không option mới: JSON schema và Text compact như cũ, status/level, global bindings, err/cause, redaction, exclusions, timestamp giữ nguyên |
| P1 | assign nhiều lần, overwrite/null/undefined, reserved/prototype keys, outside context, shallow copy, withContext/native Logger, Promise.all/await, đồng thời cả trùng inbound ID, explicit ID khác, nested ALS, sau terminal, excluded paths |
| P2 | Fastify và Express, socket peer vs clientIp trusted/untrusted proxy, missing IP, metadata opt-in/off, không raw headers/body, path không query |
| Q | remote true/false boolean/string, missing/invalid/local-only/disabled, config failure, no query parse khi false, allowlist/denylist, repeated/encoded/malformed/oversized input, malicious keys, control characters, query sentinel không lộ trong cả format; không thay đổi config client |
| P3 | start vs completion, custom bindings opt-in/off, text/JSON, global not duplicated, status/reserved protection, 404, 4xx/5xx, slow, aborted/SSE, same/different ID concurrency, one terminal, excluded paths |
| P4 | Native/static/instance Logger, object-first Kafka/filter example, ambiguous object+context, plain vs nonplain object, extra args, all levels, err/explicit stack/cause, reserved key collisions, redaction, default false exact regression |
| P5 | 400 validation, 401/403 guard bridge, 500, custom filter, malformed body/404, aborted no status, exception disabled, threshold, stack off removes nested cause stack, stack on only once, no raw response/body, redaction, no duplicate terminal, no business response change |
| Output security | Credentials/query/stack sentinel, redact remove/censor paths, Text injection via control chars, no hidden marker in JSON, no unsafe proto writes, no cross-request leak |
| Packaging | Type declarations compile example consumer; no new dependency; npm ci/test/pack dry-run; Node 22.12.0 & 22 via verify.yml |

Acceptance criteria:
- Tất cả baseline tests và tests mới đạt; số test và run link ghi thật, không chỉ build success.
- Cấu hình cũ chạy không cần sửa và không tự tăng dữ liệu log; app opt-in thấy metadata phù hợp ở cả formats.
- Không lẫn caller/request metadata kể cả concurrent requests cùng ID; không log credential/query value ngoài policy; redact không bị bypass ở Text.
- Query toggle đọc remote đúng lifecycle (sau load, khi restart), default false; không thêm remote call mỗi log/request.
- Object-first migration có giới hạn được document; lỗi Guard/Parser coverage không được quảng cáo quá mức.
- HTTP response behavior, access severity, request correlation, finish/close dedup không thay đổi; error logging opt-in không phá filter nghiệp vụ.
- AGENTS.md: cập nhật USAGE.md cùng thay đổi public API; Fastify example, Express compatibility; Graphify query/update khi CLI/graph khả dụng, ghi blocker nếu không.
- CI matrix 22.12.0/22 thành công trước đề xuất merge. Kiểm tra package export .d.ts/lockfile version, không publish thật.

## 9. Rollout, rollback, vận hành

1. Merge sau review/CI, release 0.3.0 theo quy trình Nexus hiện hữu; không giả định package đã publish.
2. Staging Chain Integration: chỉ P1 + P4 trước (hoặc toàn bộ opt-in theo nhu cầu); kiểm thử auth, validation, Kafka, Forwarder excluded routes, health endpoints và startup logs; so sánh log samples.
3. Bật P2/P3 metadata tối thiểu, xác định peer/client IP và redaction theo chính sách tổ chức; kiểm tra log collector/Grafana parsing vì Text có suffix tùy chọn, Kafka root field, timestamps không đổi.
4. P5 bật minStatusCode=500 và explicit stack nếu cần; rà soát HttpExceptionFilter để tránh duplicate và bridge guard errors.
5. Query mặc định tắt; chỉ bật qua remote có allowlist, giới hạn/troubleshooting window; restart, kiểm tra log không lộ sentinel rồi tắt/restart.
6. Rollback bằng tắt option mới qua config/restart; giữ P1 callsite tương thích 0.3.0; nếu downgrade package về 0.2.1 thì phải rollback code assign/API mới đồng thời. Không downgrade riêng package khi app đang gọi method mới.

## 10. Các câu hỏi bắt buộc AI reviewer đánh giá

- ALS semantics: có cần closed flag để không enrich detached async task sau response? Có race finish trước log cuối? Có bảo toàn existing requestId không? Explicit requestId và context identity có đủ an toàn không?
- Contract reserved keys/collision: req namespace, global vs per-log vs request bindings; nên dùng WeakMap riêng hoặc private storage thay vì expose bindings trên public RequestContext không? Shallow snapshot đủ không? Có prototype pollution hoặc serializer getter risk không?
- Query security: mask unknown key hay omit toàn bộ? Có cần giới hạn raw URL/key/value count cụ thể, case-insensitive allowlist/denylist, redaction path với dotted/bracket keys? Có lộ query qua HttpExceptionFilter.message/err.message/stack không? Chọn contract enable-from-remote và provenance; restart semantics có đáp ứng user không?
- Access Text enrichment: cách truyền danh sách fields/snapshot mà không lộ internal marker, không duplicate global, không bypass Pino redact, không đổi schema khi disabled. Có nên tách namespace cho custom access bindings để đơn giản hơn không?
- Legacy object-first ambiguity: chính sách một string vs context, Nest Logger append context thật, Error vs plain object, per-log statusCode/err/req, có cần overload opt-in hẹp hơn không? Có cần hỗ trợ printf không (đề xuất ngoài scope)?
- Exception capture: bridge API và interceptor coverage, error projection/stack removal nested, duplicate app filter log, false promises về Guard/Fastify parser coverage, status threshold với aborted/handled exception. Có nên chọn application-owned explicit error logging thay vì terminal err không?
- Tính tương thích: options default, Native Logger, Fastify/Express, remote config precedence, lifecycle before init, no request-scoped DI, version 0.3.0 phù hợp không?
- Test thiếu, phạm vi quá rộng, sequencing, rủi ro hiệu năng/bảo mật, release rollback. Đề xuất sửa API/phase trước implementation.

Yêu cầu review: trả findings theo severity (blocker/high/medium/low), chỉ rõ file baseline/section plan, lý do và đề xuất sửa cụ thể, phân biệt bug hiện hữu với rủi ro thiết kế chưa triển khai. Đừng coi pseudo-code/output minh họa là source đã chạy. Ưu tiên an toàn dữ liệu, backward compatibility, và tính khả thi qua test. Không cần review blockchain/config client ngoài tích hợp toggle, không đề xuất timestamp format trong scope này.
