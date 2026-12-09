# NestJS Common Lib

`@internal/nestjs-common-lib` provides reusable infrastructure modules for NestJS 11 applications on Node.js 22 and later. Applications register the modules they need.

- **Logging** provides HTTP lifecycle logs, request correlation, and an injectable application logger. Fastify is the primary adapter in the examples, with support for Express too. Pino provides JSON and Spring-style text output over HTTP/1.1.
- **Configuration** provides a Spring Cloud Config Client for applications that share a Config Server with Java services. Set `SPRING_CONFIG_IMPORT` to load remote configuration.

[Hướng dẫn sử dụng tiếng Việt](<USAGE.md>)

## HTTP and application logging

If your NestJS 11 app needs the Fastify adapter, install it in the app.

```sh
npm install '@nestjs/platform-fastify@^11'
```

```ts
import { Module } from '@nestjs/common';
import { LoggingModule } from '@internal/nestjs-common-lib';

@Module({
  imports: [LoggingModule.forRoot({
    serviceName: 'explorer-api',
    excludePaths: ['/health', '/metrics'],
    slowThresholdMs: 1000,
  })],
})
export class AppModule {}
```

In `main.ts`, create the app with `FastifyAdapter` and install the logging hook before `app.init()` or `app.listen()`.

```ts
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { installHttpLogging } from '@internal/nestjs-common-lib';
import { AppModule } from './app.module';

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

Register the global module once per app. Use `LoggingModule.forRootAsync({ imports, inject, useFactory })` for injected configuration. You can also install the hook with `app.get(HttpLogLifecycle).install(app)`.

Inject `AppLogger` for application logs via `info`, `warn`, `error`, `debug`, `verbose` (Pino trace) and `fatal`, each accepting a message and optional fields. Pass an exception as `{ err }` to include its message and stack with `logger.error('Operation failed', { err })`. Inject `TraceContextService` to read the current request ID with `getRequestId()`. Pino writes Spring-style text to stdout by default. Set `level` and `redact` in `LoggingModule.forRoot()` or `forRootAsync()` to filter and redact either output format. A custom `destination.write(line)` receives the final line. Synchronous destination exceptions are isolated from the request.

Pino is installed with the library. Set `format: 'json'` for JSON output with numeric `level` and application messages in `msg`. [Fastify and Pino example](<USAGE.md#lọc-và-che-dữ-liệu-bằng-pino>)

The default text format emits one terminal event per request. JSON enables both `http.request.started` and `http.request.completed` by default. The terminal event includes `durationMs`, `slow`, `outcome`, the status sent to the client when available, and controller and handler names when available. SSE requests log completion when the stream ends or the client disconnects. `excludePaths` accepts exact strings and regular expressions matched against the path without query parameters. Exclusions suppress automatic HTTP events, not application logs or request correlation. `logRequestStart` and `logRequestEnd` control those events independently.

The response includes `x-request-id`. Enable `trustIncomingRequestId` only behind a trusted proxy that supplies the header. Accepted IDs contain 1–128 ASCII letters, digits, or `_.:-`. Automatically generated HTTP logs omit bodies, query strings, headers, error messages and stacks. Paths and application log fields can contain sensitive data.

## NestJS Logger and logging options (0.2.0)

Use the standard NestJS Logger through the optional adapter. Create the app with `{ bufferLogs: true }`, then call `app.useLogger(app.get(NestLoggerAdapter))` before initialization/listen. Import `NestLoggerAdapter` from this package. Existing `new Logger(Service.name)` calls retain their class context and share the HTTP request ID. For NestJS 11 tests that call only `await app.init()` (e.g. Fastify `inject()`), call `app.flushLogs()` before sending requests; HTTP applications normally flush startup logs on `app.listen()`. Alternatively, use `appLogger.withContext(Service.name)` to obtain an immutable class-bound facade.

```ts
const production = process.env.NODE_ENV === 'production';
const application = process.env.APP_NAME || 'nestjs-service';
const logging = LoggingModule.forRoot({
  serviceName: application,
  format: production ? 'json' : 'text',
  level: production ? 'info' : 'debug',
  colorize: !production,
  splitErrorStream: true,
  excludePaths: ['/health', /^\/fw(?:\/|$)/],
  logRequestStart: false,
  bindings: { application, environment: process.env.NODE_ENV || 'development', pid: process.pid },
});
```

Colorize defaults to false and applies only to the text level label. Split routing defaults to false; when enabled, TRACE through WARN use stdout, ERROR and FATAL use stderr, without duplication. Do not combine `splitErrorStream: true` with `destination`. Static bindings are merged into JSON and application text records (not the fixed HTTP text layout); per-event fields win, while reserved system and HTTP keys cannot be set by bindings. Pino redaction still applies. The error serializer now defaults to `stdSerializers.errWithCause`; nested causes retain their properties and text displays available nested stacks on indented lines. Use `level: 'trace'` for verbose logs; fatal does not terminate the process.

The adapter is opt-in. Nest object messages are stored as `data`, extra arguments as `params`, and errors as `err`. Trailing strings follow the Nest context convention; for a supplied stack prefer `error(message, stack, context)`. This is not a drop-in replacement for `PinoLogger` or the old pino-http JSON schema. See [USAGE.md](USAGE.md#thay-thế-nestjs-pino) for migration.

## Text access logs

The default `format: 'text'` writes one access line to stdout when a request ends. Set `logRequestStart: true` to add a start line. Application logs use the same prefix with the `[application.log]` event label, message and fields. An `err.stack` is written on indented continuation lines.

```ts
LoggingModule.forRoot({
  serviceName: 'fin-knowledge',
  format: 'text',
  resolvePrincipal(request) {
    const { user } = request as { user?: { name: string; id: string | number } };
    return user && { name: user.name, id: user.id };
  },
});
```

The synchronous resolver receives the Fastify request wrapper and reads `request.user` after the authentication hook or Nest guard has populated it. With Express, it receives the Express request. Choose which name and ID are suitable for your logs. When the resolver is omitted, returns no valid identity, or throws, the text output shows `anonymous(-1)`.

```text
2026-12-03T09:01:24.082Z  INFO 1 --- [fin-knowledge] [req:05221353-9fd2-4949-9a24-29e6b8055999] HttpLogLifecycle                         : [200][customer@example.test(user-42)][GET /fin-knowledge/finance/trend-industry][125ms]
```

`loggerName` sets the label before the colon and defaults to `HttpLogLifecycle`. The request ID matches the response header `x-request-id`. Durations are rounded to whole milliseconds in text. A connection closed before sending headers shows `[ABORTED]`. If headers were sent, the status appears in its usual position and the line ends with `[aborted]`. Control characters and brackets in dynamic text are escaped.

When `resolvePrincipal` returns a valid identity, the JSON completion record includes `principal: { name, id }`. Pino applies configured redaction before writing JSON or formatting text.

## Spring Cloud Config Client

A NestJS service can read the JSON Environment endpoint of the same Spring Cloud Config Server used by Java services. Set `SPRING_CONFIG_IMPORT` to activate remote loading at startup. When the variable is missing or blank, `SpringCloudConfigService` reads the local environment by exact key. In that mode, the module skips its async options factory, remote validation and HTTP requests.

```dotenv
SPRING_APPLICATION_NAME=fin-knowledge-api
SPRING_CLOUD_CONFIG_NAME=fin-knowledge
SPRING_PROFILES_ACTIVE=prod,postgres
SPRING_CONFIG_IMPORT=configserver:https://config.example.test/config
SPRING_CLOUD_CONFIG_LABEL=main
```

`SPRING_CLOUD_CONFIG_NAME` maps to `spring.cloud.config.name` and selects the application segment sent to Config Server. The client uses the TypeScript option `name` first, then `SPRING_CLOUD_CONFIG_NAME`, then `SPRING_APPLICATION_NAME`. Use a comma-separated value such as `fin-knowledge,shared-db` to request multiple configuration names in the same call for each profile. [Spring Cloud Config Client reference](https://docs.spring.io/spring-cloud-config/reference/client.html#_locating_remote_configuration_resources)

```ts
import { Module } from '@nestjs/common';
import { SpringCloudConfigModule } from '@internal/nestjs-common-lib';

@Module({
  imports: [
    SpringCloudConfigModule.forRoot({
      requiredKeys: ['database.host'],
    }),
  ],
})
export class AppModule {}
```

Inject `SpringCloudConfigService` into providers to call `get('database.host')`, `require('database.host')` or `metadata()`. Keys use their exact names, including dots and array indexes. Returned values retain their JSON types. For feature modules, import the same dynamic module instance that the root uses.

```ts
import { LoggingModule, SpringCloudConfigModule, SpringCloudConfigService } from '@internal/nestjs-common-lib';

const remote = SpringCloudConfigModule.forRoot();
const logging = LoggingModule.forRootAsync({
  imports: [remote],
  inject: [SpringCloudConfigService],
  useFactory: (config: SpringCloudConfigService) => ({
    serviceName: String(config.require('observability.service-name')),
    format: 'text',
  }),
});

// Add both remote and logging to AppModule imports.
```

Use the same `imports` and `inject` pattern in your database module's async options factory. Read connection settings through `config.require()` and validate types before passing them to the driver. This also works when the application uses `@nestjs/config` for local configuration.

For settings needed before creating the Nest context, call `await loadSpringCloudConfig(options)` and register the resulting snapshot through `SpringCloudConfigModule.forSnapshot(snapshot)`. A CLI or worker can also use the loader directly with no HTTP adapter.

The client loads `default` first and then requests the active profiles if needed. Priority runs from local `overrides` to active remote sources, default remote sources, then local `defaults`. Within each remote response, the first property source containing a non-null value wins. The loader resolves string placeholders such as `${database.host}` and `${database.port:5432}` when read.

To supply Basic Auth, set `SPRING_CLOUD_CONFIG_USERNAME` and `SPRING_CLOUD_CONFIG_PASSWORD` through your deployment secret mechanism. Use HTTPS for authenticated deployments and point `NODE_EXTRA_CA_CERTS` to the PEM file if the server uses a private CA. Custom headers support Bearer authentication, and `SPRING_CLOUD_CONFIG_TOKEN` sets `X-Config-Token`.

Use `SPRING_CONFIG_IMPORT=configserver:` with `SPRING_CLOUD_CONFIG_URI` or the TypeScript `uris` option to select replicas. Use `optional:configserver:` to allow local defaults when the server is unavailable or all requested labels are missing. Authentication, TLS certificate, response schema, and required-key failures still stop startup. Use `retry: true` to enable bounded retries across replicas. The snapshot is updated on process restart. [Full configuration and interoperability matrix](docs/SPRING-CLOUD-CONFIG-CLIENT-PLAN.md)

## Verify locally

```sh
npm ci
npm test
npm pack --dry-run
```

`npm test` builds the package and runs the HTTP integration tests on loopback. The npm package includes the built JavaScript and TypeScript declarations from `dist`.

## Nexus

Create an npm hosted repository for publishing, an npm proxy for upstream dependencies, and an npm group for installs. Confirm the package scope and both registry URLs before release. [Nexus npm repository documentation](https://help.sonatype.com/en/npm-registry.html)

Configure `NEXUS_NPM_GROUP` for installs and `NEXUS_NPM_HOSTED` for publishes. Use HTTPS URLs with a trailing slash. Set `NEXUS_NPM_AUTH` as a masked, protected GitLab variable containing the Base64 encoding of `username:password` or the service account token pair. If the verify job uses a group that requires authentication, make read access available to that job. With `NEXUS_NPM_GROUP` unset, the verify job uses the default npm registry for the locked public dependencies. [Nexus Basic authentication](https://help.sonatype.com/en/service-account-tokens.html) · [GitLab CI/CD variables](https://docs.gitlab.com/ci/variables/)

For a private CA, create a GitLab file variable named `NODE_EXTRA_CA_CERTS` containing the PEM certificates. For local use, point `NODE_EXTRA_CA_CERTS` to the PEM file before starting npm.

The GitLab pipeline publishes the verified tarball only for a protected `vX.Y.Z` tag that matches `package.json`. To prepare a local `.npmrc`, redirect `sh scripts/nexus-npmrc.sh install` or `sh scripts/nexus-npmrc.sh publish` to the file. The generated file references `NEXUS_NPM_AUTH` from the environment. For a local source release, use the publish configuration and run `npm publish --registry="$NEXUS_NPM_HOSTED"`. [GitLab tag pipelines](https://docs.gitlab.com/user/project/repository/tags/)

## Graphify

Install the CLI with `uv tool install graphifyy` and ensure its binary is on `PATH`. Run `sh scripts/graphify-checkpoint.sh` to create or update the graph using local AST extraction. See [PLAN.md](PLAN.md) for checkpoint results.
