const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { buildPages } = require('../scripts/pages/build.cjs');
const { publicConfigScript } = require('../scripts/pages/public-config.cjs');

const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_test' };

test('Pages emits only public settings and keeps app, legal pages and service worker intact', t => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gig-pages-test-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  buildPages(output, { ...env, WORKER_PUBLIC_URL: 'https://worker.example.com/', SUPABASE_SERVICE_KEY: 'private-test-value' });
  const read = file => fs.readFileSync(path.join(output, file), 'utf8');
  const window = {};
  vm.runInNewContext(read('config.js'), { window });
  assert.deepEqual({ ...window.GIG_CONFIG }, { ...env, WORKER_URL: 'https://worker.example.com' });
  for (const [built, source] of [['index.html', 'landing.html'], ['app.html', 'index.html'], ['terms.html', 'terms.html'], ['privacy.html', 'privacy.html'], ['sw.js', 'sw.js'], ['manifest.json', 'manifest.json']]) {
    const sourceText = fs.readFileSync(path.join(__dirname, '../app', source), 'utf8');
    if (built === 'app.html') {
      const version = createHash('sha256').update(read('draft-store.js')).digest('hex').slice(0, 12);
      assert.ok(read(built).includes('src="/draft-store.js?v=' + version + '"'));
      assert.equal(read(built).replace('/draft-store.js?v=' + version, '/draft-store.js'), sourceText);
    } else assert.equal(read(built), sourceText);
  }
  assert.match(read('_headers'), /\/config\.js\n  Cache-Control: no-store/);
  assert.match(read('_headers'), /\/sw\.js\n  Cache-Control: no-cache\n  Service-Worker-Allowed: \//);
  assert.ok(JSON.parse(read('_routes.json')).exclude.includes('/draft-store.js'));
  buildPages(output, env);
  assert.doesNotMatch(read('config.js'), /worker\.example/);
  assert.throws(() => publicConfigScript({ ...env, SUPABASE_ANON_KEY: 'sb_secret_test' }), /publishable/);
  const privileged = 'header.' + Buffer.from('{"role":"service_role"}').toString('base64url') + '.signature';
  assert.throws(() => publicConfigScript({ ...env, SUPABASE_ANON_KEY: privileged }), /publishable/);
  const anon = 'header.' + Buffer.from('{"role":"anon"}').toString('base64url') + '.signature';
  assert.match(publicConfigScript({ ...env, SUPABASE_ANON_KEY: anon }), /SUPABASE_ANON_KEY/);
  assert.throws(() => publicConfigScript({ ...env, WORKER_PUBLIC_URL: 'https://user:secret@worker.example.com' }), /public HTTPS origin/);
});

test('Pages routes legacy bookmarks and unknown document paths without swallowing missing assets', async () => {
  const { default: worker } = await import('../scripts/pages/worker.mjs');
  const staticPages = new Set(['/', '/app', '/terms', '/privacy', '/sw.js', '/draft-store.js']);
  const ASSETS = { fetch(request) {
    const { pathname } = new URL(request.url);
    return Promise.resolve(new Response(pathname, { status: staticPages.has(pathname) ? 200 : 404 }));
  } };
  for (const [requested, resolved] of [['/app/', '/app'], ['/index.html?x=1', '/app'], ['/landing.html', '/'], ['/privacy/', '/privacy'], ['/terms.html', '/terms'], ['/some/path', '/'], ['/sw.js', '/sw.js'], ['/draft-store.js', '/draft-store.js']]) {
    const response = await worker.fetch(new Request('https://gig.example' + requested), { ASSETS });
    assert.equal(response.status, 200, requested);
    assert.equal(await response.text(), resolved);
  }
  for (const missing of ['/missing.js', '/missing.css', '/missing.webmanifest', '/images/logo.png']) {
    assert.equal((await worker.fetch(new Request('https://gig.example' + missing), { ASSETS })).status, 404);
  }
  assert.equal((await worker.fetch(new Request('https://gig.example/%zz'), { ASSETS })).status, 400);
});
