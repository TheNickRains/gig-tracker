const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildPages } = require('../scripts/pages/build.cjs');
const { publicConfigScript } = require('../scripts/pages/public-config.cjs');
const { productionSettings, verifyPages } = require('../scripts/pages/production.cjs');

const env = {
  SUPABASE_URL: 'https://gig.example',
  SUPABASE_ANON_KEY: 'sb_publishable_test',
  WORKER_PUBLIC_URL: 'https://api.example',
};
const javascript = { 'content-type': 'application/javascript' };

test('production can build offline from the explicit public pair, or inherit the deployed pair', async () => {
  const offline = () => assert.fail('Unexpected external request');
  assert.deepEqual(await productionSettings({ ...env, SUPABASE_SERVICE_KEY: 'ignored' }, offline), env);
  await assert.rejects(productionSettings({ SUPABASE_URL: env.SUPABASE_URL }, offline), /together/);
  await assert.rejects(productionSettings({ ...env, WORKER_PUBLIC_URL: 'http://localhost' }, offline), /HTTPS/);
  const current = (url, options) => {
    assert.equal(url.href, 'https://gig.nicholasrains.com/config.js');
    assert.equal(options.redirect, 'error');
    return new Response(publicConfigScript(env), { headers: javascript });
  };
  assert.deepEqual(await productionSettings({}, current), env);
  const override = { WORKER_PUBLIC_URL: 'https://new.example' };
  assert.deepEqual(await productionSettings(override, current), { ...env, ...override });
});

test('invalid or privileged settings cannot bootstrap production', async () => {
  const fixture = script => () => new Response(script, { headers: javascript });
  await assert.rejects(productionSettings({}, fixture(publicConfigScript(env) + 'alert(1)')), /assignment/);
  const script = publicConfigScript(env).replace(env.SUPABASE_ANON_KEY, 'sb_secret_fixture');
  await assert.rejects(productionSettings({}, fixture(script)), /publishable/);
  await assert.rejects(productionSettings({}, () => new Response('missing', { status: 404 })), /404/);
});

test('release smoke checks the selected build, app assets, legal notice and root worker scope', async t => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gig-pages-release-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  buildPages(output, env);
  const origin = 'https://release.example';
  const types = { '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png', '.json': 'application/json' };
  const docs = { '/': 'index.html', '/app': 'app.html', '/terms': 'terms.html', '/privacy': 'privacy.html' };
  let changes = {};
  const requested = new Set();
  const request = async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.redirect, 'error');
    requested.add(url.pathname);
    const name = docs[url.pathname] || url.pathname.slice(1);
    if (changes[name]) return changes[name]();
    const file = path.join(output, name);
    if (!fs.existsSync(file)) return new Response(null, { status: 404 });
    const headers = { 'content-type': types[path.extname(file)] };
    if (name === 'config.js') headers['cache-control'] = 'no-store';
    if (name === 'sw.js') headers['service-worker-allowed'] = '/';
    return new Response(fs.readFileSync(file), { headers });
  };
  const config = fs.readFileSync(path.join(output, 'config.js'), 'utf8');
  await verifyPages(origin, config, request);
  assert.ok(requested.has('/icon-maskable-512.png'));
  assert.ok(requested.has('/apple-touch-icon.png'));
  await assert.rejects(verifyPages(origin, publicConfigScript({ ...env, WORKER_PUBLIC_URL: 'https://stale.example' }), request), /differ/);
  changes = { 'privacy.html': () => new Response('previous legal page', { headers: { 'content-type': 'text/html' } }) };
  await assert.rejects(verifyPages(origin, config, request), /Unexpected document at \/privacy/);
  changes = { 'sw.js': () => new Response('notificationclick', { headers: javascript }) };
  await assert.rejects(verifyPages(origin, config, request), /scope/);
});
