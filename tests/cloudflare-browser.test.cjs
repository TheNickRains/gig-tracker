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
      if (action === 'pending') return { pending: options.pending !== false && waiting.length > 0 };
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
  assert.deepEqual(run.calls, ['pending', 'launch', 'claim', 'check', 'result', 'saved', 'close-browser', 'pending']);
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
  let clock = 10000;
  const run = setup(createBrowserPublisher, { authenticated: true, jobs, deps: { now: () => clock } });
  await Promise.all([run.publisher.drain(), run.publisher.drain()]);
  const perJob = ['claim', 'check', 'result', 'saved'];
  assert.deepEqual(run.calls, ['pending', 'launch', ...perJob, ...perJob, ...perJob, 'close-browser', 'pending']);
  assert.deepEqual(run.results.map(({ event_id, revision }) => [event_id, revision]), jobs.slice(0, 3).map(job => [job.event_id, job.revision]));
  clock = run.values.get('alarm');
  await run.publisher.alarm();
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
  assert.deepEqual(expired.calls, ['pending', 'launch', 'claim', 'check', 'result', 'saved', 'close-browser', 'pending']);
});

test('alarm continuations stay serial and bounded while eligible work remains', async () => {
  const { createBrowserPublisher } = await load();
  const jobs = queuedJobs(...Array(12).fill('upsert'));
  let clock = 10000;
  const run = setup(createBrowserPublisher, { authenticated: true, jobs, deps: { now: () => clock } });
  await run.publisher.drain();
  await run.publisher.drain(); // A second cron does not skip the cooling interval.
  assert.equal(run.results.length, 1);
  while (run.values.has('drainFollowup')) {
    assert.ok(run.values.get('alarm') > clock);
    clock = run.values.get('alarm');
    run.values.delete('alarm');
    await Promise.all([run.publisher.alarm(), run.publisher.drain()]);
    assert.ok(run.results.length <= 7);
  }
  await run.publisher.alarm(); // A duplicate alarm never seeds a new chain.
  assert.deepEqual(run.results.map(r => r.event_id), jobs.slice(0, 7).map(j => j.event_id));
  assert.equal(run.calls.filter(call => call === 'launch').length, 7);
  await run.publisher.drain();
  assert.equal(run.result().event_id, jobs[7].event_id);
});

test('a private login takes over the alarm and expires even when a drain was scheduled', async () => {
  const { createBrowserPublisher } = await load();
  let clock = 10000;
  const run = setup(createBrowserPublisher, { authenticated: true, jobs: queuedJobs('upsert', 'upsert'), deps: { now: () => clock } });
  await run.publisher.drain();
  const drainDue = run.values.get('alarm');
  await run.publisher.start();
  const expires = run.values.get('login').expires;
  assert.ok(expires > drainDue);
  assert.equal(run.values.has('drainFollowup'), false);
  clock = drainDue;
  await run.publisher.alarm();
  assert.equal(run.values.get('alarm'), expires);
  await run.publisher.drain();
  clock = expires;
  await run.publisher.alarm();
  assert.equal(run.values.has('login'), false);
  assert.equal(run.values.has('alarm'), false);
  assert.equal(run.results.length, 1);
});

test('an alarm obeys the pending check when another process has cleared the queue', async () => {
  const { createBrowserPublisher } = await load();
  let clock = 10000;
  const options = { authenticated: true, jobs: queuedJobs('upsert', 'upsert'), deps: { now: () => clock } };
  const run = setup(createBrowserPublisher, options);
  await run.publisher.drain();
  clock = run.values.get('alarm');
  options.pending = false;
  await run.publisher.alarm();
  assert.equal(run.calls.filter(call => call === 'launch').length, 1);
  assert.equal(run.values.has('drainFollowup'), false);
});

test('owner catalog inspection restores a separate browser during a drain and never posts a runner result or replaces its alarm', async () => {
  const { createBrowserPublisher } = await load();
  let releaseRead, readStarted, launches = 0;
  const reading = new Promise(resolve => { readStarted = resolve; });
  const release = new Promise(resolve => { releaseRead = resolve; });
  const closed = [];
  const run = setup(createBrowserPublisher, { authenticated: true, jobs: queuedJobs('upsert', 'upsert'), deps: {
    launch: async () => { const id = ++launches; return { id, close: async () => closed.push(id) }; },
    inspectUpcoming: async () => { readStarted(); await release; return { catalogCount: 2, checks: [] }; },
  } });
  const result = run.publisher.checkUpcoming([], []);
  await reading;
  assert.equal((await run.publisher.checkUpcoming([], [])).status, 409);
  await run.publisher.drain();
  const scheduled = run.values.get('alarm');
  releaseRead();
  assert.equal((await result).status, 200);
  assert.equal(run.values.get('alarm'), scheduled);
  assert.equal(run.results.length, 1);
  assert.deepEqual(closed, [2, 1]);
});

test('an uncertain Save stays in review while the next eligible job uses a fresh session', async () => {
  const { createBrowserPublisher } = await load();
  const { UNCERTAIN_SAVE_ISSUE } = require('../worker/bandsintown-published');
  let clock = 10000;
  const run = setup(createBrowserPublisher, { authenticated: true, jobs: queuedJobs('upsert', 'upsert'), deps: {
    now: () => clock,
    createOperator: () => async job => job.event_id === 'show-0'
      ? { status: 'review', issue: UNCERTAIN_SAVE_ISSUE }
      : { status: 'verified', bandsintown_id: '73822' },
  } });
  await run.publisher.drain();
  clock = run.values.get('alarm');
  await run.publisher.alarm();
  assert.deepEqual(run.results.map(r => [r.event_id, r.status]), [['show-0', 'review'], ['show-1', 'verified']]);
  assert.equal(run.calls.filter(call => call === 'launch').length, 2);
  assert.equal(run.values.has('drainFollowup'), false);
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
