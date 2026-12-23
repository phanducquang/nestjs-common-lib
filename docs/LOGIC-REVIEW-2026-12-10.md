# Rà soát logic NestJS Common Lib

Rà soát ngày 10/12/2026 tại commit `ed5c546`. Phạm vi gồm logging, Spring Cloud Config Client và nhận diện địa chỉ blockchain. Toàn bộ 49 ca của `npm test` đạt trên Node.js 22.22.2. Các kiểm tra bổ sung bên dưới dùng public API của package đã build. Riêng ca tương thích Fastify được đối chiếu thêm trên Node.js 22.0.0.

## Các vấn đề nên sửa trước

### 1. Stack có thể xuất hiện trong log sau khi đã xóa `err.stack`

Với `NestLoggerAdapter.error(err, err.stack, 'Example')`, adapter giữ đối tượng lỗi trong `err` rồi chép stack được truyền riêng vào trường `stack`. Đã kiểm tra cả JSON và text với `redact: { paths: ['err.stack'], remove: true }`. Cả hai đầu ra vẫn chứa tên frame mẫu qua trường thứ hai. Ứng dụng đang dùng redaction để loại thông tin nội bộ khỏi log có thể ghi lại chính dữ liệu đó. [NestLoggerAdapter.write](../src/logging/nest-logger.adapter.ts#L49)

**Đề xuất và nghiệm thu.** Quy về một trường `err.stack` trước bước redaction, giữ nguyên cause và các thuộc tính của lỗi. Kiểm thử cả hai cách gọi `error(err, stack, context)` và `error(message, stack, context)`. Khi bật xóa `err.stack`, frame mẫu phải biến mất khỏi toàn bộ bản ghi ở cả hai format. Với cấu hình mặc định, stack được truyền phải xuất hiện một lần.

### 2. Chế độ chỉ đọc env vẫn khởi tạo dependency dành cho Config Server

Khi thiếu `SPRING_CONFIG_IMPORT`, `forRootAsync` bỏ qua `useFactory` của ứng dụng, nhưng Nest đã nhận danh sách `imports` và `inject`. Trong một Nest application context chỉ đăng ký module này, provider giả lập cấp credential vẫn chạy một lần, còn factory cấu hình chạy 0 lần. Trong ca khác, khai báo token chỉ tồn tại ở môi trường remote làm startup dừng với `UnknownDependenciesException` ngay ở chế độ local. [SpringCloudConfigModule.forRootAsync](../src/config-client/module.ts#L18)

**Đề xuất và nghiệm thu.** Khi đăng ký module ở chế độ local, cung cấp trực tiếp service đọc env và bỏ qua các import/token do caller khai báo riêng cho factory remote. Test cả env thiếu và env chỉ có khoảng trắng. Ứng dụng phải khởi động được khi thiếu token remote, giá trị đọc phải phản ánh thay đổi của `process.env`, và khi có import hợp lệ thì Nest vẫn inject và gọi factory như hiện tại.

## Các vấn đề về độ tin cậy và tương thích

### 3. Hai lượt tải cấu hình có thể tạo snapshot từ hai revision

Đã giả lập hai phản hồi HTTP thành công qua `fetch`. Lượt tải profile `default` trả revision `r1` có khóa `previous`. Lượt tải `prod` trả `r2` với khóa `current`, sau khi `previous` đã bị xóa. Snapshot báo `version: 'r2'` nhưng đọc được cả hai khóa. Trường hợp này có thể xảy ra khi repository đổi giữa hai request hoặc hai replica phục vụ hai revision. [ConfigLoader.snapshot](../src/config-client/client.ts#L79)

**Đề xuất và nghiệm thu.** Khi cả hai phản hồi cung cấp version và chúng khác nhau, tải lại trọn cặp trong giới hạn retry/deadline hoặc trả lỗi nhất quán. Kiểm thử cặp cùng version, khác version và backend bỏ trống version. Giữ cơ chế ưu tiên active/default cho cặp hợp lệ.

### 4. Callback diagnostic bất đồng bộ có thể làm tiến trình dừng

Với `optional:configserver:`, phản hồi giả lập HTTP 503 và `onDiagnostic: async () => { throw new Error('sample'); }`, loader trả snapshot `local-only` nhưng Node đồng thời phát `unhandledRejection`. Khối `try/catch` ở `report()` chỉ bắt lỗi ném đồng bộ. Khi ứng dụng dùng hành vi mặc định của Node, lỗi từ tác vụ chẩn đoán có thể kết thúc tiến trình dù fallback đã thành công. [ConfigLoader.report](../src/config-client/client.ts#L165)

**Đề xuất và nghiệm thu.** Bắt cả Promise bị reject từ callback, giữ diagnostic độc lập với kết quả tải cấu hình. Test callback ném lỗi đồng bộ và callback reject bất đồng bộ. Cả hai phải cho cùng kết quả fallback và không phát `unhandledRejection`.

### 5. Fastify trong lockfile gặp lỗi ở phiên bản Node tối thiểu đã công bố

Package khai báo Node `>=22`. Trên Node 22.0.0, API CommonJS và Nest application context chạy được. Khi bootstrap Fastify, `@fastify/middie` nạp `path-to-regexp` và gặp `ERR_REQUIRE_ESM`. Đã tái hiện bằng cách nạp trực tiếp middleware này. Cùng lockfile trên Node 22.22.2 chạy qua toàn bộ test. CI hiện chọn nhánh Node `22`, nên một lần CI xanh chỉ kiểm tra bản Node mà runner chọn. [Package engines](../package.json#L12) · [CI](../.github/workflows/verify.yml#L16)

**Đề xuất và nghiệm thu.** Chọn bộ dependency Fastify tương thích với Node tối thiểu đã công bố, hoặc điều chỉnh mức hỗ trợ sau khi tìm được phiên bản thấp nhất chạy thành công. Chạy một request Fastify ở đúng phiên bản tối thiểu và ở bản vá Node 22 đang dùng.

### 6. Chế độ env có thể trả về hàm cho một khóa chưa khai báo

Khi `SPRING_CONFIG_IMPORT` vắng mặt và `toString` không phải biến môi trường, cả `get('toString')` lẫn `require('toString')` đều trả về hàm kế thừa từ prototype của `process.env`. Điều này làm sai kiểu trả về và bỏ qua lỗi `missing-key`. Đã xác nhận cùng hành vi với `constructor` và `hasOwnProperty`. [createEnvView](../src/config-client/snapshot.ts#L19)

**Đề xuất và nghiệm thu.** Dùng chung một phép đọc có kiểm tra `Object.hasOwn(process.env, key)` cho hai phương thức. Với khóa vắng mặt, `get` trả `undefined` và `require` báo `missing-key`. Với khóa được khai báo thật, tiếp tục trả giá trị hiện tại, kể cả chuỗi rỗng.

## Nhận diện địa chỉ blockchain

Trong phạm vi đã cam kết, chưa phát hiện sai lệch cần sửa ở bộ nhận diện. Chín ca test blockchain đã chạy thành công, bao phủ năm loại địa chỉ Bitcoin mainnet, chuẩn hóa EIP-55 và kiểm tra theo tám mạng EVM, hai cách biểu diễn địa chỉ TRON, Solana PDA bắt đầu bằng `T`, đầu vào sai và DI qua Fastify. Việc trả `family: 'evm'` khi tự nhận diện phù hợp với hợp đồng API vì cùng một địa chỉ có thể dùng trên nhiều mạng. [Bộ kiểm thử blockchain](../test/blockchain-address.test.cjs) · [Hợp đồng public](../src/blockchain-address/types.ts)
