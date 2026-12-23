# NestJS Common Lib

`@internal/nestjs-common-lib` provides reusable modules for NestJS 11 applications on Node.js 22.15.0 or later. Register the modules your application needs.

| Feature | What it provides | Usage |
| --- | --- | --- |
| **Logging** | Pino-powered HTTP and application logs with request IDs and text or JSON output. Optional request bindings, HTTP metadata, and exception details enrich individual records. The examples use Fastify. Express is also supported. | [Logging guide](USAGE.md#2-logging) |
| **Configuration** | Spring Cloud Config Client for services that share a Config Server. Set `SPRING_CONFIG_IMPORT` to load remote configuration at startup. Typed namespaces for `@nestjs/config` via `registerAs`. | [Configuration guide](USAGE.md#3-spring-cloud-config) |
| **Blockchain addresses** | Local address validation for Bitcoin mainnet, EVM networks, Solana, and TRON. Use standalone functions or an injectable NestJS service. | [Blockchain address guide](USAGE.md#4-địa-chỉ-blockchain) |
| **Access statistics** | One OpenTelemetry event per HTTP request, with the route template and the user or anonymous caller. Includes a ClickHouse schema, a Collector configuration, and a Grafana dashboard for calls per API, per user, and per user and API. | [Access statistics guide](USAGE.md#5-thống-kê-lượt-truy-cập) |

## Installation

When the package is available in your configured npm registry, install it in your NestJS application.

```sh
npm install @internal/nestjs-common-lib
```

Import each feature from its own path, such as `@internal/nestjs-common-lib/logging`, `@internal/nestjs-common-lib/config-client`, `@internal/nestjs-common-lib/blockchain-address`, or `@internal/nestjs-common-lib/access-stats`. An application then loads only the dependencies of the features it uses. The package root still exports logging, configuration, and blockchain addresses for existing applications.

For installation from a local checkout of the library, follow the steps in the [installation guide](USAGE.md#1-cài-đặt).

## Quick start with Fastify

If your application still needs the Fastify adapter, install it with `npm install @nestjs/platform-fastify@^11`. Register `LoggingModule` once in your app and call `installHttpLogging(app)` before initialization or listening.

```ts
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging, LoggingModule } from '@internal/nestjs-common-lib/logging';

@Controller()
class StatusController {
  @Get('status')
  status() {
    return { ok: true };
  }
}

@Module({
  imports: [LoggingModule.forRoot({ serviceName: 'example-api' })],
  controllers: [StatusController],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
  );
  installHttpLogging(app);
  await app.listen(3000, '127.0.0.1');
}

void bootstrap();
```

Call `curl -i http://127.0.0.1:3000/status`. The response includes an `x-request-id` header, and the app writes a text access log with the same request ID.

```text
2026-12-09T09:01:24.082Z  INFO 1234 --- [example-api] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][anonymous(-1)][GET /status][3ms]
```

Use `AppLogger` for application logs or enable `NestLoggerAdapter` to route NestJS Logger output through Pino. Set `format: 'json'` for newline-delimited JSON. [Hướng dẫn sử dụng đầy đủ](USAGE.md)
