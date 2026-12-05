const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

const listFiles = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)],
      )
    : [];

test('plugin.json names the plugin loom under MIT', () => {
  const p = readJson('.claude-plugin/plugin.json');
  assert.strictEqual(p.name, 'loom');
  assert.strictEqual(p.license, 'MIT');
});

// version があると、同じ版のままでは `claude plugin update` がキャッシュの写しを作り直さず、hook だけが古いまま残る。
// 省くと版は git のコミットから決まり、コミットごとに写しが作り直される。
test('plugin.json has no version so the plugin cache follows each commit', () => {
  assert.strictEqual(Object.hasOwn(readJson('.claude-plugin/plugin.json'), 'version'), false);
});

test('every file under bin/ is executable', () => {
  for (const f of listFiles(path.join(root, 'bin'))) {
    assert.notStrictEqual(fs.statSync(f).mode & 0o111, 0, `${f} is not executable`);
  }
});

test('marketplace.json lists loom from the repo root', () => {
  const m = readJson('.claude-plugin/marketplace.json');
  assert.strictEqual(m.name, 'loom-local');
  assert.strictEqual(m.plugins[0].source, './');
  assert.strictEqual(m.plugins[0].name, 'loom');
});

test('.gitignore keeps intermediate output out of git', () => {
  const lines = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split('\n');
  assert.ok(lines.includes('docs/superpowers/'));
  assert.ok(lines.includes('.superpowers/'));
});

const depName = (d) => (typeof d === 'string' ? d : `${d.name}@${d.marketplace}`);

test('plugin.json declares superpowers and ponytail as dependencies', () => {
  const deps = readJson('.claude-plugin/plugin.json').dependencies.map(depName);
  assert.ok(deps.includes('superpowers@claude-plugins-official'));
  assert.ok(deps.includes('ponytail@ponytail'));
});

test('marketplace.json allows every foreign marketplace that dependencies come from', () => {
  const m = readJson('.claude-plugin/marketplace.json');
  const allowed = m.allowCrossMarketplaceDependenciesOn;
  const foreign = readJson('.claude-plugin/plugin.json')
    .dependencies.map(depName)
    .map((d) => d.split('@')[1])
    .filter((name) => name !== m.name);
  assert.ok(foreign.length > 0);
  for (const name of foreign) assert.ok(allowed.includes(name), `${name} is not allowed`);
});
