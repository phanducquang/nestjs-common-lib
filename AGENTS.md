## Hướng dẫn sử dụng

- Khi thêm tính năng hoặc thay đổi API public, cách cài đặt, cấu hình, giá trị mặc định hay hành vi mà người dùng quan sát được, cập nhật [Hướng dẫn sử dụng](<Hướng dẫn sử dụng.md>) trong cùng thay đổi.
- Viết hướng dẫn theo hành vi đã triển khai. Bổ sung cách bật tính năng, ví dụ cấu hình hoặc đoạn mã và kết quả người dùng có thể kiểm tra khi phù hợp. Sửa các ví dụ bị ảnh hưởng bởi thay đổi.
- Dùng Fastify cho hướng dẫn cài đặt, bootstrap và ví dụ có HTTP adapter. Mô tả Express trong ghi chú tương thích khi cần.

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
