const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildPages } = require('./build.cjs');
const { publicConfigScript, publicOrigin } = require('./public-config.cjs');

const site = 'https://gig.nicholasrains.com';
const api = 'https://gig-collective-api.thenickrains.workers.dev';
const output = path.resolve(__dirname, '../../dist/pages');

function parseConfig(script) {
  const assignment = /^\s*window\.GIG_CONFIG\s*=\s*(\{[\s\S]*\})\s*;\s*$/.exec(script);
  if (!assignment) throw new Error('Expected the public Gig Collective config assignment');
  let values;
  try {
    values = JSON.parse(assignment[1]);
  } catch {
    throw new Error('Expected valid JSON in the public Gig Collective config');
  }
  return {
    SUPABASE_URL: values.SUPABASE_URL,
    SUPABASE_ANON_KEY: values.SUPABASE_ANON_KEY,
    WORKER_PUBLIC_URL: values.WORKER_URL,
  };
}

async function fetchAsset(origin, pathname, type, request = fetch) {
  const response = await request(new URL(pathname, origin), {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200 || !type.test(response.headers.get('content-type') || '')) {
    throw new Error(`Unexpected response for ${pathname} (HTTP ${response.status})`);
  }
  return response;
}

const javascript = /(?:java|ecma)script/i;

async function productionSettings(env, request = fetch) {
  if (Boolean(env.SUPABASE_URL) !== Boolean(env.SUPABASE_ANON_KEY)) {
    throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY together');
  }
  const settings = env.SUPABASE_URL ? {
    SUPABASE_URL: env.SUPABASE_URL, SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY,
  } : parseConfig(await (await fetchAsset(site, '/config.js', javascript, request)).text());
  settings.WORKER_PUBLIC_URL = env.WORKER_PUBLIC_URL || settings.WORKER_PUBLIC_URL || api;
  publicConfigScript(settings);
  for (const name of ['SUPABASE_URL', 'WORKER_PUBLIC_URL']) {
    if (!settings[name].startsWith('https://')) throw new Error(`${name} must use HTTPS in production`);
  }
  return settings;
}

async function verifyPages(origin, expectedConfig, request = fetch) {
  const config = await fetchAsset(origin, '/config.js', javascript, request);
  if (!/\bno-store\b/i.test(config.headers.get('cache-control') || '')) {
    throw new Error('/config.js is missing Cache-Control: no-store');
  }
  const live = parseConfig(await config.text());
  if (!live.WORKER_PUBLIC_URL || publicConfigScript(live) !== publicConfigScript(parseConfig(expectedConfig))) {
    throw new Error('Published public settings differ from the selected build');
  }
  const pages = [
    ['/', '<title>Gig Collective —'], ['/app', '<title>Gig Collective</title>'],
    ['/terms', '<title>Terms of Service'], ['/privacy', '<strong>Cloudflare</strong>'],
  ];
  let draftVersion;
  for (const [route, marker] of pages) {
    const response = await fetchAsset(origin, route, /text\/html/i, request);
    const html = await response.text();
    if (!html.includes(marker)) throw new Error(`Unexpected document at ${route}`);
    if (route === '/app') {
      draftVersion = html.match(/src="\/draft-store\.js\?v=([\da-f]{12})"/)?.[1];
      if (!draftVersion) throw new Error('The booking app is missing its versioned draft script');
    }
  }
  const sw = await fetchAsset(origin, '/sw.js', javascript, request);
  if (sw.headers.get('service-worker-allowed') !== '/' || !(await sw.text()).includes('notificationclick')) {
    throw new Error('Unexpected service worker content or scope');
  }
  const drafts = await fetchAsset(origin, '/draft-store.js?v=' + draftVersion, javascript, request);
  const source = await drafts.text();
  if (!source.includes('createDraftStore') || createHash('sha256').update(source).digest('hex').slice(0, 12) !== draftVersion) {
    throw new Error('The draft script differs from the version requested by the booking app');
  }
  const manifest = await (await fetchAsset(origin, '/manifest.json', /json/i, request)).json();
  if (manifest.start_url !== '/app' || !Array.isArray(manifest.icons) || !manifest.icons.length) {
    throw new Error('Unexpected app manifest');
  }
  const imagePaths = new Set(['/logo.png', '/apple-touch-icon.png', ...manifest.icons.map(icon => icon.src)]);
  for (const icon of imagePaths) {
    if (!/^\/[\w-]+\.png$/.test(icon)) throw new Error('Unexpected app icon path');
    const response = await fetchAsset(origin, icon, /image\/png/i, request);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.readUInt32BE(0) !== 0x89504e47) throw new Error(`Invalid PNG at ${icon}`);
  }
  const missing = await request(new URL('/missing-pages-smoke-check.js', origin), {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (missing.status !== 404) throw new Error('Missing JavaScript must return HTTP 404');
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  if (command === 'build') {
    const destination = argument ? path.resolve(argument) : output;
    buildPages(destination, await productionSettings(process.env));
    console.log(`Built Gig Collective Pages site in ${destination}`);
  } else if (command === 'verify') {
    const origin = argument ? publicOrigin(argument, 'Pages origin') : site;
    const expected = fs.readFileSync(path.join(output, 'config.js'), 'utf8');
    await verifyPages(origin, expected);
    console.log(`Verified Gig Collective Pages at ${origin}`);
  } else {
    throw new Error('Use build [output directory] or verify [Pages origin]');
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { productionSettings, verifyPages };
