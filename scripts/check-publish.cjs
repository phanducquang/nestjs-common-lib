const { execFileSync } = require('node:child_process');
const { name } = require('../package.json');

function hostedRegistry(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return undefined;
    if (/(^|\.)npmjs\.(org|com)\.?$/i.test(url.hostname)) return undefined;
    return url.href.replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function scopedRegistry() {
  const scope = name.match(/^@[^/]+/)?.[0];
  if (!scope) return undefined;
  const args = ['config', 'get', `${scope}:registry`];
  const npmCli = process.env.npm_execpath;
  const result = npmCli
    ? execFileSync(process.execPath, [npmCli, ...args], { encoding: 'utf8' })
    : execFileSync('npm', args, { encoding: 'utf8' });
  const value = result.trim();
  return value === 'undefined' ? undefined : value;
}

const expected = hostedRegistry(process.env.NEXUS_NPM_HOSTED);
const actual = hostedRegistry(process.env.npm_config_registry);
const scoped = expected && expected === actual ? scopedRegistry() : undefined;
if (!expected || expected !== actual || (scoped !== undefined && expected !== hostedRegistry(scoped))) {
  console.error('Publish blocked. Set NEXUS_NPM_HOSTED and use it for --registry and any scoped registry configuration.');
  process.exit(1);
}
