# NestJS AOP Log

HTTP lifecycle logs and request correlation for NestJS 11 on Node 22+. Supports the Express and Fastify HTTP/1.1 adapters.

## Usage

```ts
import { Module } from '@nestjs/common';
import { AopLogModule } from '@internal/nestjs-aop-log';

@Module({
  imports: [AopLogModule.forRoot({
    serviceName: 'explorer-api',
    excludePaths: ['/health', '/metrics'],
    slowThresholdMs: 1000,
  })],
})
export class AppModule {}
```

In `main.ts`, before `app.init()` or `app.listen()`:

```ts
import { NestFactory } from '@nestjs/core';
import { installAopLog } from '@internal/nestjs-aop-log';
import { AppModule } from './app.module';

const app = await NestFactory.create(AppModule);
installAopLog(app);
await app.listen(3000);
```

For Fastify, pass `new FastifyAdapter()` from `@nestjs/platform-fastify` as the second argument to `NestFactory.create`. Register the global module once per app. Use `AopLogModule.forRootAsync({ imports, inject, useFactory })` for injected configuration. You can also install the hook with `app.get(HttpLogLifecycle).install(app)`.

Inject `AopLogger` for application logs via `info`, `warn`, `error` and `debug`, each accepting a message and optional fields. Inject `TraceContextService` to read the current request ID with `getRequestId()`. The default writer emits one JSON record per line to stdout. Supply `writer: { write(record) { /* send to your logger */ } }` for a synchronous adapter. Writer exceptions are isolated from the request.

The integration emits `http.request.started` and `http.request.completed` by default, with one terminal event per request. The terminal event includes `durationMs`, `slow`, `outcome`, the status sent to the client when available, and controller and handler names when available. SSE requests log completion when the stream ends or the client disconnects. `excludePaths` matches exact paths and suppresses automatic HTTP events. `logRequestStart` and `logRequestEnd` control those events independently.

The response includes `x-request-id`. Enable `trustIncomingRequestId` only behind a trusted proxy that supplies the header. Accepted IDs contain 1–128 ASCII letters, digits, or `_.:-`. Automatically generated HTTP logs omit bodies, query strings, headers, error messages and stacks. Paths and application log fields can contain sensitive data.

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
