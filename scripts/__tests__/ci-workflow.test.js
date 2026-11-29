const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CI = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');

const jobBlock = (name) => CI.split(/\n(?=  (?:#.*\n  )?[\w-]+:\n)/).find((j) => new RegExp(`^(?:  #.*\\n)?  ${name}:\\n`).test(j));

test('tag と release は contents: write の権限を持ち、release は tag を待って main への push だけで動く', () => {
  const tag = jobBlock('tag');
  const release = jobBlock('release');
  assert.ok(tag && release, 'tag か release のジョブが無い');
  for (const job of [tag, release]) assert.match(job, /permissions:\n\s+contents: write/);
  assert.match(tag, /semver-tag\.yml@v\d+/);
  assert.match(release, /needs: tag\n/);
  assert.match(release, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
});

// gitleaks が PATH に無いと、検出側の試験は skip される。CI で skip されたままにしない。
test('ci.yml に、固定した版の gitleaks を SHA-256 で確かめてから入れ、npm test を回すジョブがある', () => {
  const job = CI.split(/\n(?=  (?:#.*\n  )?[\w-]+:\n)/).find((j) => /gitleaks_\$\{GITLEAKS_VERSION\}_linux_x64\.tar\.gz/.test(j));
  assert.ok(job, 'gitleaks を入れるジョブが無い');
  assert.match(job, /GITLEAKS_VERSION: \d+\.\d+\.\d+/);
  assert.match(job, /releases\/download\/v\$\{GITLEAKS_VERSION\}\//);
  assert.match(job, /[0-9a-f]{64} {2}\$\{archive\}/);
  assert.match(job, /sha256sum -c/);
  assert.match(job, /npm test/);
  assert.ok(job.indexOf('sha256sum -c') < job.indexOf('tar '), '展開の前に検証する');
});
