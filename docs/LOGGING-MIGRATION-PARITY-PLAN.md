# Kế hoạch nâng cấp logging: tương thích migration nestjs-pino

- Ngày lập: 2026-12-10 (GMT+7).
- Trạng thái triển khai 0.3.0 trên nhánh feature/logging-migration-parity. Xem [hướng dẫn sử dụng](../USAGE.md) để áp dụng trong service.
- Repository: https://github.com/phanducquang/nestjs-common-lib
- Baseline: main @ [ba25f7381c4fba0f8b1a431371ffa7d74fde2a7b](https://github.com/phanducquang/nestjs-common-lib/commit/ba25f7381c4fba0f8b1a431371ffa7d74fde2a7b), package 0.2.1, commit 10/12/2026 08:15 GMT+7.
- Phiên bản mục tiêu đề xuất: 0.3.0, một PR triển khai (có thể chia commit theo phase).
- Đối tượng review gồm maintainer và reviewer độc lập.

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

Không refactor hiệu suất đã hoãn; không thêm dependency nếu không cần; không sửa blockchain address; không thay đổi core Spring Cloud Config Client hoặc thêm runtime refresh; không publish Nexus/merge main trong giai đoạn lập kế hoạch. Các lựa chọn của bản review nằm ở mục 4, 6 và 10 để maintainer duyệt trước R1.

## 2. Baseline source đã đọc và gap analysis

Tất cả đường dẫn source trong bảng là ở baseline SHA nêu trên; khi review nhánh plan, src vẫn là baseline.

| File | Hành vi thực tế 0.2.1 | Gap |
| --- | --- | --- |
| [src/context.ts](../src/logging/context.ts) | RequestContext có requestId, method, path, startedAt, excluded, controller/handler/errorType; ALS run/get/getRequestId | Chưa có assign/getBindings hoặc metadata |
| [src/logger.ts](../src/logging/logger.ts) | AppLogger singleton; kiểm tra isLevelEnabled trước merge; global bindings + fields + event/timestamp/service/requestId; bỏ level/msg; Pino emit; withContext immutable facade | Chưa merge request-scoped metadata, cần tránh sai context với explicit requestId |
| [src/options.ts](../src/logging/options.ts) | normalizeOptions, normalizeBindings, reserved keys, redact, regex exclusions, principal resolver; forRootAsync factory đã có | Thêm option opt-in và validate tập trung |
| [src/http-lifecycle.ts](../src/logging/http-lifecycle.ts) | Fastify onRequest / Express middleware; header ID; raw URL bỏ query; WeakMap raw request; finish/close dedup; start log trước context.run; terminal closure giữ ctx, resolvePrincipal(adapterRequest) | Không lấy remoteAddress, không có query option, không enrich từ ctx, không giữ exception |
| [src/interceptor.ts](../src/logging/interceptor.ts) | APP_INTERCEPTOR dùng lookup raw req rồi ALS; catchError chỉ đặt errorType | Không bắt lỗi Guard trước interceptor, parser/router lỗi ngoài Nest handler |
| [src/nest-logger.adapter.ts](../src/logging/nest-logger.adapter.ts) | Message string -> msg; object -> data; args -> params; cuối string -> context; Error/explicit stack xử lý riêng | Object-first metadata không flatten, signature mơ hồ |
| [src/pino-writer.ts](../src/logging/pino-writer.ts) | Pino 10.4.x, errWithCause, errorWithStack symbol, redact trước text, split stdout/stderr, Text parse JSON | Phải giữ bảo mật/redaction; kiểm tra stack/cause mới |
| [src/text-formatter.ts](../src/logging/text-formatter.ts) | ISO UTC prefix, req ID, class context, HTTP compact [status][principal][method path][duration], application JSON attributes + stack | HTTP branch bỏ attributes, cần suffix có kiểm soát |
| [src/module.ts](../src/logging/module.ts), [src/index.ts](../src/index.ts) | Global providers, LoggingModule.forRoot/forRootAsync, public exports | Wiring option/new types; không request-scoped DI |
| [src/config-client/module.ts](../src/config-client/module.ts), [src/config-client/snapshot.ts](../src/config-client/snapshot.ts) | Snapshot khi startup, get(key) giữ JSON type, env-only khi thiếu SPRING_CONFIG_IMPORT, không runtime refresh | Đọc toggle bằng factory, không gọi remote trong hot path |

Hiện có request ID, class context, stack/cause serialization, structured fields trực tiếp qua AppLogger, stdout/stderr, redaction, slow/aborted handling. Kafka background logs hoạt động nhưng Native Logger object-first giữ data/params thay vì kafka root field. HTTP access log 4xx WARN thay vì INFO cũ là hành vi chủ đích, giữ nguyên. Remote IP chưa có; request URL chỉ path trong access log. App message do ứng dụng tự tạo vẫn có thể chứa query. Việc tắt query trong lib không thể tự xóa query trong arbitrary message.

Bản lập kế hoạch ghi nhận [CI của baseline](https://github.com/phanducquang/nestjs-common-lib/actions/runs/48446829378). Lần review này dùng Graphify, đối chiếu source tại ba25f73 và chạy hai phép thử cục bộ về đối số Nest Logger và serializer Pino. Bộ test hiện tại đạt 53/53 trên Node.js 22.22.2. Các ca nghiệm thu dành cho hành vi mới của 0.3.0 nằm ở mục 8 và sẽ chạy trong R1–R7.

## 3. Hợp đồng API dự kiến (để review)

~~~ts
export interface RequestMetadataOptions {
  method?: boolean;
  path?: boolean;
  remoteAddress?: boolean; // socket peer, không phải client qua proxy
  clientIp?: boolean;      // adapter-validated IP, opt-in riêng
  queryString?: boolean;   // lấy remote config; false mặc định
  queryAllowlist?: readonly string[]; // chỉ giá trị của key được phép
  maxQueryLength?: number; // đề xuất 2048 byte UTF-8 cho từng giới hạn input và output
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

Tất cả option mới mặc định tắt; riêng minStatusCode/includeStack có ý nghĩa khi exceptionLogging.enabled=true. Không bật method/path cho application logs mặc định (HTTP access vốn đã có method/path). Không thêm mandatory field vào RequestContext công khai. Validate kiểu boolean, allowlist, maxQueryLength (số nguyên 1–8192) và minStatusCode (số nguyên 400–599) ở normalizeOptions. Options TypeScript sai phải báo lỗi khi đăng ký module. Giá trị remote sai được factory xử lý theo mục 6 trước khi tạo options. Các option/types public được export từ src/index.ts nếu cần. Không đổi default format, severity, request-ID trust, slowThreshold, redact, exclusions hoặc timestamp.

## 4. Thiết kế theo từng hạng mục

### P1 — Request-scoped log bindings

- Dùng WeakMap nội bộ theo object RequestContext để lưu bindings, metadata, trạng thái đóng và exception đã chiếu sang các trường cho phép. Giữ nguyên public RequestContext và hỗ trợ context tạo bằng run(). Context đóng cần giữ dấu closed tới khi object được GC để assign muộn không khởi tạo lại bindings.
- TraceContextService.assign(fields: Readonly<Record<string,unknown>>): void và getBindings(): Readonly<Record<string,unknown>>. assign nhiều lần shallow merge, key mới nhất thắng; ngoài context no-op; getBindings trả shallow snapshot, không expose live store. Không deep clone, caller không mutate nested values sau assign. Không thêm singleton mutable metadata. Dùng existing ALS.
- Lọc own enumerable data properties, bỏ accessor mà không gọi getter. Bỏ undefined, giữ null. Reserve toàn bộ reservedBindings hiện tại cùng req, res, query, params, __proto__, constructor, prototype và toJSON cho request bindings. Áp dụng quy tắc lọc key mới ở API mới, giữ hành vi của global bindings hiện tại.
- AppLogger dùng thứ tự global < bindings của request < fields của lần log < trường hệ thống. Giữ kiểm tra level trước khi đọc metadata. Khi có req do lib tạo, thay toàn bộ req cùng tên, không merge object do caller truyền. Nếu bất kỳ option requestMetadata nào bật trong HTTP scope, bỏ req do caller/global cung cấp kể cả khi bộ lọc không tạo được req. Public emit với requestId truyền tường minh chỉ dùng ID đó, bỏ mọi enrichment từ ALS kể cả khi ID trùng. Lifecycle gọi đường nội bộ nhận đúng ctx từ closure; app log thông thường chỉ tra ALS một lần. Không suy luận nguồn event từ chuỗi event do caller đặt.
- Áp dụng bindings cho application/custom events, native Logger và withContext, kể cả path bị exclude. Ở terminal, lấy snapshot cuối và đóng state trong mọi nhánh finish/close, kể cả excluded hoặc logRequestEnd=false; xóa các tham chiếu metadata/bindings/exception. Callback async chạy sau đó vẫn có requestId hiện hữu nhưng assign là no-op và getBindings trả rỗng. Manual run() không gắn với HTTP terminal giữ vòng đời hiện tại.
- Tránh overhead khi không dùng: optional/lazy bindings, không deep clone mỗi emit; getBindings public snapshot tách với đọc nội bộ. Chỉ tối ưu phần mới, không benchmark/refactor pipeline cũ.

### P2 — HTTP request metadata và remote address

Đề xuất namespace req để gần schema cũ và giữ redaction path ổn định, nhưng chỉ lấy dữ liệu allowlisted:

~~~json
{"req":{"method":"GET","path":"/api/v1/dataleak-explorer/search","remoteAddress":"<peer-ip>","clientIp":"<trusted-client-ip>","query":{"size":"50"}}}
~~~

- requestId canonical vẫn ở top-level/prefix; không bắt buộc duplicate req.id; req.path thay req.url (không raw URL). query là object riêng, không nối query vào path. Dữ liệu req chỉ xuất hiện khi option tương ứng bật và có giá trị.
- Thu thập sớm trong lifecycle, từ req.method/url/socket.remoteAddress; Fastify clientIp từ request.ip, Express clientIp từ req.ip (đã qua trustProxy của app); không đọc X-Forwarded-For trực tiếp, không tự thay trustProxy. remoteAddress là peer socket, clientIp có thể khác; kiểm thử cả trusted/untrusted proxy. Không lưu raw request, headers/body/cookie hoặc token trong bindings. Chỉ lấy kiểu string/IP hợp lệ, giới hạn kích thước path/metadata phù hợp, không ném lỗi vào business.
- Metadata snapshot nằm trong state nội bộ theo ctx; AppLogger chỉ lấy đúng ctx. Không sử dụng genReqId của Fastify như source ID của Common Lib. Exclusion kiểm tra path đã bỏ query như hiện tại.
- Query tắt thì chỉ tách path. Khi bật, dùng phần sau dấu ? đầu tiên. So sánh độ dài UTF-8 trước giải mã với maxQueryLength (mặc định 2048 byte, tối đa 8192). Tách tối đa 32 cặp theo &, giải mã tên/giá trị đúng một lần theo form URL-encoded (bao gồm +). Chỉ giữ key trong allowlist, khớp chính xác sau giải mã, tên theo mẫu [A-Za-z0-9_-]{1,64}. Bỏ hoàn toàn tên và giá trị ngoài danh sách. Chặn password, token, access_token, refresh_token, authorization, api_key, secret, __proto__, constructor, prototype, toJSON bất kể hoa thường, kể cả khi allowlist chứa tên đó.
- Một giá trị trả string, key lặp trả mảng theo thứ tự với tối đa 8 giá trị. Nếu encoding/UTF-8 lỗi, vượt giới hạn raw/số cặp/số giá trị, hoặc JSON.stringify(query) vượt maxQueryLength byte, bỏ toàn bộ req.query cho request đó. Khi không còn key thì bỏ req.query. Không cắt dữ liệu giữa chừng. Giữ outcome, ID và access log cho mọi ca này. Các giới hạn là mặc định thiết kế để kiểm thử đúng tại biên.
- Không thể sanitize arbitrary message tự động; HttpExceptionFilter hiện log request.url, phải đổi sang path an toàn hoặc dùng API metadata, kể cả khi toggle false. Không đảm bảo mọi query trong message do ứng dụng truyền biến mất. Test bằng sentinel secret.

### P3 — HTTP access log enrichment

- requestMetadata options áp dụng application và access log. includeRequestBindingsInAccessLog chỉ điều khiển request-scoped custom fields ở access log, default false. Không tự thêm global bindings vào compact Text suffix. JSON vẫn có global fields như baseline.
- Start log xảy ra trước context.run, terminal finish/close có thể ngoài ALS. Dùng ctx cụ thể trong lifecycle; không gọi ambient context.getBindings cho HTTP started/completed. Khi cần include bindings, lấy snapshot hiện tại từ closure trước terminal cleanup; không re-enter ALS tùy tiện. Start chỉ có metadata đã biết, không giả định caller đã xác thực. Completion có caller đã assign nếu bật.
- Giữ finish/close dedup, status real (headersSent), aborted, SSE, duration monotonic, errorType, resolvePrincipal, severity, exclusion. HTTP event fields ưu tiên trên bindings; không cho caller thay status/path/principal.
- JSON giữ req và custom bindings ở root như application logs. Text giữ nguyên compact prefix/body. Chỉ thêm suffix cho các key thực sự đưa vào bởi P1/P2/P5 của chính event. Giữ nguyên root paths cho Pino redact ở cả hai format, kể cả khi global và request có key trùng nhau.
- Với backend text hiện tại, destination.write nhận dòng Pino đồng bộ sau serialize/redact. Truyền danh sách tên key đã chọn theo phạm vi của từng lần gọi backend (ví dụ ALS.run riêng bên trong backend text cho lần ghi access đã bật enrichment). Chỉ lấy các own key còn tồn tại trong JSON đã parse sau redaction. Tuyệt đối không truyền giá trị gốc cho formatter. Với log lồng nhau, lần ghi access có danh sách key riêng, mọi lần ghi khác bỏ qua scope của lần ghi bên ngoài; test destination ghi thêm một log trong khi xử lý dòng hiện tại. JSON destination và public LogRecord không mang marker. Nếu toàn bộ enrichment bị remove thì bỏ suffix.
- Redaction trước format, Text lấy dữ liệu đã serialize/redact. Escape control chars như hiện tại, không đưa raw fields trở lại sau redaction. Access log không chứa full stack trừ policy P5 opt-in; terminal vẫn đúng một event.
- Phân biệt caller (binding nghiệp vụ) với principal từ resolver. Khi headline compact đã có method/path, req trong suffix chỉ chứa các trường req được bật; không tự thêm global fields vào suffix.

### P4 — Structured Logger compatibility

- legacyObjectFirst=true kích hoạt adapter nhận bộ ba (plainObject, message, context) và giữ custom fields như kafka/statusCode ở root. Default false giữ exact behavior object->data, args->params và context heuristic.
- Khi bật, chỉ flatten mẫu (plainObject, message: string, context: string) đúng ba đối số tới adapter. Sao chép own enumerable data fields, lọc key hệ thống, dangerous keys và toJSON như P1. Khác với assign(), object-first được phép truyền statusCode và err trên application event. Giữ kafka ở root và đưa err qua serializer/redaction hiện hữu. Message và context lấy từ đối số. Với error/fatal, nếu đối số chuỗi ở vị trí message khớp looksLikeStack thì ưu tiên đường xử lý stack hiện tại. Các mẫu có extra params, stack, Error-first, string-first, array hoặc class instance đi theo native path hiện tại. Không nội suy printf.
- Phép thử trên Nest 11 cho thấy new Logger("Worker").log(obj, "heartbeat") tới adapter với (obj, "heartbeat", "Worker"). Instance.log(obj) và Logger.log(obj, "Worker") đều cho (obj, "Worker"). Giữ cách hiểu native cho mẫu hai đối số này. Với static object-first cần flatten, truyền message và context tường minh. Instance.error(obj) còn có đối số undefined trước context nên cũng đi theo native path. Test từng dạng với legacyObjectFirst bật và tắt.
- Phải test static Logger lẫn instance Logger thực sự qua app.useLogger, không chỉ gọi adapter trực tiếp; xác nhận class name, warn/error/fatal, params, nested err/cause và explicit stack, no duplicate keys, redact kafka.broker và err.stack. Với warn(Error) serializer hiện hỗ trợ Error secondary; không đổi error handling hiện tại.
- Kafka example: logger.log({kafka}, message) -> msg=message, context=KafkaConsumer, kafka root; không có request metadata nếu background context ngoài HTTP.

### P5 — HTTP exception logging policy

Mục tiêu giữ khả năng điều tra lỗi hệ thống mà không spam stack Validation 400 hoặc duplicate exception. Không thay đổi response/status, không thay thế HttpExceptionFilter của ứng dụng, không thêm global filter có thể nuốt exception.

- Gắn err lên đúng một completion khi bật policy, có capture, có status thực trong khoảng minStatusCode..599. Trước khi giữ error trong context, lấy projection có giới hạn: type (tối đa 128 ký tự), message chung từ HTTP status khi hoàn tất, cause tối đa hai cấp và dừng ở cycle. Bỏ response, request, custom properties và message nghiệp vụ khỏi projection. includeStack=false thì không đọc/lưu stack. Khi bật, chỉ lấy dòng frame V8, tối đa 20 frame và 4096 byte mỗi lỗi, bỏ dòng tiêu đề chứa message; stack vẫn có thể chứa tên file hoặc dữ liệu ứng dụng. Getter ném lỗi hoặc thrown value lạ chỉ làm thiếu trường. Không giữ raw Error trong request state.
- Dùng type nội bộ phân biệt projection HTTP với Error thông thường ở serializeError. Với projection, xuất đúng type và các trường được phép rồi để Pino redact. Thử nghiệm baseline cho thấy errWithCause({ type: "CustomError", message: "sample" }) cho type "Object". Text đọc err đã redact, tách stack thành các dòng thụt lề đúng một lần; test remove và censor cả cause. Giữ errorWithStack và errWithCause hiện tại cho application logs.
- Capture: interceptor hiện catchError chỉ trong Nest handler/pipe/controller/service, không bao phủ Guard trước interceptor, parser/routing lỗi, response close bất thường. Đề xuất thêm HttpLogLifecycle.recordException(request: unknown, error: unknown): void cho existing HttpExceptionFilter gọi rõ ràng (unwrap Fastify.raw, tra WeakMap, không có context -> no-op). Interceptor và filter dùng chung helper, first capture wins, nhận đúng request còn mở, chụp projection một lần. Filter gọi recordException trước reply.send()/res.end(). Bỏ qua capture nếu policy tắt, excluded hoặc logRequestEnd=false; không store raw error lâu hơn cần thiết. Nếu filter dùng app.get(HttpLogLifecycle) hoặc inject DI, cập nhật bootstrap/filter app riêng ở giai đoạn migration. Không bắt buộc app có filter để các lỗi interceptor thấy hoạt động; document guard coverage cần bridge. Fastify onError hook tự động không được giả định bắt mọi Nest-handled error; không dùng nó làm bảo đảm coverage. Test bằng filter của fixture có gọi bridge. Parser/404 không có Error capture vẫn giữ status/outcome, không chế tạo stack. Aborted khi chưa status không áp minStatusCode trên status giả. Cleanup WeakMap/listener như baseline.
- Duplicate policy: lib bảo đảm một terminal record và một captured err, không thể biết chắc app đã tự ghi exception; khi bật auto terminal err, app filter nên chỉ ghi validation/business summary hoặc bỏ stack của lỗi 5xx trùng lặp. Dedup dùng trạng thái của từng request. User chưa cung cấp filter source, cần migration guide và kiểm thử app. Không hạ mức log/làm mất error ngoài request.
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

Với allowlist mẫu, khi bật query thì req.query chỉ chứa size hoặc page có trong request; access compact path vẫn không query. Khi P5 bật minStatusCode=500, HTTP 400 không kèm stack; HTTP 500 captured có err theo policy. Timestamp thật vẫn ISO UTC, text escaping/padding giữ nguyên. So sánh output thực tế bằng fixture riêng với cùng requestId, PID và timestamp khi kiểm tra default regression.

## 6. Remote config cho query string logging

### 6.1. Hợp đồng triển khai

Property của ứng dụng là logging.http.query-string.enabled. Chấp nhận boolean true hoặc chuỗi "true" sau trim và so sánh không phân biệt hoa thường. Giá trị khác, key thiếu, đọc lỗi, loader ở chế độ disabled/local-only đều tắt query. Allowlist ở ví dụ là danh sách cố định do ứng dụng sở hữu. Nếu ứng dụng cho phép logging.http.query-string.allowlist từ remote thu hẹp allowlist, chấp nhận mảng string hoặc chuỗi phân tách bằng dấu phẩy, trim từng tên, validate theo P2 rồi lấy giao với danh sách cố định; cấu hình sai cho tập rỗng. Giữ nguyên lỗi startup bắt buộc từ loader. Đọc snapshot một lần khi khởi động và đọc lại sau restart/redeploy.

### 6.2. Ví dụ Config Server YAML

~~~yaml
logging:
  http:
    query-string:
      enabled: false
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
    exceptionLogging: { enabled: true, minStatusCode: 500, includeStack: false },
  }),
});
~~~

Ví dụ trên tạo remoteLogging một lần bằng forRoot() với defaults và overrides rỗng, và dùng cùng instance cho mọi consumer. Trong cấu hình này toàn bộ giá trị của snapshot remote, kể cả các key được placeholder tham chiếu, đến từ phản hồi Config Server. Nếu đã tải snapshot tương đương trước bootstrap, tái sử dụng qua forSnapshot(snapshot). Đặt SPRING_CONFIG_IMPORT trước khi đăng ký module. metadata().status là trạng thái của snapshot, không xác nhận nguồn của từng key. Với snapshot đã merge local defaults/overrides mà caller không xác định được nguồn toggle, giữ queryString=false. Không tải thêm một snapshot chỉ để bật query.

### 6.4. Tích hợp project đang có ConfigurationServiceLoader

Với ConfigurationServiceLoader của service, await fetchAndApplyConfig() trước khi tạo Nest app. Truyền giá trị từ kết quả remote của lần tải thành công vào factory. Nếu loader chỉ cung cấp env hoặc ConfigService đã merge và không xác nhận được nguồn, trả false, kể cả khi env cũ là "true". Giữ handle lỗi startup của loader. Cần đối chiếu code loader ở service trước khi bật trên staging. Bootstrap logger luôn tắt query.

## 7. Các giai đoạn triển khai (sau khi review)

| Phase | File/hạng mục | Đầu ra và gate |
| --- | --- | --- |
| R0 | Tài liệu này, PLAN.md | Đối chiếu HEAD với baseline và các quyết định mục 10 |
| R1 | options.ts, context.ts, index.ts, logger.ts | P1 API/merge/isolation, unit tests; reserved keys/redaction |
| R2 | options.ts, context.ts, http-lifecycle.ts, logger.ts | P2 metadata/Q parser; strict remote toggle ví dụ và tests, không đổi Config Client |
| R3 | http-lifecycle.ts, logger.ts, pino-writer.ts, text-formatter.ts | P3 access suffix; start/finish/close explicit ctx, parity JSON/Text |
| R4 | nest-logger.adapter.ts, module.ts (nếu cần), options.ts | P4 legacy opt-in; integration native Logger, preserve error/stack |
| R5 | interceptor.ts, http-lifecycle.ts, options.ts, pino-writer.ts/text-formatter.ts (nếu cần) | P5 policy và filter bridge; redaction/duplicate/coverage test |
| R6 | README.md, USAGE.md, PLAN.md, package.json + lockfile | Hướng dẫn Fastify, Express note, migration examples, default behavior, bump đề xuất 0.3.0, graphify update . nếu khả dụng |
| R7 | Toàn bộ test, CI matrix, PR | npm ci, npm test, npm pack --dry-run, xác minh CI thực sự success trước đề xuất merge |

Branch implementation đề xuất feature/logging-migration-parity từ main mới nhất sau khi plan được duyệt. Commit nhỏ theo phase; không push thẳng main. Nếu tách PR, R1 là foundation, R2/R3 phụ thuộc R1, R4 dùng options và quy tắc lọc key từ R1, R5 phụ thuộc R3. Không triển khai phase này trong PR tài liệu. Không publish tự động; sau merge/release cần user xác nhận theo Nexus CI/tag.

## 8. Test matrix và tiêu chí nghiệm thu

Bộ hiện hữu: test/core.test.cjs, test/http.test.cjs, test/logging-enhancement.test.cjs, test/nest-logger.test.cjs, test/pino-writer.test.cjs. Thêm test/request-bindings.test.cjs và/hoặc test/http-logging-parity.test.cjs; dùng Node test runner, deterministic barriers, capture destination records thay vì stdout thật nếu không test routing.

| Nhóm | Ca bắt buộc |
| --- | --- |
| Default regression | Không option mới: JSON schema và Text compact như cũ, status/level, global bindings, err/cause, redaction, exclusions, timestamp giữ nguyên |
| P1 | assign nhiều lần, overwrite/null/undefined, reserved/prototype keys, outside context, shallow copy, withContext/native Logger, Promise.all/await, đồng thời cả trùng inbound ID, explicit ID khác, nested ALS, sau terminal, excluded paths |
| P2 | Fastify và Express, socket peer vs clientIp trusted/untrusted proxy, missing IP, metadata opt-in/off, không raw headers/body, path không query |
| Q | remote true/false boolean/string, override/default/placeholder phụ thuộc local, env stale, missing/invalid/local-only/disabled, config failure, no query parse khi false, allowlist/denylist, repeated/encoded/malformed/oversized input, key có dấu chấm/ngoặc, giới hạn UTF-8 tại N và N+1 byte, control characters, query sentinel không lộ trong cả format; không thay đổi config client |
| P3 | start vs completion, custom bindings opt-in/off, text/JSON, global not duplicated, status/reserved protection, 404, 4xx/5xx, slow, aborted/SSE, same/different ID concurrency, one terminal, excluded paths, logRequestEnd=false, reentrant destination, toàn bộ suffix bị remove |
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
5. Query mặc định tắt; chỉ bật qua remote toggle với allowlist đã xác định, giới hạn/troubleshooting window; restart, kiểm tra log không lộ sentinel rồi tắt/restart.
6. Rollback P2–P5 bằng cách tắt các option rồi restart. Với P1, dừng gọi assign ở guard/middleware hoặc tắt bằng cờ của ứng dụng vì assign tự nó bật enrichment cho application logs; nếu downgrade package về 0.2.1 thì phải rollback code assign/API mới đồng thời. Không downgrade riêng package khi app đang gọi method mới.

## 10. Kết quả review thiết kế

| Mức | Phát hiện tại baseline | Quyết định và ca nghiệm thu |
| --- | --- | --- |
| Cao | Snapshot của Config Client merge overrides, remote và defaults trước get(). status remote chưa đủ để xác nhận nguồn toggle. | Mục 6 dùng snapshot chỉ có nguồn remote hoặc kết quả remote riêng của loader. Test local override, default, placeholder phụ thuộc local và env còn sót. |
| Cao | HttpLogLifecycle ghi start trước ALS và có thể return sớm ở completion. Correlation ID do client gửi có thể trùng. | P1/P3 lấy đúng ctx theo object, đóng cả khi exclude hoặc tắt end. Test hai request cùng ID có caller khác nhau và task chạy sau response. |
| Cao | Text formatter chỉ thấy dòng Pino sau serialize. Lấy lại giá trị từ closure sẽ làm mất tác dụng redaction. | P3 truyền tên key theo lần ghi. Test remove/censor, collision với global, record lồng nhau và không xuất marker ở cả hai định dạng. |
| Cao | Interceptor không thấy lỗi guard trước handler. Serializer lỗi hiện tại có thể đổi type của projection, còn stack gốc chứa message. | P5 dùng bridge trước khi gửi response, giới hạn projection và dùng serializer nhận biết projection HTTP. Test 400/500, cause, redaction và completion duy nhất. |
| Trung bình | Một chuỗi đứng sau object có thể là context do Nest thêm. | P4 chỉ flatten bộ ba (plainObject, message, context) khi bật legacyObjectFirst, với ngoại lệ explicit stack ở mục 4. Test static, instance và logger.error có stack. |

**Phạm vi xác minh.** Các phát hiện trên là rủi ro khi triển khai parity. Bản review đã kiểm tra cách Nest chuyển đối số và Pino serialize object lỗi trên dependency của repo. Hành vi loader, filter và KafkaConsumer thực tế của Chain Integration Service cần xác minh tại staging bằng các bước mục 9.

## 11. Kiểm chứng triển khai

- `npm ci`, `npm test` và `npm pack --dry-run` thành công cục bộ trên Node.js 22.22.2. Bộ test đạt 66/66 và package 0.3.0 chứa 57 tệp.
- Đã build một ví dụ TypeScript dùng các type công khai, factory Config Client và API theo request từ `dist`.
- `graphify update .` đã cập nhật graph cục bộ lên 535 node và 1.002 edge.
- Kiểm thử với loader, filter và Kafka consumer thực tế còn chờ đợt staging của Chain Integration Service theo mục 9.
