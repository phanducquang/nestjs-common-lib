# Maintaining NestJS Common Lib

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

Install the CLI with `uv tool install graphifyy` and ensure its binary is on `PATH`. Run `sh scripts/graphify-checkpoint.sh` to create or update the graph using local AST extraction. See [PLAN.md](../PLAN.md) for checkpoint results.
