const { test } = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../worker/cloudflare-browser-session.mjs');
const dashboard = 'https://artists.bandsintown.com/artists/3251702/events/upcoming';

function setup(createBrowserPublisher, options = {}) {
  const values = new Map();
  const calls = [];
  let saved = options.authenticated ? { test: true } : null;
  const profile = { exists: () => !!saved, read: () => saved, write: value => { saved = value; calls.push('saved'); } };
  const storage = {
    get: key => values.get(key), put: (key, value) => values.set(key, value),
    delete: keys => (Array.isArray(keys) ? keys : [keys]).forEach(key => values.delete(key)),
    setAlarm: value => values.set('alarm', value), deleteAlarm: () => values.delete('alarm'),
  };
  const binding = {
    getSession: () => ({}), acquire: async () => ({ sessionId: 'private-session' }),
    devtools: { newTarget: async (session, url) => { assert.equal(url, dashboard); return { id: 'target' }; } },
    getLiveView: async () => ({ devtoolsFrontendUrl: 'https://live.browser.run/ui/view?test=1' }),
    closeSession: async () => { calls.push('close-session'); },
  };
  const page = { url: () => dashboard, context: () => context, locator: () => ({ first: () => ({ isVisible: async () => true }) }) };
  const context = { pages: () => [page], close: async () => { calls.push('close-context'); } };
  const browser = { contexts: () => [context], close: async () => { calls.push('close-browser'); } };
  const waiting = options.jobs ? [...options.jobs] : [{ event_id: 'show-1', revision: 'one', operation: 'upsert', listing: {} }];
  const results = [];
  let claimed;
  const data = {
    profile, now: () => 10000,
    launch: async () => { calls.push('launch'); return browser; }, connect: async () => browser,
    confirmDashboard: async () => true, extractProfile: async () => ({ state: { opaque: true } }),
    restoredPage: async () => ({ page, context }),
    createOperator: () => async (current, check) => {
      assert.equal(current, claimed); assert.equal(await check(), true);
      return { status: 'verified', bandsintown_id: '38372' };
    },
    runner: async (action, body) => {
      calls.push(action);
      if (action === 'pending') return { pending: options.pending !== false };
      if (action === 'claim') { claimed = waiting.shift(); return { job: claimed }; }
      if (action === 'check') { assert.deepEqual(body, { event_id: claimed.event_id, revision: claimed.revision }); return { current: true }; }
      if (action === 'result') { results.push(body); return options.resultResponse || {}; }
      throw new Error('Unexpected runner action');
    },
    ...options.deps,
  };
  const env = { SHOW_SYNC_ARTIST_ID: 'nick', SHOW_SYNC_LIVE: 'true', GEMINI_API_KEY: 'fixture', BROWSER: binding };
  return { publisher: createBrowserPublisher(env, storage, data), calls, values, results, result: () => results.at(-1), saved: () => saved };
}

function queuedJobs(...operations) {
  return operations.map((operation, i) => ({ event_id: 'show-' + i, revision: 'revision-' + i, operation, listing: {} }));
}

test('no pending jobs or missing credentials consume no Cloudflare browser time', async () => {
  const { createBrowserPublisher } = await load();
  for (const options of [{ authenticated: false }, { authenticated: true, pending: false }]) {
    const { publisher, calls } = setup(createBrowserPublisher, options);
    await publisher.drain();
    assert.deepEqual(calls, options.authenticated ? ['pending'] : []);
  }
});

test('a full Cloudflare quota or confirmed sign-out leaves queued shows unclaimed', async () => {
  const { createBrowserPublisher } = await load();
  const quota = setup(createBrowserPublisher, { authenticated: true, deps: { launch: async () => { throw Object.assign(new Error(), { status: 429 }); } } });
  await quota.publisher.drain(); await quota.publisher.drain();
  assert.deepEqual(quota.calls, ['pending']);
  assert.ok(quota.values.get('nextAttempt') > 10000);
  const auth = setup(createBrowserPublisher, { authenticated: true, deps: { confirmDashboard: async () => false } });
  await auth.publisher.drain(); await auth.publisher.drain();
  assert.deepEqual(auth.calls, ['pending', 'launch', 'close-browser']);
  assert.equal((await auth.publisher.status()).runnerConnected, false);
});

test('the managed browser preserves the claim, revision check and verified provider ID', async () => {
  const { createBrowserPublisher } = await load();
  const run = setup(createBrowserPublisher, { authenticated: true });
  await Promise.all([run.publisher.drain(), run.publisher.drain()]);
  assert.deepEqual(run.calls, ['pending', 'launch', 'claim', 'check', 'result', 'saved', 'close-browser']);
  assert.deepEqual(run.result(), { event_id: 'show-1', revision: 'one', status: 'verified', bandsintown_id: '38372' });
});

test('ambiguous work goes to review once with its original revision', async () => {
  const { createBrowserPublisher } = await load();
  const run = setup(createBrowserPublisher, { authenticated: true, deps: { createOperator: () => async () => { throw new Error('browser disconnected'); } } });
  await run.publisher.drain();
  assert.equal(run.result().status, 'review'); assert.equal(run.result().revision, 'one');
  assert.deepEqual(run.calls, ['pending', 'launch', 'claim', 'result', 'close-browser']);
});

test('one browser handles a bounded series of fresh claims and verified cancellation receipts', async () => {
  const { createBrowserPublisher } = await load();
  const jobs = queuedJobs('remove', 'remove', 'remove', 'remove');
  const run = setup(createBrowserPublisher, { authenticated: true, jobs });
  await Promise.all([run.publisher.drain(), run.publisher.drain()]);
  const perJob = ['claim', 'check', 'result', 'saved'];
  assert.deepEqual(run.calls, ['pending', 'launch', ...perJob, ...perJob, ...perJob, 'close-browser']);
  assert.deepEqual(run.results.map(({ event_id, revision }) => [event_id, revision]), jobs.slice(0, 3).map(job => [job.event_id, job.revision]));
  await run.publisher.drain();
  assert.equal(run.result().event_id, jobs[3].event_id);
  assert.deepEqual(run.calls.slice(-8), ['pending', 'launch', ...perJob, 'claim', 'close-browser']);
});

test('a session ends after an upsert, a superseded result, a review, or its time budget', async () => {
  const { createBrowserPublisher } = await load();
  const jobs = queuedJobs('remove', 'upsert', 'remove');
  const mixed = setup(createBrowserPublisher, { authenticated: true, jobs });
  await mixed.publisher.drain();
  assert.deepEqual(mixed.results.map(r => r.event_id), jobs.slice(0, 2).map(job => job.event_id));
  const stale = setup(createBrowserPublisher, { authenticated: true, jobs, resultResponse: { wait: true } });
  await stale.publisher.drain();
  assert.deepEqual(stale.calls, ['pending', 'launch', 'claim', 'check', 'result', 'close-browser']);
  const review = setup(createBrowserPublisher, { authenticated: true, jobs, deps: { createOperator: () => async () => ({ status: 'review' }) } });
  await review.publisher.drain();
  assert.deepEqual(review.calls, ['pending', 'launch', 'claim', 'result', 'close-browser']);
  let clock = 10000;
  const expired = setup(createBrowserPublisher, { authenticated: true, jobs, deps: {
    now: () => clock, extractProfile: async () => { clock += 60000; return { test: true }; },
  } });
  await expired.publisher.drain();
  assert.deepEqual(expired.calls, ['pending', 'launch', 'claim', 'check', 'result', 'saved', 'close-browser']);
});

test('private sign-in persists only after the artist dashboard opens with the restored session', async () => {
  const { createBrowserPublisher } = await load();
  const run = setup(createBrowserPublisher);
  const start = await run.publisher.start();
  assert.equal(start.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await start.json(), { viewerUrl: 'https://live.browser.run/ui/view?test=1' });
  assert.deepEqual(await run.publisher.status(), { runnerConnected: false, browserLogin: true, signingIn: true });
  assert.equal((await run.publisher.finish()).status, 200);
  assert.deepEqual(run.calls, ['saved', 'close-context', 'close-browser', 'close-session']);
  assert.deepEqual(await run.publisher.status(), { runnerConnected: true, browserLogin: true, signingIn: false });
  let checks = 0;
  const failed = setup(createBrowserPublisher, { deps: { confirmDashboard: async () => ++checks === 1 } });
  await failed.publisher.start(); assert.equal((await failed.publisher.finish()).status, 409);
  assert.equal(failed.saved(), null); assert.equal((await failed.publisher.status()).signingIn, true);
});

test('saved authentication excludes OAuth and lookalike domains', async () => {
  const { bandsintownState } = await load();
  const cookies = ['.bandsintown.com', 'artists.bandsintown.com', '.google.com', 'notbandsintown.com', 'bandsintown.com.example'].map(domain => ({ domain }));
  const origins = ['https://artists.bandsintown.com', 'http://artists.bandsintown.com', 'https://accounts.google.com'].map(origin => ({ origin }));
  assert.deepEqual(bandsintownState({ cookies, origins }), { cookies: cookies.slice(0, 2), origins: origins.slice(0, 1) });
});
