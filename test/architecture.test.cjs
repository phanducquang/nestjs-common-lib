const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const { dirname, join, relative, resolve, sep } = require('node:path');
const pkg = require('../package.json');

const src = join(__dirname, '../src');
const entries = readdirSync(src, { withFileTypes: true });
const features = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
// Released before package subpaths existed. New features stay out of the root entry.
const rootFeatures = ['blockchain-address', 'config-client', 'logging'];

function relativeImports(path) {
  const source = readFileSync(path, 'utf8');
  return Array.from(source.matchAll(/(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"](\.[^'"]*)['"]/g), match => match[1]);
}

test('src contains the root entry and one directory per feature', () => {
  assert.deepEqual(entries.filter(entry => entry.isFile() && entry.name.endsWith('.ts')).map(entry => entry.name), ['index.ts']);
  for (const feature of features) assert.ok(existsSync(join(src, feature, 'index.ts')), `src/${feature}/index.ts is missing`);
});

test('package.json publishes exactly one subpath per feature', () => {
  const entry = path => ({ types: `./dist/${path}.d.ts`, default: `./dist/${path}.js` });
  assert.deepEqual(pkg.exports, {
    '.': entry('index'),
    ...Object.fromEntries(features.map(feature => [`./${feature}`, entry(`${feature}/index`)])),
    './package.json': './package.json',
  });
  assert.deepEqual(pkg.typesVersions, {
    '*': Object.fromEntries(features.map(feature => [feature, [`dist/${feature}/index.d.ts`]])),
  });
});

test('the root entry re-exports only the features released before subpaths', () => {
  assert.deepEqual(relativeImports(join(src, 'index.ts')).sort(), rootFeatures.map(feature => `./${feature}`));
});

test('a feature reaches another feature only through its index.ts', () => {
  for (const feature of features) {
    for (const file of readdirSync(join(src, feature), { recursive: true }).filter(name => name.endsWith('.ts'))) {
      const path = join(src, feature, file);
      for (const specifier of relativeImports(path)) {
        const [owner, ...rest] = relative(src, resolve(dirname(path), specifier)).split(sep);
        if (owner === feature) continue;
        assert.ok(features.includes(owner) && (!rest.length || rest.join() === 'index'), `src/${feature}/${file} imports ${specifier}`);
      }
    }
  }
});
