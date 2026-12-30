const { ENTRY } = require('./bandsintown-browser');
const { UNCERTAIN_SAVE_ISSUE } = require('./bandsintown-published');

const reviewIssues = new Set([
  UNCERTAIN_SAVE_ISSUE,
  'Bandsintown flagged a possible duplicate. Check the matching listing in Upcoming Events.',
  'Bandsintown stopped during checking the published listings. Check the current screen in the hosted viewer and confirm whether this show appears in Upcoming Events before retrying.',
]);
const compare = s => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const numericId = s => /^(\d{1,30})(?:_[\w-]+)?$/.exec(String(s || ''))?.[1];

function isCatalogResponse(response) {
  const url = new URL(response.url());
  return response.request().method() === 'GET' && url.origin === new URL(ENTRY).origin &&
    /^\/api\/managers\/[\w-]+\/managed-actors\/[\w-]+\/events\/?$/.test(url.pathname) &&
    url.searchParams.get('past') === 'false' && [...url.searchParams.keys()].every(k => k === 'past');
}

function localTime(value) {
  const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?(?:\s*(AM|PM))?$/i.exec(String(value || ''));
  if (!match) return null;
  const h = Number(match[1]);
  if (h > (match[3] ? 12 : 23) || (match[3] && h === 0)) return null;
  const hour = match[3] ? h % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0) : h;
  return String(hour).padStart(2, '0') + ':' + match[2];
}

function compareCatalog(events, targets, anchors) {
  if (!Array.isArray(events) || !events.length || events.length > 5000) throw Error('catalog');
  const ids = new Set();
  const versions = new Set();
  const rows = events.map(event => {
    const id = numericId(event.id);
    const date = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(event.start_date || '')?.[1];
    const version = [id, event.version, event.status].join('/');
    if (!id || !date || !event.status || versions.has(version)) throw Error('catalog');
    ids.add(id);
    versions.add(version);
    return { id, date, time: localTime(event.start_time), venue: String(event.venue_name || ''), city: String(event.venue_city || ''),
      status: String(event.status).toUpperCase() };
  });
  // Corroborate the exact active artist page with separate provider receipts from that artist's Calendar.
  if (new Set(anchors.filter(id => ids.has(id))).size < 2) throw Error('artist');
  return targets.map(({ eventId, date, time, venue, city }) => {
    const alternatives = rows.filter(row => row.date === date);
    const exact = alternatives.filter(row => row.time === time && compare(row.venue) === compare(venue) && compare(row.city) === compare(city));
    const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
    const nearby = alternatives.some(row => !row.time || compare(row.venue) === compare(venue) ||
      Math.abs(minutes(row.time) - minutes(time)) <= 120);
    const status = exact.length === 1 && exact[0].status === 'PUBLISHED' ? 'listed' : nearby ? 'conflict' : 'absent';
    return { eventId, date, time, venue, status, alternatives };
  });
}

async function inspectUpcoming(page, ready, targets, anchors) {
  // Listen to the Upcoming page's own list load. Do not issue an API request or visit an event form.
  const [response, signedIn] = await Promise.all([
    page.waitForResponse(isCatalogResponse, { timeout: 18000 }).catch(() => { throw Error('list did not load'); }),
    ready(page),
  ]);
  if (!signedIn || page.url() !== ENTRY || !response.ok()) throw Error('dashboard');
  const headers = response.headers();
  const body = await response.json();
  if (headers['x-next-page'] || body.status === 'ERROR' || !Array.isArray(body.payload) ||
      (headers['x-total-count'] && Number(headers['x-total-count']) !== body.payload.length)) throw Error('partial');
  const checks = compareCatalog(body.payload, targets, anchors);
  const publishedCount = body.payload.filter(e => e.status === 'PUBLISHED').length;
  // This desktop dashboard initially renders only 20 rows. Its heading counts all published events.
  await page.waitForFunction(count => {
    const pattern = /Published Events\s*(?:\|\s*)?(\d+)\s+events?\b/i;
    return Number(pattern.exec(document.body.innerText)?.[1]) === count;
  }, publishedCount, { timeout: 7000 }).catch(() => { throw Error('heading count'); });
  return { checkedAt: new Date().toISOString(), catalogCount: body.payload.length, checks };
}

module.exports = { reviewIssues, compareCatalog, inspectUpcoming, isCatalogResponse };
