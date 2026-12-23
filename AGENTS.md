## Hướng dẫn sử dụng

- Khi thêm tính năng hoặc thay đổi API public, cách cài đặt, cấu hình, giá trị mặc định hay hành vi mà người dùng quan sát được, cập nhật [Hướng dẫn sử dụng](<USAGE.md>) trong cùng thay đổi.
- Viết hướng dẫn theo hành vi đã triển khai. Bổ sung cách bật tính năng, ví dụ cấu hình hoặc đoạn mã và kết quả người dùng có thể kiểm tra khi phù hợp. Sửa các ví dụ bị ảnh hưởng bởi thay đổi.
- Dùng Fastify cho hướng dẫn cài đặt, bootstrap và ví dụ có HTTP adapter. Mô tả Express trong ghi chú tương thích khi cần.

## Cấu trúc module

Mỗi tính năng là một thư mục `src/<feature>/`, được publish tại `@internal/nestjs-common-lib/<feature>`. `test/architecture.test.cjs` kiểm tra các quy tắc dưới đây, trừ quy tắc về dependency.

Thêm tính năng mới:

1. Tạo `src/<feature>/index.ts` và chỉ export API public tại đó. Đặt NestJS module trong `module.ts`, tùy chọn trong `options.ts`, service trong `service.ts` khi tính năng cần đến.
2. Khai báo `./<feature>` trong `exports` và `<feature>` trong `typesVersions` của `package.json`. `typesVersions` cần cho ứng dụng dùng `moduleResolution: node`.
3. Thêm test vào `test/` và hướng dẫn vào [USAGE.md](<USAGE.md>), ví dụ import từ đường dẫn riêng của tính năng.

Quy tắc:

- Tính năng chỉ import tính năng khác qua `index.ts` của tính năng đó, ví dụ `from '../logging'`.
- Không thêm tính năng mới vào `src/index.ts`. File này chỉ giữ tương thích cho `logging`, `config-client` và `blockchain-address`.
- Thư viện nặng chỉ một tính năng dùng thì khai báo trong `peerDependencies` và đánh dấu `optional` trong `peerDependenciesMeta`. Thêm vào `devDependencies` để chạy test.
- Chỉ tách code dùng chung khi có ít nhất hai tính năng cần đến.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- Always start repository investigation with `graphify query "<question>"` when the CLI and `graphify-out/graph.json` are available. Run it before searching or reading project files for context. Include this rule in every subagent prompt that explores the repository.
- Use `graphify path "<A>" "<B>"` for relationships, `graphify explain "<concept>"` for details, and `graphify-out/wiki/index.md` for broader navigation if available. Read the report for broad architecture reviews or when focused queries leave gaps.
- Read project files directly when the graph or CLI is unavailable, the graph leaves context unclear, or you need exact lines to verify or edit what the graph identified. Keep direct searches and reads scoped to the relevant files.
- Query the graph even when generated files are dirty. If the user explicitly asks to skip Graphify, follow that instruction.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
