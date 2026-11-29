#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

case "${1:-publish}" in
  install)
    : "${NEXUS_NPM_GROUP:?Required group registry URL}"
    registry=$NEXUS_NPM_GROUP
    ;;
  publish)
    : "${NEXUS_NPM_HOSTED:?Required hosted registry URL}"
    : "${NEXUS_NPM_AUTH:?Required Basic auth base64}"
    registry=$NEXUS_NPM_HOSTED
    ;;
  *) echo 'Usage: nexus-npmrc.sh [install|publish]' >&2; exit 1;;
esac

case "$registry" in
  https://?*/) ;;
  *) echo 'Registry URL must be HTTPS with a trailing slash' >&2; exit 1;;
esac

printf 'registry=%s\n' "$registry"
scope=$(node -p "require('./package.json').name.match(/^@[^/]+/)?.[0] ?? ''")
if [ -n "$scope" ]; then
  printf '%s:registry=%s\n' "$scope" "$registry"
fi
if [ -n "${NEXUS_NPM_AUTH:-}" ]; then
  printf '//%s:_auth=${NEXUS_NPM_AUTH}\n' "${registry#https://}"
fi
