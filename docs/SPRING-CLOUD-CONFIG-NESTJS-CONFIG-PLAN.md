# Kế hoạch nâng cấp Spring Cloud Config: phối hợp với @nestjs/config qua registerAs

- Ngày lập: 2026-12-16 (GMT+7). Cập nhật cùng ngày: thêm bind có kiểu bằng schema (mục 3.4), biến môi trường ghi đè remote như Spring Boot (mục 2.2, 3.7), `namespace()` theo quy tắc `Binder` của Spring, bỏ lỗi `namespace-conflict` (mục 2.3, 3.3). Quyết định 4, 7–10 đã chốt. Bỏ các phần giữ tương thích với 0.3.0.
- Trạng thái: đã triển khai trong 0.4.0 ngày 2026-12-17. Kết quả kiểm thử ở mục 7. Quyết định 6 được sửa theo kết quả đối chứng Java.
- Repository: https://github.com/phanducquang/nestjs-common-lib
- Baseline: main @ [cbfcb21948ac3b45e2bc164769036b38066d64ef](https://github.com/phanducquang/nestjs-common-lib/commit/cbfcb21948ac3b45e2bc164769036b38066d64ef), package 0.3.0.
- Phiên bản: 0.4.0.
- Phạm vi thay đổi: Config Client 0.3.0 chưa được service nào sử dụng. Kế hoạch được đổi API và hành vi của Config Client, không cần giữ tương thích hay cung cấp đường chuyển đổi từ 0.3.0.
- Tài liệu liên quan: [plan gốc của Config Client](SPRING-CLOUD-CONFIG-CLIENT-PLAN.md), [hướng dẫn sử dụng mục 3](../USAGE.md).

## 1. Bối cảnh và mục tiêu

Config Client hiện cấp cấu hình qua `SpringCloudConfigService` (DI) hoặc `loadSpringCloudConfig()` (trước `NestFactory.create()`). Snapshot chỉ có `get(key)`, `require(key)` và `metadata()` trên key phẳng kiểu Spring như `database.host`. Plan gốc mục 4.5 ghi rõ `ConfigService.get()` của `@nestjs/config` không đọc snapshot. Ứng dụng đang dùng `@nestjs/config` phải tự inject `SpringCloudConfigService` vào từng factory.

Phần lớn service NestJS tổ chức cấu hình bằng `registerAs('database', () => ({ ... }))`, nạp qua `ConfigModule.forRoot({ load })` hoặc `forFeature`, rồi đọc bằng `ConfigService.get('database.host')` hoặc `@Inject(databaseConfig.KEY)` với `ConfigType<typeof databaseConfig>`.

Giá trị trên Config Server không có kiểu đích. YAML `port: "5432"` đến Nest là chuỗi, `max-size` không tự khớp với field `maxSize`. Java giải quyết việc này bằng `Binder` và `@ConfigurationProperties`, dựa trên kiểu của class đích. Interface TypeScript bị xóa khi chạy, nên Nest cần một mô tả kiểu tồn tại lúc chạy để làm việc tương đương.

**Mục tiêu**

1. Ứng dụng tạo namespace `@nestjs/config` từ snapshot Spring Cloud Config bằng chính `registerAs`.
2. Ứng dụng khai báo kiểu đích bằng schema của thư viện. Trình biên dịch kiểm tra schema khớp với interface của ứng dụng. Thư viện ghép tên nới lỏng và chuyển kiểu theo quy tắc `Binder` của Spring, ví dụ `max-size: "20"` → `maxSize: 20`.
3. Tất cả namespace và `SpringCloudConfigService` dùng chung một lần tải cho mỗi ứng dụng.
4. Thứ tự ưu tiên giống Spring Boot: biến môi trường OS thắng Config Server, để cùng môi trường triển khai thì service Java và Nest đọc ra cùng giá trị.
5. Giữ các quy tắc đã đối chứng với Java ở plan gốc: tải hai pha, fallback optional/local-only, điều kiện bật remote bằng `SPRING_CONFIG_IMPORT`, placeholder, mã lỗi.
6. Không thêm dependency runtime. Thư viện không import `@nestjs/config`.

**Ngoài phạm vi**: refresh/hot reload, đổ cấu hình vào `process.env`, các nguồn command-line args và `SPRING_APPLICATION_JSON` của Spring Boot, kiểu `Duration`/`DataSize`, converter tùy chỉnh, adapter zod/Joi/Standard Schema (xem quyết định 5).

## 2. Hành vi đã đối chiếu

### 2.1. @nestjs/config

Đã đọc source `@nestjs/config` 4.0.4 (CommonJS, dòng đi với Nest 11) và 12.1.1 (bản mới nhất, ESM, peer `@nestjs/common ^11 || ^12`).

| Hành vi | Hệ quả thiết kế |
| --- | --- |
| `registerAs(token, factory)` chỉ gắn `KEY`, token và `asProvider()` vào chính hàm `factory`, rồi trả lại hàm đó | Thư viện chỉ cần trả một hàm `() => Promise<object>`. Ứng dụng tự gọi `registerAs` từ bản `@nestjs/config` của họ, nên không có ràng buộc phiên bản hay CJS/ESM |
| Provider của factory là `{ useFactory: factory, inject: [] }` | Factory không nhận DI. Snapshot phải đến từ một đối tượng tạo ngoài DI và dùng chung giữa các factory |
| `ConfigFactory` có thể trả `Promise`, `ConfigType<T>` tự bỏ lớp `Promise` | Factory async vẫn giữ kiểu cho `@Inject(KEY)`. Kiểu trả về của `bind` quyết định `ConfigType` |
| `forRoot` gộp kết quả factory vào internal config tại `token` (`setProperty(host, token, partial)`). `forFeature` chờ cấu hình gốc nạp xong | `ConfigService.get('database.host')` đọc object lồng nhau. Object được giữ theo tham chiếu |
| `ConfigService.get()` tra internal config trước, rồi đến validated env, cuối cùng `process.env` (cả 4.x và 12.x) | Giá trị từ namespace thắng env trùng tên đường dẫn. `ConfigModule.forRoot({ validate })` chỉ kiểm env, không kiểm namespace |
| 4.x gán `.env` vào `process.env` đồng bộ ngay trong lời gọi `forRoot()`. 12.x cũng vậy, trừ khi có `validate` hoặc `validationSchema`: khi đó việc gán diễn ra sau một `await` | `SpringCloudConfigModule.forRoot()` của 0.3.0 kiểm tra `SPRING_CONFIG_IMPORT` ngay khi mảng `imports` được dựng. Đo với app thật: biến chỉ có trong `.env` bị bỏ qua (status `disabled`, 0 request) khi module Spring đứng trước `ConfigModule.forRoot()` ở cả 4.x và 12.x, và khi 12.x có `validate` dù đứng sau. Mọi cách đăng ký module phải quyết định lúc provider chạy (quyết định 4) |
| `setProperty` của 12.x từ chối `__proto__`, `constructor`, `prototype` | Thư viện vẫn tự chặn các segment này khi dựng object, không dựa vào phiên bản `@nestjs/config` |

### 2.2. Spring Boot: biến môi trường và nguồn `overrides` của server

Đã chạy ngày 2026-12-16 bằng fixture của repo (Java 17, Spring Boot 3.5.0, Spring Cloud Config Server/Client 4.3.0, Native backend, luồng Config Data `spring.config.import=configserver:`). Key `pool.size` có giá trị 4 ở `application.yml`, 6 ở `fin-knowledge.yml`, 8 ở `fin-knowledge-prod.yml`. Server override đặt bằng `spring.cloud.config.server.overrides[pool.size]=77`.

| # | Trường hợp | Java đọc `pool.size` | Nest 0.3.0 |
| --- | --- | --- | --- |
| A | Profile `prod`, không đặt env | 8 | 8 |
| B | Profile `prod`, env `POOL_SIZE=99` | 99 | 8 |
| C | Như B, remote đặt `spring.cloud.config.allow-override=false`, `override-none=true` hoặc `override-system-properties` true/false | 99 | 8 |
| D | Profile `prod`, server override 77, không đặt env | 8 | `"77"` |
| E | Như D, env `POOL_SIZE=99` | 99 | `"77"` |
| F | Chỉ profile `default`, server override 77, không đặt env | 77 | `"77"` |
| G | Như F, env `POOL_SIZE=99` | 99 | `"77"` |

**Kết luận**

- Biến môi trường luôn thắng Config Server với luồng Config Data. Các cờ `allow-override`, `override-none`, `override-system-properties` trên remote không đổi kết quả, nên Nest không cần đọc các cờ này.
- Nguồn `overrides` của server đứng đầu response của cả hai pha. Client Java đặt tên `configserver:overrides` cho nguồn này ở cả hai pha. `MutablePropertySources` chỉ giữ một nguồn cho mỗi tên, ở vị trí của lần thêm sau cùng, tức pha default. Vì vậy khi tải hai pha, `overrides` xếp dưới các file chỉ có ở pha active (D: 8). Khi chỉ có một pha, `overrides` vẫn đứng đầu (F: 77). Log TRACE của `ConfigDataEnvironment` xác nhận thứ tự thêm nguồn. Nest 0.3.0 luôn để `overrides` đứng đầu nên lệch ở D và E.

### 2.3. Spring Binder: giá trị đơn, key con và danh sách

Đã chạy `Binder.get(env).bind(...)` của Spring Boot 3.5.0 trực tiếp, với các `MapPropertySource` xếp theo ưu tiên và `SystemEnvironmentPropertySource` cho env. Prefix là `x`, cột "Nguồn" liệt kê từ ưu tiên cao xuống thấp.

**Bind vào `Map<String, Object>`** (tương ứng `namespace()` không kiểu)

| # | Nguồn | Kết quả |
| --- | --- | --- |
| 1 | Một nguồn có `x.a=1` và `x.a.b=2` | `{a=1}` |
| 2 | `x.a=1` / `x.a.b=2` | `{a=1}` |
| 3 | `x.a.b=2` / `x.a=1` | `{a={b=2}}` |
| 4 | `x.a.b=2, x.a.c=3` / `x.a=1` | `{a={b=2, c=3}}` |
| 5 | env `X_A=1` / remote `x.a.b=2` | `{a=1}` |
| 6 | env `X_A_B=2` / remote `x.a=1` | `{a={b=2}}` |
| 7 | env `X_POOL=10, X_POOL_SIZE=5` | `{pool=10}` |
| 8 | env `X_MAX_SIZE=9` / remote `x.max-size=1` | `{max={size=9}, max-size=9}` |
| 9 | env `X_MAXSIZE=9` / remote `x.max-size=1` | `{maxsize=9, max-size=9}` |
| L1 | `x.hosts[0]=a` / `x.hosts[0]=b, x.hosts[1]=c` | `{hosts={0=a, 1=c}}` |
| L2 | `x.hosts=a,b` | `{hosts=a,b}` (chuỗi) |
| L3 | `x.hosts=a,b` / `x.hosts[0]=z` | `{hosts=a,b}` |
| L4 | env `X_HOSTS_0=e` / remote `x.hosts[0]=b, x.hosts[1]=c` | `{hosts={0=e, 1=c}}` |
| L5 | Một nguồn có `x.a=1` và `x.a[0]=z` | `{a=1}` |
| C1 | `x.max-size=1` / `x.maxSize=2` | `{max-size=1, maxSize=1}` |

**Bind vào kiểu cụ thể** (tương ứng `bind()` có schema)

| # | Nguồn | Kết quả |
| --- | --- | --- |
| T1 | `x.hosts[0]=a` / `x.hosts[0]=b, x.hosts[1]=c`, đích `List<String>` | `[a]` |
| T2 | env `X_HOSTS_0=e` / remote `x.hosts[0]=b, x.hosts[1]=c`, đích `List<String>` | `[e]` |
| T3 | env `X_HOSTS=e,f` / remote như T2, đích `List<String>` | `[e, f]` |
| T4 | `x.a.b=2` / `x.a=1`, đích `Integer` tại `x.a` | `1` |

**Kết luận**

- Spring không báo lỗi khi một đường dẫn vừa có giá trị đơn vừa có key con. Với `Map<String, Object>`, nguồn ưu tiên cao nhất có entry đó hoặc key con của nó quyết định. Trong cùng một nguồn, giá trị đơn thắng key con (1, 7, L5). Với kiểu cụ thể, kiểu đích quyết định: field giá trị đơn chỉ đọc đúng đường dẫn và bỏ qua key con (T4).
- Danh sách có kiểu được thay nguyên từ một nguồn, kể cả từ env (T1–T3). Trong `Map<String, Object>`, chỉ số chỉ là key của map nên phần tử được trộn giữa các nguồn (L1, L4).
- Mỗi tên key xuất hiện ở một nguồn thành một entry riêng. Giá trị của entry được tra theo tên nới lỏng qua mọi nguồn, nên `max-size` và `maxSize` cùng có giá trị của nguồn cao nhất (C1). Biến env dưới prefix thêm entry theo quy tắc map của Spring, kể cả khi đã khớp một key remote (8, 9).

## 3. Thiết kế

### 3.1. Source dùng chung: `createSpringCloudConfigSource`

```ts
export interface SpringCloudConfigSource {
  /** Tải lần đầu khi được gọi, các lần sau trả cùng snapshot. */
  load(): Promise<SpringCloudConfigSnapshot>;
  /** Factory cho registerAs: bind các key dưới prefix vào schema có kiểu. Cách khuyến nghị. */
  bind<T>(prefix: string, schema: ConfigObjectSchema<T>): () => Promise<T>;
  /** Factory cho registerAs: gom các key dưới prefix thành object, không chuyển kiểu. */
  namespace(prefix: string, options?: SpringConfigNamespaceOptions): () => Promise<SpringConfigNamespace>;
  /** Factory cho registerAs: ứng dụng tự map snapshot sang object. */
  map<T extends object>(mapper: (config: SpringCloudConfigSnapshot) => T): () => Promise<T>;
}

export function createSpringCloudConfigSource(
  options?: SpringCloudConfigOptions | (() => SpringCloudConfigOptions | Promise<SpringCloudConfigOptions>),
): SpringCloudConfigSource;
```

- `load()` lười: chỉ đọc env ở lần gọi đầu. Options factory chỉ được gọi khi có `SPRING_CONFIG_IMPORT`, như `useFactory` ở mục 3.2, đúng nguyên tắc "đọc env tại lúc gọi factory" của plan gốc. Bên trong gọi `loadSpringCloudConfig()`, nên dùng cùng thuật toán, thứ tự ưu tiên, fallback và mã lỗi với loader.
- Promise đang chạy được dùng chung, nên nhiều factory gọi cùng lúc chỉ tạo một chuỗi request. Khi tải thất bại, source xóa cache để lần bootstrap sau (ví dụ test e2e) thử lại thay vì nhận lỗi cũ.
- Mỗi source gắn với một bộ options. Hai ứng dụng trong cùng process muốn tải khác nhau thì tạo hai source. Chia sẻ một source giữa nhiều app nghĩa là dùng chung snapshot.
- Options dạng hàm thay cho `inject` của `forRootAsync`. Factory của `registerAs` không có DI, nên options cần DI dùng `forRootAsync`.
- Hàm độc lập `bindConfig(snapshot, prefix, schema)` dùng cùng binder cho `loadSpringCloudConfig()` hoặc `SpringCloudConfigService` khi không dùng `@nestjs/config`.

### 3.2. Module DI dùng cùng source: `SpringCloudConfigModule.forSource(source)`

Provider `SpringCloudConfigService` với `useFactory: async () => new SpringCloudConfigService(await source.load())`. Việc chọn env view diễn ra trong `load()`, nên không phụ thuộc thứ tự `ConfigModule.forRoot()` trong `imports`.

Các cách đăng ký còn lại dùng chung cơ chế này:

- `forRoot(options)` tương đương `forSource(createSpringCloudConfigSource(options))`.
- `forRootAsync({ imports, inject, useFactory })` luôn đăng ký provider với `imports` và `inject`. Provider kiểm tra `SPRING_CONFIG_IMPORT` trước. Không có biến này thì trả env view và **không gọi** `useFactory`. Có biến thì gọi `useFactory` rồi tải.
- `forSnapshot(snapshot)` giữ cách dùng cho snapshot đã tải trước `NestFactory.create()`.

Khi provider chạy, Nest đã xử lý xong mọi module trong `imports` của ứng dụng, kể cả `ConfigModule.forRoot()` dạng async. Vì vậy `SPRING_CONFIG_IMPORT` nạp từ `.env` luôn được thấy, bất kể thứ tự khai báo, phiên bản `@nestjs/config` hay có `validate` hay không (mục 2.1).

Ở env view, module trong `imports` và provider trong `inject` của `forRootAsync` vẫn được khởi tạo, kể cả `onModuleInit`, vì Nest tạo chúng trước khi gọi provider factory. 0.3.0 bỏ qua chúng. Ảnh hưởng chỉ đáng kể khi các module đó kết nối hệ thống ngoài lúc khởi tạo, ví dụ client Vault. USAGE ghi rõ điểm này.

### 3.3. Gom namespace không kiểu: `namespace(prefix)`

Dùng khi cần nhanh một object từ prefix mà không khai báo kiểu. `prefix` không bắt buộc trùng token của `registerAs`, ví dụ `registerAs('db', spring.namespace('spring.datasource'))`.

Kết quả bám theo `Binder` của Spring khi bind prefix vào `Map<String, Object>` (mục 2.3), để cùng dữ liệu cho cùng nội dung với Java.

1. **Liệt kê key.** Snapshot cần thêm khả năng liệt kê key nội bộ. Dùng một `WeakMap` riêng trong `snapshot.ts` (snapshot → danh sách nguồn đã sắp theo ưu tiên, resolver, cờ env view), để interface public `SpringCloudConfigSnapshot` chỉ gồm các thao tác đọc và ứng dụng vẫn tự dựng được snapshot giả cho test. `SpringCloudConfigService` đăng ký trỏ tới snapshot bên trong. Snapshot do ứng dụng tự dựng rồi đưa qua `forSnapshot` không có dữ liệu này. `namespace()` và `bind()` trên snapshot đó báo lỗi `validation` với `reason: 'namespace-unsupported'`.
2. **Tách segment.** `database.pool.max-size` → `['pool', 'max-size']`. `hosts[0]` → `['hosts', '0']`. Key trong ngoặc như `map[a.b]` giữ nguyên dấu chấm thành entry `a.b`, theo cú pháp bind `Map` của Spring. Segment rỗng hoặc `__proto__`/`constructor`/`prototype` gây lỗi `validation` với `reason: 'namespace-key'` và `key` là key gốc.
3. **Tập entry.** Mỗi tên key dưới prefix ở mỗi nguồn remote, `overrides`, `defaults` tạo một entry. Biến env dưới prefix tạo thêm entry theo quy tắc map của mục 3.5 (`DATABASE_POOL_SIZE` → `pool.size`), kể cả khi biến đó đã ghi đè một key remote (2.3, ca 8 và 9).
4. **Giá trị đơn hay object.** Với mỗi entry, nguồn ưu tiên cao nhất có entry đó hoặc key con của nó quyết định. Nếu nguồn đó có giá trị đơn tại entry thì lấy giá trị đơn, bỏ key con. Nếu không thì dựng object từ key con và áp dụng lại quy tắc cho từng entry con (2.3, ca 1–7, L5). Tình huống này không còn là lỗi.
5. **Giá trị.** Giá trị đơn được tra theo tên nới lỏng qua mọi nguồn theo thứ tự mục 3.7, nên `max-size` và `maxSize` cùng nhận giá trị của nguồn cao nhất (C1). Placeholder được resolve ngay khi factory chạy với mọi giá trị đơn được chọn. Placeholder lỗi làm bootstrap dừng với mã `placeholder`.
6. **Danh sách.** Chỉ số là entry như mọi key khác nên phần tử được trộn giữa các nguồn, như Java (L1, L4). Object có tập key đúng bằng `0..n-1` được trả dưới dạng mảng JS, các trường hợp khác giữ dạng object. Chuỗi CSV vẫn là chuỗi (L2, L3). Cần danh sách thay nguyên như Spring bind `List` thì dùng `bind` với `cfg.list`.
7. **Tên key.** Giữ nguyên (`max-size`). Option `keys: 'camelCase'` đổi segment kebab sang camelCase. Các tên trùng sau khi đổi đều tương đương theo tên nới lỏng nên có cùng giá trị, chỉ giữ một entry.
8. **Kết quả.** Object thường, đóng băng sâu, giá trị giữ kiểu JSON từ server hoặc chuỗi từ env. Prefix không có key nào trả `{}`.

### 3.4. Bind có kiểu: `bind(prefix, schema)`

#### Khai báo schema

Interface không dùng được ở runtime, nên thư viện cung cấp bộ dựng schema `cfg` không phụ thuộc thư viện ngoài. Có hai cách dùng, kết quả lúc chạy như nhau.

```ts
import { cfg, type ConfigSchema, type InferConfig } from '@internal/nestjs-common-lib';

// Cách 1: interface là nguồn kiểu, schema bị kiểm tra theo interface
export interface DatabaseConfig {
  host: string;
  port: number;
  maxSize: number;
  ssl: boolean;
  mode: 'primary' | 'replica';
  replicas: string[];
  labels: Record<string, string>;
  timeoutMs?: number;
}

export const databaseSchema: ConfigSchema<DatabaseConfig> = cfg.object({
  host: cfg.string(),
  port: cfg.integer({ default: 5432, min: 1, max: 65535 }),
  maxSize: cfg.integer({ default: 10 }),
  ssl: cfg.boolean({ default: false }),
  mode: cfg.enumOf(['primary', 'replica'], { default: 'primary' }),
  replicas: cfg.list(cfg.string(), { default: [] }),
  labels: cfg.record(cfg.string(), { default: {} }),
  timeoutMs: cfg.integer({ optional: true }),
});
```

```ts
// Cách 2: không viết interface, schema là nơi khai báo duy nhất
export const cacheSchema = cfg.object({
  host: cfg.string(),
  ttlSeconds: cfg.integer({ default: 60 }),
  prefix: cfg.string({ optional: true }),
});

export type CacheConfig = InferConfig<typeof cacheSchema>;
// { host: string; ttlSeconds: number; prefix?: string }
```

Cách 2 tránh khai báo mỗi field hai lần: thêm field vào schema thì kiểu cập nhật theo. Field có `default` luôn có giá trị nên không mang dấu `?`. `enumOf` suy ra union literal từ mảng truyền vào. Khi chỉ inject qua `ConfigType<typeof cacheConfig>`, không cần `InferConfig`, vì `ConfigType` đã lấy kiểu từ kết quả của `bind`.

`ConfigSchema<T>` ánh xạ từng property của `T` sang node tương ứng. Thiếu field, thừa field, sai kiểu node, `default` sai kiểu, hoặc field bắt buộc trong interface nhưng khai báo `optional: true` đều là lỗi biên dịch. Field tùy chọn (`timeoutMs?`) phải có `optional: true` hoặc `default`.

| Builder | Kiểu TypeScript | Tùy chọn |
| --- | --- | --- |
| `cfg.string()` | `string` | `default`, `optional`, `nonEmpty` |
| `cfg.integer()`, `cfg.number()` | `number` | `default`, `optional`, `min`, `max` |
| `cfg.boolean()` | `boolean` | `default`, `optional` |
| `cfg.enumOf(values)` | union các literal | `default`, `optional` |
| `cfg.list(item)` | `T[]` | `default`, `optional` |
| `cfg.record(item)` | `Record<string, T>` | `default`, `optional` |
| `cfg.object(shape)` | object lồng nhau | `optional` |

Schema là object thường, đóng băng, tái sử dụng được giữa nhiều prefix. Khi chạy, `bind` kiểm tra lại schema cho ứng dụng JavaScript và báo `validation` với `reason: 'bind-schema'` nếu sai.

#### Ghép tên theo relaxed binding của Spring

Mỗi field được tìm theo dạng đơn nhất của Spring: chữ thường, bỏ `-` và `_`. Field `maxSize` dưới prefix `database` khớp các key `database.max-size`, `database.maxSize`, `database.max_size`, `database.maxsize`.

- Giá trị lấy từ nguồn ưu tiên cao nhất có ít nhất một tên khớp, theo thứ tự ở mục 3.7. Tầng env được tra bằng tên suy ra từ đường dẫn kebab, ví dụ `DATABASE_MAXSIZE` rồi `DATABASE_MAX_SIZE`. Trong cùng một nguồn remote, thứ tự chọn là kebab (`max-size`), đúng tên field, rồi các dạng còn lại.
- Prefix cũng được so theo dạng đơn nhất, nên `bind('spring.datasource', ...)` đọc cả `spring.data-source.*`.
- Key dưới prefix không thuộc schema bị bỏ qua, giống mặc định `ignoreUnknownFields` của Spring.
- Kiểu trong schema quyết định cách đọc, nên không có xung đột giữa giá trị đơn và key con. Field giá trị đơn chỉ đọc đúng đường dẫn và bỏ qua key con (2.3, T4). Field `cfg.object` và `cfg.record` chỉ đọc key con. Field `cfg.list` thay nguyên danh sách từ một nguồn (T1–T3).
- Placeholder chỉ được resolve với key mà một field thực sự đọc. Key thừa có placeholder không làm dừng startup.

#### Chuyển kiểu

| Node | Giá trị nhận | Ghi chú |
| --- | --- | --- |
| `string` | Chuỗi. Số và boolean JSON được đổi bằng `String()` | Object hoặc mảng báo `bind-type` |
| `integer` | Số nguyên JSON. Chuỗi khớp `^[+-]?\d+$` sau trim, trong khoảng safe integer | `"5432"` → `5432`. `"12.5"`, `"0x10"`, `"1e3"` và chuỗi chỉ có khoảng trắng báo `bind-type`, như Spring báo `BindException` |
| `number` | Số hữu hạn JSON. Chuỗi thập phân thông thường, có thể có số mũ | `"Infinity"`, `"NaN"` báo `bind-type` |
| `boolean` | Boolean JSON. Chuỗi không phân biệt hoa thường `true/on/yes/1`, `false/off/no/0` | Theo tập giá trị của `StringToBooleanConverter` của Spring |
| `enumOf` | Chuỗi so với từng literal theo dạng đơn nhất | `REPLICA` và `replica` đều trả `'replica'`, như Spring bind enum |
| `list` | Key có chỉ số (`replicas[0]`), mảng JSON, hoặc chuỗi CSV (`a, b`). Ở tầng env: `DATABASE_REPLICAS_0`, `DATABASE_REPLICAS_0_` hoặc CSV `DATABASE_REPLICAS` | Toàn bộ danh sách từ một nguồn, không trộn phần tử giữa các nguồn. Env có danh sách thì thay nguyên danh sách remote. Chỉ số phải liên tục từ 0. Từng phần tử được chuyển kiểu theo `item`. Phần tử CSV được trim và giữ cả phần tử rỗng (`"a,,b"` → `['a', '', 'b']`), chuỗi rỗng là danh sách rỗng, như `Binder` của Spring |
| `record` | Các key con dưới đường dẫn, ví dụ `labels.team`. Ở tầng env: biến bắt đầu bằng `DATABASE_LABELS_`, tên key viết thường | Gộp entry từ mọi nguồn kể cả env theo ưu tiên, giống cách Spring bind `Map`. Tên key remote giữ nguyên |
| `object` | Các field con theo schema | Object không có field nào được cấu hình mà có field bắt buộc thì báo `bind-missing` |

Chuỗi rỗng ở node khác `string` và `list` được coi như không có giá trị, giống converter của Spring trả `null`, rồi áp dụng `default`, `optional` hoặc `bind-missing`. Nguồn thấp hơn không được đọc tiếp, như Java. Với `boolean` và `enumOf`, chuỗi chỉ có khoảng trắng cũng được coi như không có giá trị.

`get('replicas[1]')` vẫn trả theo key phẳng như hiện nay, khớp `Environment.getProperty()` của Java. `bind` khớp `Binder`. Hai cách đọc có thể khác nhau với danh sách có độ dài khác giữa các nguồn, giống bên Java.

#### Lỗi và kết quả

- Chuyển kiểu thất bại hoặc ngoài `min`/`max`: `validation` với `reason: 'bind-type'`.
- Thiếu field bắt buộc: `validation` với `reason: 'bind-missing'`.
- Key của danh sách hoặc record sai cấu trúc: `validation` với `reason: 'namespace-key'`.
- `key` trong lỗi là đường dẫn đầy đủ của field, ví dụ `database.max-size`. Message không chứa giá trị cấu hình.
- Kết quả là object thường, đóng băng sâu, chỉ có các field trong schema. Field `optional` không có giá trị thì không xuất hiện trong object.

### 3.5. Hành vi theo trạng thái snapshot

| Trạng thái | `bind(prefix, schema)` | `namespace(prefix)` | `map(fn)` |
| --- | --- | --- | --- |
| `remote` | Bind từ các nguồn theo thứ tự overrides → env → active → default → defaults | Gom từ các nguồn theo cùng thứ tự | `fn` nhận snapshot, đã có tầng env |
| `local-only`, `disabled` | Bind từ overrides → env → defaults | Gom từ các nguồn theo cùng thứ tự | Như trên |
| Env view (thiếu `SPRING_CONFIG_IMPORT`) | Mỗi field đọc env theo tên Spring suy ra từ đường dẫn kebab: `database.max-size` → `DATABASE_MAXSIZE`, rồi `DATABASE_MAX_SIZE` (dùng `environmentNames()` hiện có). Danh sách đọc `DATABASE_REPLICAS_0`, `DATABASE_REPLICAS_0_` hoặc CSV `DATABASE_REPLICAS`. Record đọc biến bắt đầu bằng `DATABASE_LABELS_`, tên key viết thường | Gom env theo quy tắc "Binding Maps from Environment Variables": `DATABASE_POOL_SIZE` → `pool.size`. Mất dấu `-` như Spring | `fn` nhận env view: `get('database.max-size')` thử tên chính xác rồi `environmentNames()` |

Env view của mọi API, kể cả `SpringCloudConfigService`, đọc theo tên nới lỏng của mục 3.7. Tên chính xác được thử trước, giống thứ tự của Spring, nên `get('DATABASE_HOST')` và `get('database.host')` cùng đọc `DATABASE_HOST`. Với `bind`, tên biến được suy ra từ schema nên chính xác, kể cả field kebab. Đây là lý do `bind` là cách khuyến nghị khi một khai báo cần chạy cả local `.env` lẫn môi trường có Config Server.

### 3.6. Trải nghiệm đích

```ts
// config/spring.ts
import { registerAs } from '@nestjs/config';
import { cfg, createSpringCloudConfigSource } from '@internal/nestjs-common-lib';
import { databaseSchema } from './database.schema';

export const spring = createSpringCloudConfigSource({
  requiredKeys: ['database.host'],
});

export const databaseConfig = registerAs('database', spring.bind('database', databaseSchema));

export const appConfig = registerAs('app', spring.bind('server', cfg.object({
  port: cfg.integer({ default: 3000, min: 1, max: 65535 }),
})));
```

```ts
// app.module.ts
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig, appConfig] }),
    SpringCloudConfigModule.forSource(spring),
  ],
})
export class AppModule {}
```

Với dữ liệu mẫu ở USAGE mục 3, bổ sung `database.max-size: "20"` và `database.ssl: "on"`, kết quả kiểm tra được:

- `@Inject(databaseConfig.KEY) db: ConfigType<typeof databaseConfig>` có kiểu `DatabaseConfig` và nhận `{ host: 'db.prod.example.test', port: 5432, maxSize: 20, ssl: true, mode: 'primary', replicas: [], labels: {} }` đã đóng băng.
- `ConfigService.get('database.maxSize')` trả số `20`. `app.get(ConfigService).getOrThrow('app.port')` trả `3000` trước `listen()`.
- Đổi `database.port` trên server thành `"abc"` làm bootstrap dừng với `Spring Cloud Config: validation [bind-type, key "database.port"]`.
- Stub server ghi nhận đúng 2 request (pha default và pha active) dù có hai namespace và một `SpringCloudConfigModule`.
- Bỏ `SPRING_CONFIG_IMPORT` và đặt `DATABASE_HOST=127.0.0.1`, `DATABASE_MAX_SIZE=5` trong `.env`: cùng mã cho `host = '127.0.0.1'`, `maxSize = 5`, không có request.
- Giữ Config Server và đặt `DATABASE_MAXSIZE=30` trong môi trường triển khai: `maxSize = 30` ở Nest, giống `@ConfigurationProperties` bên Java chạy cùng env. `SpringCloudConfigService.get('database.max-size')` trả chuỗi `"30"`.

### 3.7. Thứ tự ưu tiên như Spring Boot

#### Thứ tự mới, từ cao xuống thấp

| Tầng | Nguồn | Tương ứng Spring Boot |
| --- | --- | --- |
| 1 | `overrides` truyền trong options | Nguồn lập trình ưu tiên cao như command-line args, system properties |
| 2 | Biến môi trường, chụp lúc tải snapshot | `systemEnvironment` |
| 3 | Remote pha active, giữ thứ tự server | Config Data từ `configserver:` có profile |
| 4 | Remote pha default | Config Data từ `configserver:` không profile |
| 5 | `defaults` truyền trong options | `SpringApplication.setDefaultProperties` |

`overrides` đứng trên env vì đây là giá trị ứng dụng chủ động ép trong code. Plan gốc cũng dùng `overrides` để map biến env nghiệp vụ, nên đặt dưới env sẽ làm hỏng cách dùng đó.

#### Tra cứu tầng env

- Một key tra env theo `environmentNames()` đang dùng cho placeholder: tên chính xác, rồi `.`/`-` đổi thành `_`, rồi chữ hoa, rồi dạng bỏ `-` (`db.max-size` → `DB_MAXSIZE`, `DB_MAX_SIZE`). Quy tắc này đã được đối chứng với Java qua `fixture.env-url` ở plan gốc mục 7.
- Bổ sung chỉ số theo `SystemEnvironmentPropertyMapper` của Spring: `hosts[0]` khớp `HOSTS_0` và `HOSTS_0_`.
- Snapshot đã chụp env lúc tải. Tầng env dùng bản chụp đó, nên đổi `process.env` sau khi tải không đổi giá trị, như hiện nay.
- Biến `SPRING_*` dùng để bootstrap vẫn được đọc như cũ. Chúng cũng có thể ghi đè key cấu hình trùng tên, ví dụ `SPRING_PROFILES_ACTIVE` với `spring.profiles.active`, giống Java.

#### Phạm vi áp dụng

Tầng env có mặt ở mọi nơi đọc snapshot: `get`, `require`, placeholder, `requiredKeys`, `validate`, `bind`, `namespace`, `map`. Áp dụng cho trạng thái `remote`, `local-only` và `disabled`. Một key bắt buộc có thể được đáp ứng chỉ bằng env, giống Java.

Placeholder resolve theo cùng thứ tự. `${pool.size}` lấy `POOL_SIZE` nếu có, kể cả khi remote có `pool.size`. Hiện nay Nest tra cấu hình trước rồi mới tới env, nên trường hợp này đang lệch Java.

#### Kiểu giá trị

Biến môi trường luôn là chuỗi. `get('pool.size')` trả `8` khi lấy từ remote nhưng trả `"99"` khi env ghi đè. Java không gặp vấn đề này vì `getProperty(key, Integer.class)` tự chuyển kiểu. Với Nest, dùng `bind` để có kiểu ổn định, hoặc tự chuyển sau `get`.

#### Nguồn `overrides` của server

Gộp các nguồn remote trùng tên giữa hai pha như client Java. Nguồn có tên xuất hiện ở cả hai pha chỉ giữ bản ở vị trí pha default. Thứ tự sau gộp là các nguồn chỉ có ở pha active, rồi toàn bộ nguồn của pha default. Kết quả khớp D và F ở mục 2.2: server override xếp dưới file profile khi tải hai pha, đứng đầu khi chỉ có một pha. Các file trùng tên như `application.yml` có cùng nội dung ở hai pha nên giá trị hiệu lực không đổi.

## 4. Quyết định

| # | Câu hỏi | Kết luận |
| --- | --- | --- |
| 1 | Env view có đọc tên nới lỏng không, kể cả `SpringCloudConfigService`? | Có, cho mọi API để thống nhất với tầng env ở mục 3.7. Tên chính xác được thử trước như Spring. `bind` suy ra tên biến chính xác từ schema. `namespace` dùng quy tắc map của Spring và chấp nhận mất dấu `-` |
| 2 | Tên key mặc định của `namespace` giữ kebab hay đổi camelCase? | Giữ nguyên, camelCase là option. Khi cần tên field kiểu TypeScript thì dùng `bind` |
| 3 | Có cung cấp subpath `@internal/nestjs-common-lib/nestjs-config` bọc sẵn `registerAs` không? | Không trong 0.4.0. Subpath đó phải import `@nestjs/config` và bắt thư viện chọn giữa 4.x (CJS) và 12.x (ESM). Ứng dụng tự gọi `registerAs` chỉ tốn một dòng |
| 4 | Có sửa `forRoot`/`forRootAsync` để quyết định env view lúc provider chạy không? | **Đã chốt 2026-12-16.** Có, như mục 3.2. Mọi cách đăng ký kiểm tra `SPRING_CONFIG_IMPORT` lúc provider chạy. `useFactory` và options factory của source không được gọi khi không có biến này. USAGE không cần ghi chú thứ tự import `ConfigModule` |
| 5 | Mô tả kiểu đích bằng schema riêng, class có decorator, hay zod/Standard Schema? | Schema riêng `cfg`. Decorator cần `emitDecoratorMetadata`, esbuild/tsx không hỗ trợ, và metadata không cho biết kiểu phần tử mảng hay union. Zod qua Standard Schema chỉ kiểm tra được giá trị, thư viện không đọc được danh sách field để ghép tên nới lỏng. Sau 0.4.0 có thể thêm hook nhận Standard Schema để kiểm tra thêm kết quả đã bind |
| 6 | Danh sách có nhận chuỗi CSV không? | **Đã chốt 2026-12-17.** Có, như Spring tách chuỗi phân cách bằng dấu phẩy khi bind vào `List`. Phần tử được trim và phần tử rỗng được giữ, chuỗi rỗng cho danh sách rỗng. Đề xuất ban đầu bỏ phần tử rỗng, nhưng `BindingProbe` cho thấy Spring giữ chúng (`a, b,,c` → `[a, b, "", c]`), nên làm theo Java |
| 7 | Env ghi đè remote là mặc định hay opt-in? | **Đã chốt 2026-12-16.** Luôn bật, không có option tắt, giống Spring Boot |
| 8 | `overrides` local đứng trên hay dưới env? | **Đã chốt 2026-12-16.** Trên env, như mục 3.7 |
| 9 | Có làm theo cách client Java xếp nguồn `overrides` của server khi tải hai pha không? | **Đã chốt 2026-12-16.** Có. Mục tiêu của thư viện là cùng giá trị với service Java dùng chung Config Server. Hành vi này có thể đổi ở bản Spring Cloud Config sau, nên bộ đối chứng phải giữ ca D và F để phát hiện |
| 10 | Khi một đường dẫn vừa là giá trị đơn vừa là cha của key khác, `namespace()` báo lỗi hay chọn như Spring? | **Đã chốt 2026-12-16** theo nguyên tắc làm giống Java. Chọn như `Binder` bind `Map<String, Object>` (mục 3.3), bỏ lỗi `namespace-conflict`. `bind` không gặp tình huống này vì kiểu trong schema quyết định cách đọc |

## 5. Thứ tự triển khai

| Bước | Vị trí và việc cần làm | Điều kiện hoàn thành |
| --- | --- | --- |
| 1. Liệt kê nguồn trong snapshot | `src/config-client/snapshot.ts`: `WeakMap` nội bộ lưu danh sách nguồn đã sắp, resolver và cờ env view. `SpringCloudConfigService` đăng ký trỏ tới snapshot bên trong. Interface public không đổi | Test hiện có đạt nguyên. Snapshot vẫn đóng băng, không lộ Map nội bộ |
| 2. Tầng env và thứ tự nguồn | `snapshot.ts`: tra cứu theo tầng overrides → env → remote → defaults thay cho một Map gộp sẵn. Placeholder, `requiredKeys`, `validate` dùng cùng hàm tra cứu. `environmentNames()` thêm chỉ số. Env view đọc theo tên nới lỏng. `client.ts`: gộp nguồn trùng tên giữa hai pha như mục 3.7 | Test cho từng tầng, placeholder ưu tiên env, key bắt buộc đáp ứng bằng env, chỉ số `HOSTS_0`/`HOSTS_0_`, gộp nguồn trùng tên ở ca một pha và hai pha. Sửa các test hiện có theo thứ tự mới |
| 3. Duyệt key theo prefix | File mới `src/config-client/keys.ts`: tách segment, dạng đơn nhất, chặn prototype key, xác định nguồn sở hữu danh sách, sinh tên env | Unit test table-driven cho segment, chỉ số thiếu, prototype key, prefix theo dạng đơn nhất, tên env của field kebab |
| 4. Namespace không kiểu | File mới `src/config-client/namespace.ts` dùng bước 3: phát hiện xung đột, camelCase, deep freeze, gom env theo quy tắc map | Test cho mọi ô của mục 3.3 và mọi ca Map ở mục 2.3 (1–9, L1–L5, C1), gồm `false`/`0`/chuỗi rỗng, key ngoài prefix, key trong ngoặc, mảng từ chỉ số liên tục và object từ chỉ số thiếu |
| 5. Schema và binder | File mới `src/config-client/schema.ts`: builder `cfg`, kiểu `ConfigSchema<T>`, `InferConfig<S>`, kiểm tra schema lúc chạy. File mới `src/config-client/bind.ts`: relaxed binding, chuyển kiểu, default/optional, lỗi `bind-*`, `bindConfig()` | Unit test cho từng ô của bảng chuyển kiểu, danh sách thay nguyên giữa nguồn, record gộp giữa nguồn, placeholder chỉ resolve ở field được đọc, lỗi không chứa giá trị. Test kiểu trong `test/types/*.ts` với `// @ts-expect-error` cho thiếu field, thừa field, sai kiểu node, `default` sai kiểu, field bắt buộc khai báo `optional`. Thêm `tsc --noEmit -p test/types` vào `npm test` |
| 6. Source | File mới `src/config-client/source.ts`: `createSpringCloudConfigSource`, memo promise, xóa cache khi lỗi, options dạng hàm, `bind`/`namespace`/`map` | Gọi đồng thời nhiều factory chỉ tạo một chuỗi request. Lỗi lần đầu, lần sau gọi lại được. Options factory chạy đúng một lần mỗi lần tải thành công và không chạy ở env view |
| 7. Nest DI | `module.ts`: `forSource(source)`, viết lại `forRoot` trên source, `forRootAsync` quyết định env view lúc provider chạy như mục 3.2. `src/index.ts` export `createSpringCloudConfigSource`, `bindConfig`, `cfg` và các kiểu `SpringCloudConfigSource`, `ConfigSchema`, `ConfigObjectSchema`, `InferConfig`, `SpringConfigNamespace`, `SpringConfigNamespaceOptions` | `SpringCloudConfigService` và các namespace đọc cùng snapshot. Test app thật với `.env` chứa `SPRING_CONFIG_IMPORT`, chạy `forSource`, `forRoot`, `forRootAsync` trên `@nestjs/config` 4.x và 12.x, mỗi tổ hợp ba cách khai báo: `ConfigModule.forRoot()` đứng trước, đứng trước có `validate`, `SpringCloudConfigModule` đứng trước. Mọi tổ hợp cho status `remote` và đúng số request (0.3.0 cho `disabled` ở 3/6 ô của mục 2.1). Ở env view, `useFactory` không được gọi, còn provider trong `inject` vẫn được tạo |
| 8. Test tích hợp @nestjs/config | Thêm devDependency `@nestjs/config@^4`. File `test/config-nestjs-config.test.cjs` với stub HTTP như `config-client.test.cjs`: `forRoot({ load })`, `forFeature` ở hai feature module, `@Inject(KEY)`, `asProvider()`, `ConfigService.get`, bootstrap lỗi khi required thất bại hoặc bind sai kiểu, optional dùng defaults, env view với `.env`. Chạy thêm một lần thủ công với `@nestjs/config` 12.x qua `require(esm)` của Node 22.12 | Đếm request, kiểm tra giá trị thực trong provider và listener, không chỉ kiểm tra module compile |
| 9. Đối chứng Java | Đưa các ca A–G của mục 2.2 vào `compare.cjs`, chạy Java và Nest với cùng env. Thêm chương trình Java bind trực tiếp như mục 2.3 (`Map<String, Object>`, `List<String>`, `Integer`) và so với `namespace()`, `bindConfig()` trên cùng nguồn, sau khi chuẩn hóa map có key `0..n-1` thành mảng. `ConfigReader.java` thêm `@ConfigurationProperties("binding")` dạng record có `int port`, `int maxSize`, `boolean ssl`, enum, `List<String>`, `Map<String,String>`, object lồng nhau, rồi in JSON. Fixture thêm `binding.port: "5432"`, `max-size`, `ssl: on`, enum viết hoa, danh sách có độ dài khác nhau ở `application.yml` và `fin-knowledge-prod.yml`, map có entry ở cả hai file. `compare.cjs` so JSON Java với `bindConfig()` dùng schema tương ứng. Thêm một lượt Java không có config import, chỉ có env, so với env view của `bind` | Java và Nest cho cùng giá trị ở mọi ca A–G, 1–9, L1–L5, C1, T1–T4 và cùng object trên `default`, `prod`, `prod,postgres`, Git label, lượt chỉ env và lượt có env ghi đè field kebab. Ghi kết quả vào mục 7 của plan gốc |
| 10. Bàn giao | USAGE mục 3 thêm "Dùng cùng @nestjs/config" và "Khai báo kiểu cấu hình" theo AGENTS.md, ví dụ bootstrap Fastify, bảng chuyển kiểu và mã lỗi `bind-*`. Viết lại các đoạn thứ tự ưu tiên, env view, `forRootAsync` và ví dụ `resolveDatabaseHost` theo hành vi mới, không cần ghi chú chuyển đổi từ 0.3.0. Cập nhật mục 4.4 và 4.5 plan gốc. Bump 0.4.0 | `npm test`, `npm run build`, `npm pack --dry-run`, smoke import tarball trong app sạch có và không có `@nestjs/config`, `npm run test:spring-interop`, `graphify update .` |

## 6. Rủi ro

- **Khác biệt còn lại với Binder của Java.** Binder hỗ trợ `Duration`, `DataSize`, converter tùy chỉnh, constructor binding và nhiều kiểu khác. 0.4.0 chỉ hỗ trợ tập node ở mục 3.4. Bước 8 chốt phạm vi tương thích bằng dữ liệu đối chứng. Field cần kiểu chưa hỗ trợ dùng `cfg.string()` rồi tự chuyển trong `map`.
- **Env trùng tên ngoài ý muốn.** Biến có sẵn trong môi trường có thể ghi đè key remote, giống Java: `PATH`, `HOME`, `PORT` với key `path`, `home`, `port`. Kubernetes tự thêm biến service link như `FIN_KNOWLEDGE_PORT=tcp://10.0.0.1:8080`, ghi đè key `fin-knowledge.port`. Service Java trong cùng pod gặp đúng vấn đề này, nên đây là hành vi Spring chứ không phải lỗi riêng của Nest. USAGE nêu cách xử lý: đặt `enableServiceLinks: false` và tránh key một segment trùng biến hệ thống.
- **Kiểu giá trị thay đổi theo nguồn.** Cùng key có thể là số khi lấy từ remote và chuỗi khi lấy từ env. Code kiểm `typeof value === 'number'` sau `get()` sẽ báo lỗi khi môi trường đặt biến. USAGE khuyên dùng `bind` hoặc tự chuyển kiểu.
- **Server override yếu hơn mong đợi.** Khi tải hai pha, override của server xếp dưới file profile, giống Java 4.3.0. Đội vận hành dùng `spring.cloud.config.server.overrides` để ép giá trị cho mọi service cần biết điều này. Plan ghi nhận và giữ kiểm thử, không sửa hành vi của Spring.
- **`namespace()` có entry trùng nghĩa.** Giống Java, kết quả có thể chứa cả `max-size` lẫn `maxSize`, hoặc thêm `max: { size }` từ biến `X_MAX_SIZE` (2.3, ca 8 và C1). Danh sách có thể trộn phần tử giữa các nguồn. USAGE nêu rõ và khuyên dùng `bind` khi cần object gọn và danh sách thay nguyên.
- **Schema lặp lại interface.** `ConfigSchema<T>` biến mọi lệch giữa hai bên thành lỗi biên dịch. Ứng dụng không cần interface riêng có thể dùng `InferConfig`.
- **Placeholder resolve sớm hơn với `namespace`.** `namespace` resolve mọi key dưới prefix lúc bootstrap. Key hợp lệ với Java nhưng thiếu biến ở Nest sẽ dừng startup. `bind` chỉ resolve field có trong schema nên ít rủi ro hơn.
- **Đóng băng object.** `ConfigService.set('database.host', ...)` trên namespace đóng băng không ném lỗi nhưng không đổi giá trị (đã chạy với `@nestjs/config` 4.0.4). Ghi trong USAGE. Không cung cấp option bỏ đóng băng ở 0.4.0.
- **Chia sẻ source ngoài ý muốn.** Source khai báo ở module scope được dùng chung giữa các app trong cùng process, kể cả test. USAGE hướng dẫn tạo source trong hàm khi test cần options khác nhau.

## 7. Kết quả triển khai

Đã chạy ngày 2026-12-17 trên Node.js 22, NestJS 11.

| Kiểm tra | Kết quả |
| --- | --- |
| `npm test` (build, `tsc -p test/types`, toàn bộ test Node) | Đạt hết, gồm 11 test `config-binding`, 5 test `config-nestjs-config` với `@nestjs/config` 4.0.4 và test kiểu `@ts-expect-error` cho `ConfigSchema<T>` |
| `test/config-nestjs-config.test.cjs` với `@nestjs/config` 12.1.1 qua `require(esm)` | 5/5 đạt, gồm ma trận `.env` 3 cách đăng ký × 3 thứ tự import đều cho status `remote` |
| `node test/fixtures/spring-config/compare.cjs` | Java và Nest khớp ở mọi lượt của plan gốc mục 7, các ca A–G, lượt env ghi đè field kebab, ba lượt chỉ env, và 27 ca `BindingProbe` (1–9, L1–L5, C1, T1–T4 cùng các ca CSV và chuỗi rỗng). Bảng chi tiết ở [plan gốc mục 7](SPRING-CLOUD-CONFIG-CLIENT-PLAN.md#kết-quả-xác-minh) |
| Ví dụ của USAGE mục 3 | Biên dịch với `strict` và chạy với stub server: 2 request, `database` nhận `maxSize: 20`. Bỏ `SPRING_CONFIG_IMPORT` và đặt `DATABASE_HOST`, `DATABASE_MAX_SIZE=5`: 0 request, `maxSize: 5` |

Chênh lệch đã sửa trong quá trình đối chứng: CSV giữ phần tử rỗng (quyết định 6) và `integer`/`number` báo `bind-type` với chuỗi chỉ có khoảng trắng.

Server override đến Nest dưới dạng chuỗi trong response, còn Java chuyển sang kiểu đích. `get('pool.size')` trả `"77"` ở ca F, giống giá trị env. Dùng `bind` để nhận số.
