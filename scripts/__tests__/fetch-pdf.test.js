const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'fetch-pdf.sh');
const BODY = Buffer.from('%PDF-1.4 test body');
const MAX_FILESIZE = 52428800;

// execFileSync は同じプロセスの http サーバーを塞ぐので、子プロセスは非同期で待つ
function run(args, tmp, cwd) {
  return new Promise((resolve) => {
    const p = spawn('sh', [SCRIPT, ...args], { env: { ...process.env, TMPDIR: tmp }, cwd });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => resolve({ status, stdout: stdout.trim(), stderr }));
  });
}

async function withServer(fn) {
  const server = http.createServer((req, res) => {
    if (req.url === '/x.pdf') res.end(BODY);
    else if (req.url === '/big.pdf') res.end(Buffer.alloc(MAX_FILESIZE + 1));
    else if (req.url === '/to-file.pdf') { res.statusCode = 302; res.setHeader('Location', 'file:///etc/hosts'); res.end(); }
    else if (req.url.startsWith('/to-ftp.pdf?')) { res.statusCode = 302; res.setHeader('Location', `ftp://127.0.0.1:${req.url.split('?')[1]}/x.pdf`); res.end(); }
    else { res.statusCode = 404; res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

function tmpdir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-pdf-test-')));
}
const leftovers = (tmp) => fs.readdirSync(tmp).filter((n) => n.startsWith('webgrab-pdf.'));

test('取得した PDF を TMPDIR の下に保存し --clean で消す', async () => {
  const tmp = tmpdir();
  await withServer(async (base) => {
    const r = await run([`${base}/x.pdf`], tmp);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith(`${tmp}/webgrab-pdf.`), r.stdout);
    assert.ok(r.stdout.endsWith('/doc.pdf'));
    assert.deepEqual(fs.readFileSync(r.stdout), BODY);
    const c = await run(['--clean', r.stdout], tmp);
    assert.equal(c.status, 0, c.stderr);
    assert.deepEqual(leftovers(tmp), []);
  });
});

test('TMPDIR の末尾の / は重ねない', async () => {
  const tmp = tmpdir();
  await withServer(async (base) => {
    const r = await run([`${base}/x.pdf`], `${tmp}/`);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith(`${tmp}/webgrab-pdf.`), r.stdout);
    assert.ok(!r.stdout.includes('//'));
  });
});

test('--clean は TMPDIR の外と抜け道のパスを終了コード 2 で断る', async () => {
  const tmp = tmpdir();
  for (const p of ['/etc/passwd', '/tmp/webgrab-pdf.a/doc.pdf', `${tmp}/webgrab-pdf.a/../../x/doc.pdf`, `${tmp}/webgrab-pdf./doc.pdf`, `${tmp}/other/doc.pdf`]) {
    const r = await run(['--clean', p], tmp);
    assert.equal(r.status, 2, p);
  }
});

test('引数の数の誤りと http/https 以外の URL は終了コード 2', async () => {
  const tmp = tmpdir();
  for (const args of [[], ['a', 'b'], ['file:///etc/passwd'], ['ftp://example.com/x.pdf']]) {
    const r = await run(args, tmp);
    assert.equal(r.status, 2, JSON.stringify(args));
  }
  assert.deepEqual(leftovers(tmp), []);
});

test('取得に失敗したら終了コード 3 で一時ディレクトリを残さない', async () => {
  const tmp = tmpdir();
  await withServer(async (base) => {
    const r = await run([`${base}/missing.pdf`], tmp);
    assert.equal(r.status, 3, r.stderr);
    assert.deepEqual(leftovers(tmp), []);
  });
});

// 空白とグロブの字を含む TMPDIR で、引用符の抜けを捕まえる。兄弟の `a` は巻き込まれてはいけない
for (const [name, sibling] of [['a b', 'a'], ['[a]', 'a']]) {
  test(`TMPDIR が「${name}」でも取得と --clean が通り、兄弟「${sibling}」を巻き込まない`, async () => {
    const root = tmpdir();
    const tmp = path.join(root, name);
    fs.mkdirSync(tmp);
    fs.mkdirSync(path.join(root, sibling));
    const keep = path.join(root, sibling, 'keep.txt');
    fs.writeFileSync(keep, 'keep');
    await withServer(async (base) => {
      const r = await run([`${base}/x.pdf`], tmp);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.stdout.startsWith(`${tmp}/webgrab-pdf.`), r.stdout);
      assert.deepEqual(fs.readFileSync(r.stdout), BODY);
      const c = await run(['--clean', r.stdout], tmp);
      assert.equal(c.status, 0, c.stderr);
      assert.deepEqual(leftovers(tmp), []);
      assert.ok(fs.existsSync(keep));
    });
  });
}

test('--clean はグロブの字を含む TMPDIR で、別の兄弟のパスを消さない', async () => {
  const root = tmpdir();
  const tmp = path.join(root, '[a]');
  const other = path.join(root, 'a', 'webgrab-pdf.k');
  fs.mkdirSync(tmp);
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'doc.pdf'), 'x');
  const r = await run(['--clean', path.join(other, 'doc.pdf')], tmp);
  assert.equal(r.status, 2);
  assert.ok(fs.existsSync(path.join(other, 'doc.pdf')));
});

test('--clean は TMPDIR の外の相対パスを終了コード 2 で断り、消さない', async () => {
  const tmp = tmpdir();
  const cwd = tmpdir();
  fs.mkdirSync(path.join(cwd, 'victim'));
  fs.writeFileSync(path.join(cwd, 'victim', 'doc.pdf'), 'x');
  const r = await run(['--clean', 'victim/doc.pdf'], tmp, cwd);
  assert.equal(r.status, 2, r.stderr);
  assert.ok(fs.existsSync(path.join(cwd, 'victim', 'doc.pdf')));
});

test('http/https 以外へのリダイレクトは終了コード 3 で断り、一時ディレクトリを残さない', async () => {
  const tmp = tmpdir();
  // 接続が来たかで見分ける。リダイレクトを許すと curl は ftp の待ち受けへ接続する。
  let connections = 0;
  const ftp = net.createServer((sock) => { connections += 1; sock.end('421 closed\r\n'); });
  await new Promise((r) => ftp.listen(0, '127.0.0.1', r));
  try {
    await withServer(async (base) => {
      const toFile = await run([`${base}/to-file.pdf`], tmp);
      assert.equal(toFile.status, 3, toFile.stderr);
      const toFtp = await run([`${base}/to-ftp.pdf?${ftp.address().port}`], tmp);
      assert.equal(toFtp.status, 3, toFtp.stderr);
      assert.equal(connections, 0);
      assert.deepEqual(leftovers(tmp), []);
    });
  } finally { ftp.close(); }
});

test('上限を超える応答は終了コード 3 で断り、一時ディレクトリを残さない', async () => {
  const tmp = tmpdir();
  await withServer(async (base) => {
    const r = await run([`${base}/big.pdf`], tmp);
    assert.equal(r.status, 3, r.stderr);
    assert.deepEqual(leftovers(tmp), []);
  });
});
