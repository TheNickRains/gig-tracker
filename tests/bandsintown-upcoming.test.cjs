const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compareCatalog, inspectUpcoming, isCatalogResponse, reviewIssues } = require('../worker/bandsintown-upcoming');
const { ENTRY } = require('../worker/bandsintown-browser');
const { createCalendarPublisher } = require('../worker/calendar-publish');

const anchors = ['101', '102'];
const published = (id, date, changes) => ({ id, start_date: date, start_time: '20:00:00', venue_name: 'La Te Da', venue_city: 'Key West', status: 'PUBLISHED', ...changes });
const all = [published('101', '2090-02-01'), published('102', '2090-02-02', { start_time: '8:00 PM' }),
  published('103', '2090-02-03', { status: 'SCHEDULED' }),
  published('104', '2090-02-04', { venue_name: 'Dorada', start_time: '18:00' }),
  published('105', '2090-02-07', { status: 'DRAFT' })];
const targets = ['02', '03', '04', '05', '07'].map(day => ({ eventId: 't' + day, date: '2090-02-' + day, time: '20:00', venue: 'La Te Da', city: 'Key West' }));

test('inspect compares exact local shows across the entire catalog, holding drafts, scheduled shows and nearby events', () => {
  const result = compareCatalog(all, targets, anchors);
  assert.deepEqual(result.map(c => c.status), ['listed', 'conflict', 'conflict', 'absent', 'conflict']);
  assert.equal(result[1].alternatives[0].status, 'SCHEDULED');
  assert.equal(result[2].alternatives[0].id, '104');
  assert.equal(result[4].alternatives[0].status, 'DRAFT');
  assert.throws(() => compareCatalog([...all, { id: 'bad', status: 'DRAFT' }], targets, anchors));
  assert.throws(() => compareCatalog(all, targets, ['unrelated', '102']));
  assert.throws(() => compareCatalog([...all, all[1]], targets, anchors));
  assert.equal(compareCatalog([...all, { ...all[1], status: 'DRAFT', version: 2 }], targets, anchors)[0].status, 'conflict');
});

const ordinaryUrl = 'https://artists.bandsintown.com/api/managers/33/managed-actors/artist_3251702/events?past=false';
test('capture accepts only the current same-site Upcoming dashboard GET with no custom filters', () => {
  const response = (url, method = 'GET') => ({ url: () => url, request: () => ({ method: () => method }) });
  assert.equal(isCatalogResponse(response(ordinaryUrl)), true);
  assert.equal(isCatalogResponse(response(ordinaryUrl, 'POST')), false);
  for (const wrong of [ordinaryUrl.replace('false','true'), ordinaryUrl + '&before=10', ordinaryUrl.replace('artists.bandsintown.com','example.com')]) {
    assert.equal(isCatalogResponse(response(wrong)), false);
  }
});

test('reading the registered artist dashboard requires a complete ordinary response and matching displayed count', async () => {
  let headers = {}, url = ENTRY, countMatches = true;
  const page = {
    waitForResponse: async () => ({ ok: () => true, headers: () => headers, json: async () => ({ status: 'ok', payload: all }) }),
    url: () => url,
    waitForFunction: async (_predicate, expected) => { assert.equal(expected, 3); if (!countMatches) throw Error('timeout'); },
  };
  const check = () => inspectUpcoming(page, async () => true, targets, anchors);
  assert.equal((await check()).catalogCount, 5);
  headers = { 'x-next-page': 'cursor' }; await assert.rejects(check(), /partial/);
  headers = { 'x-total-count': '14' }; await assert.rejects(check(), /partial/);
  headers = {}; countMatches = false; await assert.rejects(check(), /heading/);
  url = ENTRY.replace('3251702', '1234'); await assert.rejects(check(), /dashboard/);
});

test('owner check uses current eligible holds and independently verified receipts and never mutates queue', async t => {
  const rows = targets.map((target, i) => ({ event_id: target.eventId, revision: 'r' + i, listing: target, issue: [...reviewIssues][i % 3] }));
  let scans = 0, inspections = 0, stale = false;
  const api = createCalendarPublisher({ cors: () => ({}), user: async req => req.headers.user, get: async path => {
    if (path.startsWith('calendar_publish_state')) return [{ calendar_id: 'booking@nickrainsmusic.com' }];
    if (path.includes('status=eq.published')) return anchors.map(bandsintown_id => ({ bandsintown_id }));
    assert.match(path, /operation=eq.upsert&status=eq.review&bandsintown_id=is.null/);
    scans++;
    return [...(stale && scans % 2 === 0 ? rows.slice(1) : rows), { ...rows[0], event_id: 'unrelated', issue: 'missing location' }];
  }, managed: { browser: () => ({ checkUpcoming: async (selected, actualAnchors) => {
    inspections++; assert.deepEqual(selected, targets); assert.deepEqual(actualAnchors, anchors);
    return Response.json({ catalogCount: all.length, checks: compareCatalog(all, selected, actualAnchors) });
  } }) } }, { SHOW_SYNC_ARTIST_ID: 'owner', SHOW_SYNC_LIVE: 'true', SHOW_SYNC_RUNNER_TOKEN: 'a'.repeat(32), SHOW_SYNC_URL: 'https://worker.example' });
  t.after(() => api.close());
  const route = '/calendar-publish/browser/check-upcoming';
  async function check(user) {
    const res = { writeHead(status) { this.status = status; }, end() {} };
    await api.route({ url: route, headers: { user }, method: 'POST' }, res, route);
    return res.status;
  }
  assert.equal(await check('other'), 403); assert.equal(inspections, 0);
  assert.equal(await check('owner'), 200); assert.equal(inspections, 1);
  stale = true; assert.equal(await check('owner'), 409);
});
