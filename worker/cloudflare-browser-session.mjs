import hosted from './bandsintown-browser.js';
import published from './bandsintown-published.js';
import upcoming from './bandsintown-upcoming.js';

const { ENTRY, dashboardUrl, isArtistPage } = hosted;
const loginLifetime = 5 * 60_000;
const maxJobsPerDrain = 3;
const drainClaimWindowMs = 60_000;
const maxFollowups = 6;
const followupDelayMs = 45_000;
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const reply = (status, data) => Response.json(data, { status, headers: noStore });

export function bandsintownState(state) {
  return {
    cookies: state.cookies.filter(cookie => /^(?:[a-z0-9-]+\.)*bandsintown\.com$/i.test(cookie.domain.replace(/^\./, ''))),
    origins: state.origins.filter(item => dashboardUrl(item.origin)),
  };
}

async function currentLogin(storage, now) {
  const login = await storage.get('login');
  return login && login.expires > now() ? login : null;
}

async function confirmDashboard(page) {
  if (page.url() !== ENTRY) await page.goto(ENTRY, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  // The sign-in screen can render at the correct artist URL. Require a management control.
  const management = page.getByRole('button', { name: /^\+?\s*Add Event$/i })
    .or(page.getByRole('link', { name: /^\+?\s*Add Event$/i }))
    .or(page.locator('a[href*="/artists/3251702/events/new"], a[href*="/artists/3251702/campaigns"], a[href*="/artists/3251702/insights"]'));
  const ready = await management.filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 9000 }).then(() => true, () => false);
  return ready && isArtistPage(page.url()) && !await page.locator('input[type=password]').first().isVisible();
}

async function extractProfile(context, page) {
  if (!isArtistPage(page.url())) throw new Error('Open the Nick Rains artist dashboard to finish connecting.');
  // Only retain the provider session. Accounts used for third-party OAuth stay in the temporary browser.
  const state = bandsintownState(await context.storageState({ indexedDB: true }));
  const tab = await page.evaluate(() => ({ origin: location.origin, entries: Object.entries(sessionStorage) }));
  if (!dashboardUrl(tab.origin)) throw new Error('Open the Nick Rains artist dashboard to finish connecting.');
  if (!state.cookies.length && !state.origins.length && !tab.entries.length) throw new Error('Bandsintown did not retain a sign-in session.');
  return { state, tab };
}

async function restoredPage(browser, profile) {
  const context = await browser.newContext({ storageState: profile.state });
  const page = await context.newPage();
  if (profile.tab?.entries.length && dashboardUrl(profile.tab.origin)) {
    // Seed tab-scoped storage before the dashboard application loads, exclusively on its origin.
    const bootstrap = new URL('/.gig-collective-session', profile.tab.origin).href;
    await page.route(bootstrap, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(bootstrap);
    await page.evaluate(entries => entries.forEach(([key, value]) => sessionStorage.setItem(key, value)), profile.tab.entries);
    await page.unroute(bootstrap);
  }
  return { context, page };
}

// SQLite-backed Durable Objects support atomic SQL updates. Chunking keeps an IndexedDB-backed
// provider session within SQLite's per-row limit. No browser profile or viewer URL is in a public store.
export function profileStore(storage, owner) {
  const sql = storage.sql;
  sql.exec('CREATE TABLE IF NOT EXISTS provider_profile (owner TEXT, part INTEGER, data BLOB NOT NULL, PRIMARY KEY(owner, part))');
  return {
    exists() { return !![...sql.exec('SELECT 1 FROM provider_profile WHERE owner = ? LIMIT 1', owner)].length; },
    read() {
      const decoder = new TextDecoder();
      let profile = '';
      for (const row of sql.exec('SELECT data FROM provider_profile WHERE owner = ? ORDER BY part', owner)) {
        profile += decoder.decode(row.data, { stream: true });
      }
      profile += decoder.decode();
      return profile ? JSON.parse(profile) : null;
    },
    write(profile) {
      const bytes = new TextEncoder().encode(JSON.stringify(profile));
      storage.transactionSync(() => {
        sql.exec('DELETE FROM provider_profile WHERE owner = ?', owner);
        for (let i = 0; i < bytes.length; i += 64 * 1024) {
          sql.exec('INSERT INTO provider_profile (owner, part, data) VALUES (?, ?, ?)', owner, i, bytes.slice(i, i + 64 * 1024).buffer);
        }
      });
    },
  };
}

export function createBrowserPublisher(env, storage, deps) {
  const { runner, connect, launch } = deps;
  const ready = deps.confirmDashboard || confirmDashboard;
  const extract = deps.extractProfile || extractProfile;
  const restore = deps.restoredPage || restoredPage;
  const createOperator = deps.createOperator || hosted.createHostedOperator;
  const now = deps.now || Date.now;
  const binding = env.BROWSER;
  const owner = env.SHOW_SYNC_ARTIST_ID;
  const profile = deps.profile || profileStore(storage, owner);
  let busy = false;
  let inspecting = false;

  async function checkUpcoming(targets, anchors) {
    if (inspecting) return reply(409, { error: 'A Bandsintown Upcoming check is already running.' });
    inspecting = true;
    let browser;
    try {
      if (!profile.exists() || await storage.get('signInRequired')) return reply(409, { error: 'Connect the artist account before checking Upcoming Events.' });
      browser = await launch();
      const { page } = await restore(browser, profile.read());
      const result = await (deps.inspectUpcoming || upcoming.inspectUpcoming)(page, ready, targets, anchors);
      return reply(200, result);
    } catch (error) {
      const reason = ['catalog', 'artist', 'dashboard', 'partial', 'list did not load', 'heading count'].includes(error.message) ? error.message : 'page';
      return reply(503, { error: 'Could not verify the complete signed-in Upcoming Events list (' + reason + '). The shows remain in review.' });
    } finally {
      if (browser) await browser.close().catch(() => {});
      inspecting = false;
    }
  }

  async function closeLogin(login) {
    if (!login) return;
    await binding.closeSession(login.sessionId).catch(() => {});
    await storage.delete('login');
    await storage.deleteAlarm();
  }

  async function viewer(login) {
    const view = await binding.getLiveView(login.sessionId, { targetId: login.targetId, mode: 'tab', expiresInMs: Math.max(1000, login.expires - now()) });
    if (new URL(view.devtoolsFrontendUrl).origin !== 'https://live.browser.run') throw new Error('Unexpected Live View origin');
    return reply(200, { viewerUrl: view.devtoolsFrontendUrl });
  }

  async function start() {
    let login = await currentLogin(storage, now);
    if (login && login.owner === owner && await binding.getSession(login.sessionId)) return viewer(login);
    await closeLogin(await storage.get('login'));
    const acquired = await binding.acquire({ keepAlive: loginLifetime, recording: false });
    try {
      const target = await binding.devtools.newTarget(acquired.sessionId, ENTRY);
      login = { owner, sessionId: acquired.sessionId, targetId: target.id, expires: now() + loginLifetime };
      await storage.delete('drainFollowup');
      await storage.put('login', login);
      await storage.setAlarm(login.expires);
      return await viewer(login);
    } catch (error) {
      await closeLogin({ sessionId: acquired.sessionId });
      throw error;
    }
  }

  async function finish() {
    const login = await currentLogin(storage, now);
    if (!login || login.owner !== owner || !await binding.getSession(login.sessionId)) {
      await closeLogin(await storage.get('login'));
      return reply(409, { error: 'The sign-in window expired. Open a new Bandsintown sign-in.' });
    }
    const browser = await connect(login.sessionId);
    try {
      // OAuth may return in a second tab. Prefer the actual artist dashboard.
      const pages = browser.contexts().flatMap(context => context.pages()).reverse();
      const page = pages.find(tab => isArtistPage(tab.url())) || pages.find(tab => dashboardUrl(tab.url()));
      if (!page || !await ready(page)) return reply(409, { error: 'Finish signing in and open Nick Rains → Events in the private viewer.' });
      const saved = await extract(page.context(), page);
      const restored = await restore(browser, saved);
      try {
        if (!await ready(restored.page)) return reply(409, { error: 'Bandsintown did not keep this sign-in in a fresh browser tab. Sign in again and select Finish sign-in.' });
        profile.write(await extract(restored.context, restored.page));
      } finally { await restored.context.close(); }
      await storage.delete(['signInRequired', 'nextAttempt']);
    } finally {
      // A Playwright CDP connection detaches here. Close the provider session after saving successfully.
      await browser.close().catch(() => {});
    }
    await closeLogin(login);
    return reply(200, { connected: true });
  }

  async function drain() {
    if (env.SCHEDULES_PAUSED === 'true' || env.SHOW_SYNC_LIVE !== 'true' || !env.GEMINI_API_KEY || !profile.exists() ||
        await storage.get('signInRequired') || await storage.get('login') || (await storage.get('nextAttempt') || 0) > now()) return;
    if (!(await runner('pending')).pending) return;
    // Capacity failures and expired sessions happen before a database claim. The next cron retries unchanged work.
    const claimUntil = now() + drainClaimWindowMs;
    const browser = await launch();
    try {
      const { page, context } = await restore(browser, profile.read());
      if (!await ready(page)) {
        if (await page.locator('input[type=password]').first().isVisible() || /\/(?:login|signin|sign-in)(?:\/|$)/i.test(new URL(page.url()).pathname)) {
          await storage.put('signInRequired', true);
        }
        await storage.put('nextAttempt', now() + 15 * 60_000);
        return;
      }
      const operate = createOperator(env, { connect: async () => browser, context });
      for (let attempt = 0; attempt < maxJobsPerDrain; attempt++) {
        const { job } = await runner('claim');
        if (!job) return;
        const identity = { event_id: job.event_id, revision: job.revision };
        let result;
        try {
          result = await operate(job, async () => (await runner('check', identity)).current === true);
        } catch {
          result = { status: 'review', issue: 'Check Upcoming Events in Bandsintown before retrying. The publishing browser disconnected.' };
        }
        const receipt = await runner('result', { ...identity, ...result });
        if (receipt.wait || !isArtistPage(page.url())) return;
        const heldSave = result.status === 'review' && result.issue === published.UNCERTAIN_SAVE_ISSUE;
        if (result.status !== 'verified' && !heldSave) return;
        try {
          if (!await ready(page)) return;
          profile.write(await extract(context, page));
        } catch { return; }
        // Reuse this session only after a confirmed cancellation. The next claim checks Calendar again.
        if (heldSave || job.operation !== 'remove' || now() >= claimUntil) return true;
      }
      return true;
    } finally {
      await browser.close().catch(() => {});
    }
  }

  async function drainSeries(followup) {
    if (followup && now() < followup.due) {
      await storage.setAlarm(followup.due);
      return;
    }
    if (followup) await storage.delete('drainFollowup');
    const remaining = followup ? followup.remaining : maxFollowups;
    // A held Save stays in review. A fresh browser can handle a different queued job
    // after a healthy dashboard check. Never start a session for an empty queue.
    if (await drain() && remaining > 0 && (await runner('pending')).pending) {
      const due = now() + followupDelayMs;
      await storage.put('drainFollowup', { due, remaining: remaining - 1 });
      await storage.setAlarm(due);
    }
  }

  async function exclusive(operation, interactive = false) {
    if (busy) return interactive ? reply(409, { error: 'The publishing browser is busy. Try again shortly.' }) : undefined;
    busy = true;
    try { return await operation(); }
    catch (error) {
      const quota = error?.status === 429 || /(?:\b429\b|rate.?limit|quota|daily.*limit)/i.test(error?.message || '');
      if (!interactive) await storage.put('nextAttempt', now() + (quota ? 15 : 5) * 60_000);
      if (interactive) return reply(quota ? 429 : 503, { error: quota ? 'Cloudflare browser capacity is temporarily unavailable. Try again later.' : 'Cloudflare could not open the private browser. Try again shortly.' });
      console.warn('Bandsintown browser paused:', quota ? 'browser capacity unavailable' : 'provider or publishing service unavailable');
    } finally { busy = false; }
  }

  return {
    checkUpcoming,
    async status() {
      const login = await currentLogin(storage, now);
      return { runnerConnected: profile.exists() && !await storage.get('signInRequired'), browserLogin: true, signingIn: !!login && login.owner === owner };
    },
    start: () => exclusive(start, true), finish: () => exclusive(finish, true),
    drain: () => exclusive(async () => drainSeries(await storage.get('drainFollowup'))),
    async alarm() {
      if (busy) return storage.setAlarm(now() + 15000);
      return exclusive(async () => {
        const login = await storage.get('login');
        if (login) {
          if (login.expires > now()) return storage.setAlarm(login.expires);
          return closeLogin(login);
        }
        const followup = await storage.get('drainFollowup');
        if (followup) await drainSeries(followup);
      });
    },
  };
}
