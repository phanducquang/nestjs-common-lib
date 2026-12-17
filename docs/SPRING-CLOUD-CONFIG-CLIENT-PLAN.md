# Spring Cloud Config Client cho NestJS

**Mục tiêu** là để service NestJS dùng cùng Config Server, repository cấu hình và application/profile/label với service Java. Các ví dụ bên dưới dùng dữ liệu fixture. Phiên bản, URL, backend và phương thức xác thực của cụm nội bộ cần được xác nhận khi chạy staging.

## 1. Hành vi của Spring và hệ quả cho Nest

| Thành phần | Hành vi đã đối chiếu | Hệ quả thiết kế |
| --- | --- | --- |
| Config Server | Server chọn cấu hình qua `EnvironmentRepository`. Với Git, label có thể là branch, tag hoặc commit. Server gom cấu hình dùng chung, cấu hình theo ứng dụng và theo profile. | Nest gọi API HTTP của server hiện hữu. Việc đọc Git, Vault hoặc filesystem thuộc về server. [Environment Repository](https://docs.spring.io/spring-cloud-config/reference/server/environment-repository.html) |
| Hợp đồng HTTP | `GET /{application}/{profile}` hoặc thêm `/{label}` trả về Environment. Profiles có thể là danh sách phân cách bằng dấu phẩy. Phần tử đầu của `propertySources` có ưu tiên cao nhất. Server có thể trả 200 với danh sách rỗng, hoặc 404 tùy `accept-empty`. | Dùng JSON Environment để giữ nguồn và thứ tự. Giao cho server chọn label mặc định khi client bỏ trống. [Environment Repository](https://docs.spring.io/spring-cloud-config/reference/server/environment-repository.html) · [Java loader](https://github.com/spring-cloud/spring-cloud-config/blob/main/spring-cloud-config-client/src/main/java/org/springframework/cloud/config/client/ConfigServerConfigDataLoader.java) |
| Config Data Import | Từ Spring Boot 2.4, `spring.config.import` hỗ trợ `configserver:` và `optional:configserver:`. URL ghi trực tiếp trong import ưu tiên hơn URI cấu hình riêng. Boot đọc profile `default` rồi tải tiếp nếu phát hiện active profiles. Legacy bootstrap dùng bootstrap context và có quy tắc ưu tiên riêng. | Chọn luồng Config Data làm tham chiếu cho startup. Quy tắc trộn nguồn local của Nest được đặc tả riêng ở mục 4. [Spring Config Client 4.3](https://docs.spring.io/spring-cloud-config/reference/4.3/client.html) |
| Khả dụng | Spring có fail-fast, retry/backoff, nhiều URI và fallback label. Nhiều URI của một cụm và nhiều mục import là hai cơ chế khác nhau. Retry phụ thuộc phiên bản, ví dụ 4.3 và 5.1 có cách bật khác nhau. | Quy định rõ ngân sách retry, lỗi nào được fallback và thứ tự duyệt. MVP hỗ trợ một import HTTP với danh sách URI replica. [Client 4.3](https://docs.spring.io/spring-cloud-config/reference/4.3/client.html) · [Client 5.1](https://docs.spring.io/spring-cloud-config/reference/client.html) |
| Danh tính và refresh | Client có thể gửi Basic Auth, header tùy chỉnh, token cho backend và dùng TLS. Trong hệ Spring, refresh có thể phát sự kiện thay đổi Environment và tạo lại bean thuộc refresh scope. | Tách credential bootstrap khỏi dữ liệu remote. MVP cấp snapshot tại startup. Nest singleton đã khởi tạo cần cơ chế cập nhật riêng nếu triển khai refresh sau này. [Config Client](https://docs.spring.io/spring-cloud-config/reference/client.html) · [Spring Cloud Context](https://docs.spring.io/spring-cloud-commons/reference/spring-cloud-commons/application-context-services.html) |

## 2. Trải nghiệm đích

Ví dụ biến môi trường của một service dùng chung server có context path `/config`. Khi chạy thật, lấy URL và credential từ cấu hình triển khai.

```dotenv
SPRING_APPLICATION_NAME=fin-knowledge
SPRING_CLOUD_CONFIG_PROFILE=prod,postgres
SPRING_CONFIG_IMPORT=configserver:https://config.example.test/config
SPRING_CLOUD_CONFIG_LABEL=release-2026
```

Với Java, cấu hình tương ứng trong file local của service có dạng sau. Nest kích hoạt tải remote bằng biến `SPRING_CONFIG_IMPORT` và nhận các tham số còn lại qua env hoặc options. Nếu đội vận hành dùng file YAML local, ứng dụng có thể parse file rồi truyền các option như profile và label vào factory. YAML trong repository phía server được server đọc và phục vụ trực tiếp cho cả hai client.

```yaml
spring:
  application:
    name: fin-knowledge
  profiles:
    active: prod,postgres
  config:
    import: "configserver:https://config.example.test/config"
  cloud:
    config:
      label: release-2026
```

Package hiện tại export API Config Client. Đăng ký `SpringCloudConfigModule.forRoot()` một lần tại root. Ứng dụng có thể dùng riêng module cấu hình hoặc cấp cấu hình cho module logging lúc khởi tạo.

```ts
import { Module } from '@nestjs/common';
import {
  LoggingModule, SpringCloudConfigModule, SpringCloudConfigService,
} from '@internal/nestjs-common-lib';

const remote = SpringCloudConfigModule.forRoot({
  defaults: { 'observability.service-name': 'fin-knowledge' },
  requiredKeys: ['observability.service-name'],
});

@Module({
  imports: [
    remote,
    LoggingModule.forRootAsync({
      imports: [remote],
      inject: [SpringCloudConfigService],
      useFactory: (cfg: SpringCloudConfigService) => ({
        serviceName: String(cfg.require('observability.service-name')),
      }),
    }),
  ],
})
export class AppModule {}
```

Cùng một instance dynamic module được tái sử dụng để Nest chia sẻ provider. Một service khác có thể chỉ inject `SpringCloudConfigService`. Với port, đọc qua `app.get(SpringCloudConfigService)` sau `NestFactory.create()`, kiểm tra kiểu/khoảng rồi mới `listen()`. Các option cần trước cả `NestFactory.create()`, ví dụ chứng thư HTTPS của chính HTTP server, dùng loader độc lập và truyền snapshot qua `SpringCloudConfigModule.forSnapshot(snapshot)` để tránh fetch lần hai. Nest chờ async provider trước khi khởi tạo provider phụ thuộc. [Nest async providers](https://docs.nestjs.com/fundamentals/async-providers)

## 3. Đầu vào bootstrap và API

Đọc env tại lúc gọi factory để chạy được nhiều application context trong cùng process. App tự nạp env hoặc secret trước bootstrap. Tên dưới đây là tập con được cam kết. Option truyền rõ trong TypeScript ưu tiên hơn env tương ứng, sau đó mới đến mặc định.

| Option | Đầu vào tương thích | Quy ước MVP |
| --- | --- | --- |
| `name` | `SPRING_CLOUD_CONFIG_NAME` tương ứng `spring.cloud.config.name`, sau đó là `SPRING_APPLICATION_NAME` | Một tên hoặc chuỗi tên phân cách bằng dấu phẩy theo thứ tự gửi tới server. Bắt buộc có giá trị khi tải remote |
| `profiles` | `SPRING_CLOUD_CONFIG_PROFILE`, kế đến `SPRING_PROFILES_ACTIVE` | Trim, bỏ trùng giữ thứ tự, mặc định `default` |
| `labels` | `SPRING_CLOUD_CONFIG_LABEL` | Một hoặc nhiều label theo thứ tự fallback, bỏ trống thì bỏ segment |
| `uris` | `SPRING_CONFIG_IMPORT`, `SPRING_CLOUD_CONFIG_URI` | `SPRING_CONFIG_IMPORT` là điều kiện bật remote. URL trong import thắng URI. Import thiếu URL dùng danh sách URI, tiếp đến `http://localhost:8888` |
| `optional`, `enabled` | Prefix `optional:`, `SPRING_CLOUD_CONFIG_ENABLED` | `optional` tường minh thắng prefix. `enabled=false` bỏ qua mạng và vẫn validate local. Required mặc định. Chấp nhận boolean env `true/false`, báo lỗi giá trị khác |
| `username`, `password`, `headers` | `SPRING_CLOUD_CONFIG_USERNAME`, `SPRING_CLOUD_CONFIG_PASSWORD`, `SPRING_CLOUD_CONFIG_TOKEN` | Basic cần đủ cặp. Token Spring đi qua `X-Config-Token`; Bearer dùng header Authorization do ứng dụng cấp. Từ chối hai nguồn cạnh tranh cho cùng header |
| `timeoutMs`, `retry` | Option riêng của Nest | 5.000 ms mỗi request gồm đọc body. Mặc định một lần thử mỗi replica, có thể bật retry theo mục 5 |
| `defaults`, `overrides`, `requiredKeys`, `validate` | Option riêng của Nest | Map key chính xác. Ứng dụng có thể map rõ biến env nghiệp vụ vào overrides. Validator đồng bộ, ném lỗi khi snapshot chưa đủ để khởi động |

Cả chuỗi CSV và mảng string được chấp nhận cho profiles/labels/uris. Từ chối import scheme chưa hỗ trợ, danh sách nhiều import hoặc query options chưa triển khai bằng lỗi cấu hình dễ nhận biết. URI chỉ chấp nhận HTTP(S), giữ base path, từ chối userinfo/query/fragment. Với Basic/Bearer/token dùng HTTPS trên môi trường triển khai và CA nội bộ qua `NODE_EXTRA_CA_CERTS`. API `forRootAsync({ imports, inject, useFactory })` chỉ inject provider local sẵn có. Tránh vòng phụ thuộc khi provider cấu hình lại inject chính remote service.

Khi `SPRING_CONFIG_IMPORT` thiếu hoặc rỗng, client ở trạng thái `disabled`. Các lệnh gọi `get(key)` và `require(key)` đọc trực tiếp `process.env[key]` tại thời điểm gọi. Ứng dụng có thể tiếp tục đọc env bằng cơ chế hiện có của Nest. Chế độ này bỏ qua HTTP, async options factory, defaults/overrides và các kiểm tra bootstrap remote. URI, tên service hoặc `SPRING_CLOUD_CONFIG_ENABLED=true` riêng lẻ không bật client.

## 4. Thuật toán đọc và gộp cấu hình

1. Kiểm tra `SPRING_CONFIG_IMPORT` trước khi chuẩn hóa bootstrap. Khi bật remote, tải theo hai pha cho mỗi ứng viên label. Đầu tiên GET `/config/fin-knowledge/default/release-2026`. Nếu profiles được khai báo ở local, dùng danh sách đó. Nếu chưa có, xét `spring.profiles.active` ở nguồn thắng của pha default, gồm CSV, mảng chuỗi hoặc các key phẳng có chỉ số. Nếu tập hiệu lực khác `default`, tải `/config/fin-knowledge/prod,postgres/release-2026`. Chỉ pha đầu quyết định profiles. Profile groups, include và relaxed binding đầy đủ dành cho giai đoạn sau.
2. Dùng URL builder giữ path prefix, encode từng thành phần, giữ dấu phẩy giữa các profile. Với slash trong Git label, dùng quy ước Spring `(_)` (ví dụ `feature/foo` thành `feature(_)foo`). Kiểm tra tên và segment tránh rỗng, `.`, `..` hay ký tự điều khiển. Chọn `Accept: application/json` để nhận giá trị thông thường; định dạng vendor có origin metadata nằm ngoài MVP. [Java loader và cách dựng path](https://github.com/spring-cloud/spring-cloud-config/blob/main/spring-cloud-config-client/src/main/java/org/springframework/cloud/config/client/ConfigServerConfigDataLoader.java)
3. Validate response là object, có `name`, `profiles` và `propertySources` dạng mảng các `{name, source}`. `label/version/state` có thể null hoặc thiếu. Chấp nhận field mở rộng. Nhận giá trị JSON đúng kiểu qua exact key, kể cả key có dấu chấm hoặc `[0]`. Duyệt source từ đầu, giữ giá trị đầu tiên khác null cho từng key. `false`, `0`, chuỗi rỗng đều có giá trị. Dùng Map hoặc object không prototype, không gán key remote vào object lồng nhau bằng deep-set.
4. Trong cùng label, gộp ưu tiên từ cao xuống thấp: **overrides local → biến môi trường → remote pha active → remote pha default → defaults local**. Từ 0.4.0, biến môi trường đứng trên remote như `systemEnvironment` của Spring Boot, và nguồn remote có tên xuất hiện ở cả hai pha (ví dụ source overrides do server trả về) chỉ giữ vị trí ở pha default như client Java. Chi tiết và kết quả đối chứng ở [plan 0.4.0](SPRING-CLOUD-CONFIG-NESTJS-CONFIG-PLAN.md) mục 2.2 và 3.7. Danh sách/map xuất hiện dưới dạng giá trị JSON tại một key được thay nguyên giá trị. Các key phẳng như `hosts[0]` được truy xuất nguyên văn. Hỗ trợ placeholder MVP dạng `${key}` và `${key:default}` trong giá trị chuỗi sau merge, xử lý nhiều tham chiếu và tham chiếu bắc cầu. Tra theo cùng thứ tự ưu tiên, nên `${DB_HOST}` đọc trực tiếp biến môi trường. Thiếu key không có default, chu kỳ hay biểu thức lồng ngoài tập hỗ trợ phải có lỗi khi sử dụng key đó. Resolve lười để placeholder riêng của ứng dụng Java trong cấu hình chung không cản startup của Nest. Không thực thi biểu thức.
5. Snapshot chỉ xuất hiện sau khi hoàn tất mọi pha và validate các key ứng dụng yêu cầu. API `get(key)` trả giá trị JSON hoặc undefined, `require(key)` báo lỗi thiếu key; `metadata()` trả trạng thái `remote|local-only|disabled`, app, profiles, label, version/state của pha cuối. Trả dữ liệu chỉ đọc, tránh lộ tham chiếu cho phép thay đổi snapshot; không đổ config vào `process.env`. TypeScript generic đơn thuần không thay cho kiểm tra kiểu ở runtime. Đối với app dùng `@nestjs/config`, từ 0.4.0 `createSpringCloudConfigSource()` cấp factory cho `registerAs` (`bind` theo schema `cfg`, `namespace`, `map`), nên `ConfigService.get()` đọc được cấu hình remote qua namespace. Thiết kế ở [plan 0.4.0](SPRING-CLOUD-CONFIG-NESTJS-CONFIG-PLAN.md) mục 3. [Nest configuration](https://docs.nestjs.com/techniques/configuration)

**Fixture bắt buộc** cho `GET /config/fin-knowledge/prod,postgres/main`:

```json
{
  "name": "fin-knowledge", "profiles": ["prod", "postgres"],
  "label": "main", "version": "abc123", "state": null,
  "propertySources": [
    {"name": "fin-knowledge-postgres.yml", "source": {"pool.size": 12, "feature.enabled": false}},
    {"name": "application.yml", "source": {"pool.size": 4, "feature.enabled": true, "pool.min": 0}}
  ]
}
```

Kết quả remote phải là `pool.size=12`, `feature.enabled=false`, `pool.min=0`. Nếu app khai báo `overrides: {'pool.size': 20}`, cả controller và factory logging phải đọc được 20.

## 5. Hành vi khi server lỗi hoặc có nhiều replica

Đây là chính sách đề xuất cho Nest, với kết quả có thể kiểm thử độc lập phiên bản Java.

| Tình huống | Hành vi |
| --- | --- |
| HTTP 200 và danh sách source rỗng | Kết quả remote hợp lệ. Chạy requiredKeys/validate. Cấu hình chia sẻ vẫn có thể tồn tại khi sai tên app, nên chọn key bắt buộc đặc thù service khi cần phát hiện tình huống này |
| Timeout, mất kết nối, 429, 502/503/504, các 5xx khác | Thử replica kế tiếp của cùng label/pha. Khi hết replica mới retry một vòng. Hết ngân sách thì required báo lỗi, optional dùng local-only |
| HTTP 404 | Thử replica còn lại một lượt, rồi label kế tiếp nếu tất cả trả 404. Khi đổi label, bắt đầu lại từ default, bỏ cả kết quả pha trước của label cũ. Hết label xử lý như remote unavailable |
| 400, 401/403, redirect, TLS certificate sai, malformed JSON hoặc schema sai | Dừng với lỗi phân loại, kể cả optional. Đây là quyết định nhằm phát hiện thông tin xác thực hoặc deployment sai. Không gửi lại credential theo redirect |
| Local options sai, required key thiếu, validator thất bại | Dừng trước listen ở cả required/optional. Hủy timer/request đang chờ khi kết thúc hoặc caller abort |

Khi một vòng có cả 404 và lỗi tạm thời mà không có phản hồi thành công, xử lý như lỗi tạm thời của label hiện tại. Khi bật retry, mặc định đề xuất 3 vòng tổng cộng (tính cả vòng đầu), backoff 250 ms nhân 2, tối đa 2 giây mỗi khoảng chờ. Giới hạn tổng bootstrap mặc định 30 giây cho mọi label, replica, pha và khoảng chờ; giới hạn từng request lấy min với thời gian còn lại. Từ chối số lần thử hoặc timeout không hợp lệ. Khi optional thất bại ở pha active, bỏ toàn bộ remote snapshot để tránh chạy production bằng cấu hình default một phần.

Ghi chẩn đoán bằng Nest Logger hoặc callback cục bộ với mã lỗi, app, profile, label, HTTP status và thời gian. Loại thông tin xác thực, response body, giá trị key và header khỏi cả log lẫn exception public. Không cần AppLogger trong đường bootstrap. MVP nạp lại khi ứng dụng khởi động lại; refresh thủ công, Spring Cloud Bus, discovery, mTLS chuyên biệt và cache đĩa thuộc các bước mở rộng theo hạ tầng.

## 6. Thứ tự triển khai trong repository

| Bước | Vị trí và việc cần làm | Điều kiện hoàn thành |
| --- | --- | --- |
| 1. Hợp đồng | Tạo `src/config-client/options.ts`, `environment.ts`; mô tả public types, mã lỗi, validate env/options, precedence và fixture bên trên. Dùng Node 22, TypeScript strict. | Unit test table-driven cho URI import, profile, label, disabled, options sai. Chưa có HTTP ở bước này |
| 2. Transport và loader | `src/config-client/client.ts`: `loadSpringCloudConfig(options?)`, dùng fetch + AbortController, local URL builder, phân loại lỗi, deadline, labels/replicas, hai pha. Cho phép inject fetch và delay nội bộ để kiểm thử. | HTTP stub xác nhận URL, thứ tự, số lượt gọi, prefix, headers và tổng thời gian. Log và lỗi không chứa secret đánh dấu trong fixture |
| 3. Snapshot | `src/config-client/snapshot.ts`: merge, placeholder, metadata, requiredKeys và validate. Thuật toán thuần, độc lập Nest. | Fixture đúng kết quả, chống sửa snapshot, kiểm thử null/false/0, key có dấu chấm/chỉ số, vòng tham chiếu và pha thất bại |
| 4. Nest DI | `src/config-client/module.ts`, `service.ts` và export bổ sung qua `src/index.ts`. Một async provider singleton cho snapshot trên mỗi app/registration. `forRoot`, `forRootAsync`, `forSnapshot` dùng chung service. Đăng ký rõ ràng qua imports. | Hai consumer khởi tạo đồng thời dùng cùng snapshot và chỉ fetch một chuỗi. Hai app trong cùng process có thể dùng hai server/profile khác nhau. App chỉ import LoggingModule không tạo outbound request |
| 5. Đối chứng | `test/config-client*.test.cjs` dùng Node test runner như repo. Fixture liên thông dùng Spring Config Server thật với native backend và file YAML cục bộ, cùng một Java Config Client tối giản. Ghi phiên bản Boot/Cloud BOM/Config Server cụ thể và lệnh chạy fixture trong tài liệu test. | Cùng app/profiles/label cho cùng giá trị hiệu lực trên tập key chung; lưu kết quả và phiên bản. Chạy thêm với staging nếu được cung cấp endpoint và quyền đọc |
| 6. Bàn giao | Thêm README cho cấu hình tối thiểu, Basic Auth, CA, fallback và dùng với logging/DB; ví dụ cho endpoint không cần HTTP adapter. Giữ entry point CommonJS và declarations hiện có. | `npm test`, `npm run build`, `npm pack --dry-run`, smoke import từ tarball và `graphify update .`; bộ test logging hiện tại vẫn đạt |

### Ma trận kiểm thử liên thông

- Backend fixture chứa `application.yml`, `fin-knowledge.yml`, `fin-knowledge-prod.yml`, `fin-knowledge-postgres.yml` với cùng key có các giá trị phân biệt. So Java và Nest ở `default`, `prod`, `prod,postgres`, rồi đảo thứ tự profiles. Chọn vài key chỉ có trong file chung hoặc file riêng. Kiểm tra remote kích hoạt profile từ pha default.
- Native backend dùng cho thứ tự nguồn; với hành vi Git label, dùng repository Git fixture có hai branch hoặc mock đã đối chiếu response thật. Thử label vắng, label chứa slash, label đầu 404, label sau thành công, và response không có version/state. Không dùng native fixture để tuyên bố đã kiểm chứng Git checkout.
- Stub phải mô phỏng body chậm sau khi đã có HTTP headers, server luôn 503, replica đầu lỗi/replica sau tốt, 401, JSON sai, danh sách rỗng, hủy trong backoff, và pha default thành công nhưng pha active thất bại. Đếm request và xác nhận kết quả từng ô ở mục 5.
- Khởi động một Nest app dùng `forRootAsync` của module nghiệp vụ và cấu hình port trước listen; required lỗi thì quá trình bootstrap thất bại, optional dùng defaults hợp lệ thì app phục vụ được. Kiểm tra listener, giá trị thực trong provider và số request thay vì chỉ kiểm tra module compile.
- Chốt ma trận hỗ trợ theo phiên bản server đã chạy thử. Các thông tin cần thu từ môi trường Java thực tế gồm release train, prefix, cơ chế auth/CA, label mặc định, profile groups, nguồn override do server ép và placeholder thường dùng. Nếu một tính năng ngoài MVP xuất hiện trong key nghiệp vụ bắt buộc, ghi chênh lệch và bổ sung fixture trước khi công bố tương thích với service đó.

## 7. Chạy lại bộ đối chứng

Fixture dùng Java 17, Spring Boot 3.5.0 và Spring Cloud BOM 2025.0.0. BOM chọn Spring Cloud Config Server/Client 4.3.0. Maven biên dịch các chương trình Java (`ConfigServer`, `ConfigReader`, `BindingProbe`) và tạo classpath trong thư mục `target` của fixture.

```sh
npm run build
mvn -B -f test/fixtures/spring-config/pom.xml compile dependency:build-classpath -Dmdep.outputFile=target/classpath.txt
node test/fixtures/spring-config/compare.cjs
```

Script dựng server trên loopback, khởi chạy Java client và so sánh các key chung với kết quả từ `loadSpringCloudConfig`, object `binding` với `bindConfig()`, các lượt có env hoặc server override, lượt không có config import, và các ca `Binder` qua `BindingProbe`. Git fixture dùng repository tạm với nhánh `main` và `release/test`. Chạy `npm test` để xác minh hợp đồng HTTP, chính sách fallback và hành vi của provider trong ứng dụng Nest.

Trên Spring Cloud Config 4.3.0 với Native backend, ở profile `prod`, cả Java và Nest trả `pool.size=12` cho `fin-knowledge,shared-db` và `pool.size=8` khi đảo thành `shared-db,fin-knowledge`.

### Kết quả xác minh

| Backend | Trường hợp | `pool.size` ở cả Java và Nest |
| --- | --- | --- |
| Native | `default` | 6 |
| Native | `prod` | 8 |
| Native | `prod,postgres` | 12 |
| Native | `postgres,prod` | 8 |
| Native | `activation` bật `prod` từ nguồn default | 21 |
| Git | `prod`, label mặc định `main` | 8 |
| Git | `prod`, label `release/test` | 42 |

Từ 0.4.0, mỗi lượt trên còn so object `@ConfigurationProperties("binding")` của Java với `bindConfig(snapshot, 'binding', schema)` của Nest. Hai bên cho cùng object ở mọi profile, Git label và tổ hợp tên cấu hình. Các lượt bổ sung chạy ngày 2026-12-17:

| Lượt | Kết quả ở cả Java và Nest |
| --- | --- |
| A: `prod`, không env | `pool.size` 8 |
| B: `prod`, env `POOL_SIZE=99` | 99 |
| `prod`, env `BINDING_MAX_SIZE=33`, `BINDING_REPLICAS=e1,e2` | `maxSize` 33, `replicas` `[e1, e2]` |
| D: `prod`, server override `pool.size=77` | 8 |
| E: như D, env `POOL_SIZE=99` | 99 |
| F: chỉ `default`, server override 77 | 77 |
| G: như F, env `POOL_SIZE=99` | 99 |
| Không có config import, ba bộ env `BINDING_*` | Cùng object `binding`, gồm giá trị mặc định, CSV, chỉ số `_0`, tên `MAXSIZE` và `MAX_SIZE` |
| `BindingProbe`: `Binder` bind `Map<String, Object>`, `List<String>`, `Integer` | 27 ca khớp `namespaceConfig()`/`bindConfig()`: 1–9, L1–L5, C1, T1–T4 của plan 0.4.0 mục 2.3, cùng CSV có phần tử rỗng, chuỗi rỗng và chuỗi khoảng trắng |

Server override là chuỗi trong response nên các lượt D và F so theo chuỗi. Lượt chạy này biên dịch fixture bằng `javac -parameters` trên cùng bộ jar mà Maven phân giải, vì máy chạy không có Maven. CI vẫn dùng lệnh `mvn` ở trên.

Mỗi lần đối chiếu kiểm tra thêm boolean, giá trị `0`, key riêng của ứng dụng và placeholder. Nest cũng tải được `main` sau label 404 trên Git backend. Bộ test Node đạt 18/18. Gói npm đã được cài và khởi tạo trong một Nest app sạch với `SPRING_CONFIG_IMPORT` bỏ trống. Bài kiểm thử HTTP xác nhận trường hợp này tạo 0 request và chỉ đọc trực tiếp env. Kết quả liên thông áp dụng cho fixture trên loopback. Cụm nội bộ cần lượt kiểm chứng riêng.
