const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { projectEvent, recurrenceEnd } = require('../worker/calendar-publish-data');
const { createCalendarPublisher } = require('../worker/calendar-publish');

const options = { now: Date.parse('2026-11-25T00:00:00Z'), timeZone: 'America/New_York' };
const event = {
  id: 'show1', summary: 'Kill Your Idol', status: 'confirmed', colorId: '2',
  start: { dateTime: '2090-12-02T20:00:00-05:00', timeZone: 'America/New_York' },
  location: 'Kill Your Idol, 222 Española Way, Miami Beach, FL 33139, USA',
  description: 'Show type: Original<br>Doors: 7 PM<br>Ticket price: $15<br>Public notes: Full-band set<br>Set length: 40<br>Pay: $400',
};

test('ordinary titles and notes become public fields with venue-local times', async () => {
  const projected = await projectEvent(event, options);
  assert.equal(projected.issue, null);
  assert.equal(projected.operation, 'upsert');
  assert.equal(projected.listing.city, 'Miami Beach');
  assert.equal(projected.listing.type, 'original');
  assert.equal(projected.listing.doors, '19:00');
  assert.equal(projected.listing.time, '20:00');
  assert.equal(projected.listing.ticketPrice, '$15');
  assert.equal(projected.listing.description, 'Full-band set');
  assert.doesNotMatch(JSON.stringify(projected), /\$400|set length/i);
  const unlabeled = await projectEvent({ ...event, description: '' }, options);
  assert.equal(unlabeled.operation, 'upsert');
  assert.equal(unlabeled.listing.type, '');
});

test('notes-only edits change the fingerprint and busking removes a paid ticket link', async () => {
  const original = await projectEvent(event, options);
  const edited = await projectEvent({ ...event,
    description: 'Show type: Busking\nTicket URL: https://example.com/tickets\nShow time: 8:30 PM',
  }, options);
  assert.equal(edited.issue, null);
  assert.notEqual(edited.fingerprint, original.fingerprint);
  assert.equal(edited.listing.ticketUrl, '');
  assert.equal(edited.listing.ticketPrice, 'Free');
  assert.equal(edited.listing.time, '20:30');
  assert.equal(edited.listing.showAt, '2090-12-03T01:30:00.000Z');
});

test('cover shows always use free admission and can keep a venue RSVP link', async () => {
  const rsvp = 'https://example.com/rsvp';
  const typed = await projectEvent({ ...event, description: 'Show type: Cover\nTicket price: $15\nTicket URL: ' + rsvp }, options);
  assert.equal(typed.issue, null);
  assert.equal(typed.listing.type, 'cover');
  assert.equal(typed.listing.ticketPrice, 'Free');
  assert.equal(typed.listing.ticketUrl, rsvp);
  const prefixed = await projectEvent({ ...event, summary: 'Cover: Kill Your Idol', description: '' }, options);
  assert.equal(prefixed.listing.ticketPrice, 'Free');
  assert.equal(prefixed.listing.ticketUrl, '');
  const original = await projectEvent({ ...event, description: 'Show type: Original\nTicket price: $15\nTicket URL: ' + rsvp }, options);
  assert.equal(original.listing.ticketPrice, '$15');
  assert.notEqual(original.fingerprint, typed.fingerprint);
});

test('holds, all-day bookings and Calendar deletions withdraw an existing public show', async () => {
  for (const state of [
    { summary: 'Gig: HOLD: Venue' }, { visibility: 'private' }, { status: 'tentative' },
    { description: 'Publish: No' }, { start: { date: '2090-12-02' } }, { status: 'cancelled' },
  ]) {
    const row = await projectEvent({ ...event, ...state }, options);
    assert.equal(row.operation, 'remove');
    if (!state.visibility && !state.start && state.status !== 'cancelled') assert.ok(row.listing.exclusion);
    else assert.equal(row.listing, null);
  }
  const blocked = await projectEvent({ ...event, location: 'Room somewhere' }, options);
  assert.ok(blocked.issue);
  assert.equal(blocked.listing.validationIssue, true);
  assert.equal(recurrenceEnd({ recurrence: ['RRULE:FREQ=WEEKLY;COUNT=8'] }, options.now), null);
  assert.equal(recurrenceEnd({ recurrence: ['RRULE:FREQ=WEEKLY'] }, options.now), '2027-11-25T00:00:00.000Z');
});

test('green marks a confirmed gig and original titles and common show-time notes work', async () => {
  const show = await projectEvent({ ...event, colorId: '10', summary: 'Original: Kill Your Idol',
    description: 'Show time: 8 p.m. – 9 p.m.\nDoors: 7:30 p.m.' }, options);
  assert.equal(show.operation, 'upsert');
  assert.equal(show.listing.title, 'Kill Your Idol');
  assert.equal(show.listing.type, 'original');
  assert.equal(show.issue, null);
  assert.equal(show.listing.time, '20:00');
  assert.equal(show.listing.doors, '19:30');
  const gray = await projectEvent({ ...event, colorId: '8' }, options);
  assert.equal(gray.operation, 'remove');
  assert.equal(gray.listing.exclusion, 'Gray on Calendar');
  assert.equal(gray.listing.description, undefined);
  const uncolored = await projectEvent({ ...event, colorId: undefined }, options);
  assert.equal(uncolored.operation, 'remove');
  const paidMarker = await projectEvent({ ...event, summary: '$$$ Geiger Key', description: '' }, options);
  assert.equal(paidMarker.listing.title, 'Geiger Key');
  const ambiguous = await projectEvent({ ...event, description: 'Show time: 8 or 9 PM' }, options);
  assert.match(ambiguous.issue, /replace “Show time: 8 or 9 PM”.*“Show time: 8:00 PM”/);
});

test('an advertised time with a zone overrides the booking block', async () => {
  const show = await projectEvent({
    ...event, summary: 'Original: Kill Your Idol (Gig Collective)',
    start: { dateTime: '2026-12-02T20:00:00-05:00', timeZone: 'America/Chicago' },
    description: [
      'Show type: Original', 'Doors: 8pm', 'Show time: 10PM EST', 'Set length: 45-90mins',
      'Ticket price: Free', 'Ticket URL: n/a', 'Public notes: Show is during art basel in miami',
    ].join('\n'),
  }, options);
  assert.equal(show.issue, null);
  assert.equal(show.listing.timeZone, 'America/New_York');
  assert.equal(show.listing.date, '2026-12-02');
  assert.equal(show.listing.time, '22:00');
  assert.equal(show.listing.showAt, '2026-12-03T03:00:00.000Z');
  assert.equal(show.listing.doors, '20:00');
  assert.equal(show.listing.ticketPrice, 'Free');
  assert.equal(show.listing.ticketUrl, '');
  assert.doesNotMatch(JSON.stringify(show), /45-90mins/);
});

test('uses the venue zone for an advertised local time when the booking calendar uses another zone', async () => {
  const show = await projectEvent({
    ...event, start: { dateTime: '2026-12-02T20:00:00-06:00', timeZone: 'America/Chicago' },
    description: 'Show time: 10pm\nDoors: 8pm',
  }, { ...options, resolveVenue: async () => ({ timeZone: 'America/New_York' }) });
  assert.equal(show.listing.timeZone, 'America/New_York');
  assert.equal(show.listing.showAt, '2026-12-03T03:00:00.000Z');
  assert.equal(show.listing.time, '22:00');
  assert.equal(show.listing.doors, '20:00');
});

test('venue-zone resolution distinguishes a DST fold and rejects an invalid wall time', async () => {
  const start = { dateTime: '2026-11-01T00:00:00-04:00', timeZone: 'America/New_York' };
  const before = { ...options, now: Date.parse('2026-01-01T00:00:00Z') };
  const standard = await projectEvent({ ...event, start, description: 'Show time: 1:30 AM EST' }, before);
  assert.equal(standard.issue, null);
  assert.equal(standard.listing.showAt, '2026-11-01T06:30:00.000Z');
  const daylight = await projectEvent({ ...event, start, description: 'Show time: 1:30 AM EDT' }, before);
  assert.equal(daylight.issue, null);
  assert.equal(daylight.listing.showAt, '2026-11-01T05:30:00.000Z');
  const uncertain = await projectEvent({ ...event, start, description: 'Show time: 1:30 AM' }, before);
  assert.match(uncertain.issue, /add (EDT or EST|EST or EDT) to “Show time: 1:30 AM”/);
  const nonexistent = await projectEvent({ ...event,
    start: { dateTime: '2026-03-08T00:00:00-05:00', timeZone: 'America/New_York' },
    description: 'Show time: 2:30 AM ET',
  }, before);
  assert.match(nonexistent.issue, /replace “Show time: 2:30 AM ET” with a valid local time on 2026-03-08/);
});

test('review instructions name each field and quote what needs to change', async () => {
  const show = await projectEvent({
    ...event, location: 'Room somewhere',
    description: 'Show type: Mystery\nShow time: after dinner\nDoors: early',
  }, options);
  assert.equal(show.listing.validationIssue, true);
  const lines = show.issue.split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /replace “Show type: Mystery”/);
  assert.match(lines[1], /Calendar → Location, add the missing city, country/);
  assert.match(lines[2], /replace “Show time: after dinner”/);
  assert.match(lines[3], /replace “Doors: early”/);
});

test('the direct booking Calendar watch picks up manual creates, notes edits, and deletions', async t => {
  const store = { cursor: null, channels: [], received: 0, processed: 0 };
  let changes = [];
  let version = 1;
  const rows = new Map();
  const calls = [];
  const resolved = Response.json.bind(Response);
  const deps = {
    fetch: async (url, req) => {
      calls.push(url);
      if (url.endsWith('/watch')) {
        return resolved({ ...JSON.parse(req.body), resourceId: 'resource-id' });
      }
      return resolved({ timeZone: 'America/New_York', items: changes, nextSyncToken: 'cursor' + version });
    },
    createState: async ({ artist_id, calendar_id }) => {
      assert.equal(artist_id, 'artist');
      store.calendar_id ??= calendar_id;
    },
    get: async key => {
      if (key.startsWith('calendar_publish_state')) return [structuredClone(store)];
      if (key.startsWith('google_connections')) {
        assert.equal(key, 'google_connections?artist_id=eq.artist&select=refresh_token&limit=1');
        return [{ refresh_token: 'existing-booking-grant' }];
      }
      return [...rows.values()];
    },
    patch: async (key, patch) => [Object.assign(store, patch)],
    refresh: async refreshToken => {
      assert.equal(refreshToken, 'existing-booking-grant');
      return 'google-token';
    },
    googleAccount: async token => {
      assert.equal(token, 'google-token');
      return { emailAddress: 'booking@nickrainsmusic.com' };
    },
    user: async req => req.headers['test-user'],
    cors: () => ({ 'Content-Type': 'application/json' }),
    notify: async () => {},
    rpc: async (name, body) => {
      assert.equal(body.p_artist, 'artist');
      if (name === 'calendar_publish_receive') { store.received++; return; }
      assert.equal(store.cursor, body.p_expected);
      for (const row of body.p_rows) rows.set(row.event_id, row);
      store.cursor = body.p_cursor;
      store.processed = body.p_received;
      return body.p_rows.length;
    },
  };
  const publisher = createCalendarPublisher(deps, {
    SHOW_SYNC_ARTIST_ID: 'artist', SHOW_SYNC_LIVE: 'true',
    SHOW_SYNC_URL: 'https://worker.example', SHOW_SYNC_RUNNER_TOKEN: 'runner-secret-long-enough-for-testing',
  });
  t.after(() => publisher.close());
  await publisher.start();
  assert.equal(rows.size, 0);
  const eventsUrl = 'https://www.googleapis.com/calendar/v3/calendars/booking%40nickrainsmusic.com/events';
  assert.equal(calls[0], eventsUrl + '/watch');

  async function post(path, headers) {
    const req = Readable.from([]);
    req.method = 'POST';
    req.url = path;
    req.headers = headers;
    const res = { writeHead(code) { this.code = code; }, end() {} };
    await publisher.route(req, res, path.split('?')[0]);
    return res.code;
  }

  function push(token, resourceId = 'resource-id') {
    return post('/calendar-publish/google', {
      'x-goog-channel-id': store.channels[0].id,
      'x-goog-channel-token': token,
      'x-goog-resource-id': resourceId,
    });
  }
  assert.equal(await push('wrong'), 403);
  assert.equal(await push(store.channels[0].token, 'other-artist-calendar'), 403);
  const countBeforeDenied = calls.length;
  assert.equal(await post('/calendar-publish/reconcile', { 'test-user': 'other-artist' }), 403);
  assert.equal(await post('/calendar-publish/retry?event=show1', { 'test-user': 'other-artist' }), 403);
  assert.equal(calls.length, countBeforeDenied);
  assert.equal(store.received, 0);
  version++;
  changes = [event];
  assert.equal(await push(store.channels[0].token), 204);
  await waitFor(() => store.processed === 1);
  assert.equal(rows.get(event.id).listing.ticketPrice, '$15');
  assert.ok(calls.some(url => url.startsWith(eventsUrl + '?') && url.includes('syncToken=cursor1')));
  version++;
  changes = [{ ...event, description: 'Show type: Original\nTicket price: $20' }];
  assert.equal(await push(store.channels[0].token), 204);
  await waitFor(() => store.processed === 2);
  assert.equal(rows.get(event.id).listing.ticketPrice, '$20');
  version++;
  changes = [{ ...event, colorId: '8' }];
  assert.equal(await push(store.channels[0].token), 204);
  await waitFor(() => store.processed === 3);
  assert.equal(rows.get(event.id).operation, 'ignore');
  assert.equal(rows.get(event.id).listing.exclusion, 'Gray on Calendar');
  version++;
  changes = [{ id: event.id, status: 'cancelled' }];
  assert.equal(await push(store.channels[0].token), 204);
  await waitFor(() => store.processed === 4);
  assert.equal(rows.get(event.id).operation, 'remove');
  assert.ok(calls.every(url => url === eventsUrl + '/watch' || url.startsWith(eventsUrl + '?')));

  // A full watch renewal can replay the entire Calendar deletion backlog.
  const future = { title: 'Show', venue: 'Place', city: 'Miami', date: '2090-12-02',
    time: '22:00', timeZone:'America/New_York', showAt:'2090-12-03T03:00:00Z' };
  const historical = { ...future, date:'2000-12-02', showAt:'2000-12-03T03:00:00Z' };
  const published = (id, listing) => ({ event_id:id, listing, operation:'upsert',status:'published',bandsintown_id:'1234' });
  const past = published('past', historical), seriesPast = { ...published('child', historical), series_id:'master' };
  const held = { ...published('held', null), operation:'remove',status:'review', revision:'held-revision' };
  rows.clear();
  for (const row of [past, seriesPast, held, published('cancel', future), published('lostDate', null)]) rows.set(row.event_id, row);
  changes = ['past','master','held','cancel','lostDate'].map(id => ({id,status:'cancelled'}));
  version++;
  assert.equal(await post('/calendar-publish/reconcile', { 'test-user':'artist' }), 202);
  await waitFor(() => store.cursor === 'cursor' + version);
  assert.equal(rows.get('past'), past);
  assert.equal(rows.get('child'), seriesPast);
  assert.equal(rows.get('held'), held);
  assert.deepEqual(rows.get('cancel').listing, { ...future, calendarRemoval:'cancelled' });
  assert.equal(rows.get('cancel').issue, null);
  assert.match(rows.get('lostDate').issue, /original show date/);
});

test('an artist connection for a different Google account never starts a Calendar watch', async t => {
  const messages = [];
  const calendarId = 'booking@nickrainsmusic.com';
  const publisher = createCalendarPublisher({
    createState: async () => {},
    get: async key => key.startsWith('calendar_publish_state')
      ? [{ calendar_id: calendarId, channels: [] }] : [{ refresh_token: 'different-account' }],
    refresh: async () => 'google-token',
    googleAccount: async () => ({ emailAddress: 'other-artist@example.com' }),
    fetch: async url => { messages.push(url); },
  }, { SHOW_SYNC_ARTIST_ID: 'artist', SHOW_SYNC_URL: 'https://worker.example' });
  t.after(() => publisher.close());
  const log = t.mock.method(console, 'error', () => {});
  await publisher.start();
  assert.equal(messages.length, 0);
  assert.match(log.mock.calls[0].arguments.join(' '), /connected Google account must be booking/);
});

function watchHarness(t, channels, respond) {
  const store = { channels, calendar_id: 'calendar', cursor: 'existing', received: 7, processed: 7 };
  const registrations = [];
  const deps = {
    createState: async () => {}, refresh: async () => 'access',
    get: async path => path.startsWith('calendar_publish_state') ? [structuredClone(store)] : [],
    patch: async (path, change) => {
      const query = new URLSearchParams(path.split('?')[1]);
      for (const [filter, expected] of query) {
        if (filter === 'artist_id') continue;
        const [, position, field] = /^channels->(\d+)(?:->>(id|resourceId))?$/.exec(filter);
        const entry = store.channels[position];
        const value = field ? entry?.[field] : entry;
        if (expected === 'is.null' && value != null) return [];
        if (expected === 'not.is.null' && value == null) return [];
        if (expected.startsWith('eq.') && expected.slice(3) !== value) return [];
      }
      return [Object.assign(store, structuredClone(change))];
    },
    fetch: async (url, req) => {
      if (!url.endsWith('/watch')) return Response.json({ items: [], nextSyncToken: store.cursor });
      const request = JSON.parse(req.body);
      registrations.push(request.address);
      assert.ok(store.channels.some(channel => channel.id === request.id && channel.address === request.address));
      if (respond) await respond(request);
      return Response.json({ resourceId: 'resource', expiration: request.expiration });
    },
    rpc: async (name, args) => {
      assert.equal(name, 'calendar_publish_apply');
      assert.equal(args.p_expected, store.cursor);
      assert.deepEqual(args.p_rows, []);
      return 0;
    },
  };
  function worker(origin) {
    const publisher = createCalendarPublisher(deps, { SHOW_SYNC_ARTIST_ID: 'artist', SHOW_SYNC_CALENDAR_ID: 'calendar',
      SHOW_SYNC_GOOGLE_REFRESH_TOKEN: 'grant', SHOW_SYNC_URL: origin });
    t.after(() => publisher.close());
    return publisher;
  }
  return { store, registrations, worker };
}

test('a worker moving hosts registers its Calendar webhook once, retains legacy notifications, and supports rollback', async t => {
  const path = '/calendar-publish/google';
  const old = 'https://old.example', next = 'https://new.example';
  const legacy = { id: 'legacy', token: 'old-token', resourceId: 'resource', expiration: Date.now() + 6 * 86400000 };
  const { store, registrations, worker } = watchHarness(t, [legacy]);
  for (const origin of [old, next, next, old]) {
    const publisher = worker(origin);
    await publisher.start();
    publisher.close();
  }
  assert.deepEqual(registrations, [old + path, next + path]);
  assert.deepEqual(store.channels[0], legacy);
  assert.deepEqual(store.channels.slice(1).map(channel => channel.address), registrations);
  assert.ok(store.channels.every(channel => channel.resourceId));
  assert.equal(store.received, 7);
  assert.equal(store.processed, 7);
});

test('failed callback registration keeps the previous channel and permits a retry', async t => {
  const old = { id: 'old', token: 'token', address: 'https://old.example/calendar-publish/google',
    resourceId: 'resource', expiration: Date.now() + 6 * 86400000 };
  let fail = true;
  const { store, registrations, worker } = watchHarness(t, [old], async () => {
    if (fail) throw new Error('Google rejected callback');
  });
  const errors = t.mock.method(console, 'error', () => {});
  const failed = worker('https://new.example');
  await failed.start();
  failed.close();
  assert.match(errors.mock.calls[0].arguments.join(' '), /Google rejected callback/);
  assert.deepEqual(store.channels, [old]);
  fail = false;
  await worker('https://new.example').start();
  assert.equal(store.channels.length, 2);
  assert.equal(registrations.length, 2);
});

test('concurrent workers reserve just one Calendar watch for the same target', async t => {
  const { registrations, store, worker } = watchHarness(t, []);
  t.mock.method(console, 'error', () => {});
  const a = worker('https://worker.example'), b = worker('https://worker.example');
  await Promise.all([a.start(), b.start()]);
  assert.equal(registrations.length, 1);
  assert.equal(store.channels.length, 1);
  assert.equal(store.channels[0].resourceId, 'resource');
});

test('an abandoned Calendar watch reservation expires and the worker can take over', async t => {
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const address = 'https://worker.example/calendar-publish/google';
  const abandoned = { id: 'inflight', token: 'old-token', address, expiration: now + 60000 };
  const { store, registrations, worker } = watchHarness(t, [abandoned]);
  t.mock.method(console, 'error', () => {});
  const recovering = worker('https://worker.example');
  await recovering.start();
  assert.deepEqual(registrations, []);
  assert.deepEqual(store.channels, [abandoned]);
  clock.mock.mockImplementation(() => now + 60001);
  await recovering.start();
  assert.deepEqual(registrations, [address]);
  assert.equal(store.channels.length, 1);
  assert.equal(store.channels[0].resourceId, 'resource');
});

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('The durable notification was not processed');
}

test('runner prioritizes approved current removals with a receipt and keeps pilot and sync gates', async t => {
  const calendarId = 'booking@nickrainsmusic.com';
  const token = 'runner-secret-long-enough-for-testing';
  const listing = { calendarRemoval: 'cancelled', showAt: '2090-01-01T21:00:00Z', date: '2090-01-01', time: '21:00', timeZone: 'UTC' };
  const valid = { event_id: 'valid', listing, bandsintown_id: '73822' };
  let candidates = [
    { ...valid, event_id: 'bad-receipt', bandsintown_id: 'unknown' },
    { ...valid, event_id: 'wrong-time', listing: { ...listing, time: '10:00' } },
    { ...valid, event_id: 'invalid-calendar', listing: { ...listing, validationIssue: true } },
    valid,
  ];
  let syncing = false;
  let scans = 0;
  const claims = [];
  function publisher(pilot) {
    const instance = createCalendarPublisher({
      cors: () => ({}), managed: { isSyncing: async () => syncing },
      get: async path => {
        if (path.startsWith('calendar_publish_state')) return [{ calendar_id: calendarId, received: 1, processed: 1 }];
        assert.match(path, /artist_id=eq\.artist&status=eq\.pending&operation=eq\.remove&bandsintown_id=not\.is\.null/);
        assert.match(path, /calendarRemoval=in\.\(cancelled,ineligible,absent\)/);
        scans++;
        return candidates;
      },
      rpc: async (name, body) => {
        assert.equal(name, 'calendar_publish_claim');
        assert.equal(body.p_artist, 'artist');
        claims.push(body.p_pilot_event);
        return [];
      },
    }, { SHOW_SYNC_ARTIST_ID: 'artist', SHOW_SYNC_LIVE: 'true', SHOW_SYNC_RUNNER_TOKEN: token,
      SHOW_SYNC_PILOT_EVENT_ID: pilot, SHOW_SYNC_URL: 'https://worker.example' });
    t.after(() => instance.close());
    return instance;
  }
  async function claim(instance) {
    const path = '/calendar-publish/runner/claim';
    const req = { method: 'POST', url: path, headers: { authorization: 'Bearer ' + token } };
    const res = { writeHead(code) { this.code = code; }, end() {} };
    await instance.route(req, res, path);
    return res.code;
  }
  const live = publisher();
  assert.equal(await claim(live), 200);
  candidates = candidates.slice(0, -1);
  assert.equal(await claim(live), 200);
  assert.equal(await claim(publisher('pilot-id')), 200);
  syncing = true;
  assert.equal(await claim(live), 409);
  assert.deepEqual(claims, ['valid', null, 'pilot-id']);
  assert.equal(scans, 2);
});

test('only the owner can approve the displayed removal revision with its dated receipt', async t => {
  const good = { operation:'remove',revision:'a9b92003-bbdc-4af1-833b-c8c1ce1304e2',bandsintown_id:'1234',
    listing:{calendarRemoval:'cancelled',showAt:'2090-01-01T21:00:00Z',date:'2090-01-01',time:'21:00',timeZone:'UTC'} };
  let job = good;
  const patches = [];
  const publisher = createCalendarPublisher({ user:async req=>req.headers.owner, cors:()=>({}),
    get:async path=>path.startsWith('calendar_publish_state')?[{calendar_id:'booking@nickrainsmusic.com'}]:[job],
    patch:async (path, data)=>{ patches.push({path,data}); return [data]; }
  },{SHOW_SYNC_ARTIST_ID:'artist',SHOW_SYNC_LIVE:'true',SHOW_SYNC_RUNNER_TOKEN:'runner-secret-long-enough-for-testing',SHOW_SYNC_URL:'https://worker.example'});
  t.after(()=>publisher.close());
  async function retry(revision, owner='artist', receipt) {
    const pathname = '/calendar-publish/retry';
    const req = {method:'POST',headers:{owner},url:pathname+'?event=show'+(revision?'&revision='+revision:'')+(receipt?'&receipt='+receipt:'')};
    const res = { writeHead(code) { this.code = code; }, end() {} };
    await publisher.route(req,res,pathname); return res.code;
  }
  assert.equal(await retry(good.revision,'other'),403);
  assert.equal(await retry(),409);
  assert.equal(await retry('older-revision'),409);
  for (const fields of [{listing:null},{bandsintown_id:null},{listing:{...good.listing, calendarRemoval:undefined}},
      {listing:{...good.listing,date:'2001-01-01',showAt:'2001-01-01T21:00:00Z'}}]) {
    job = {...good,...fields}; assert.equal(await retry(good.revision),409);
  }
  assert.deepEqual(patches,[]);
  job = good;
  assert.equal(await retry(good.revision,'artist','different'),409);
  assert.equal(await retry(undefined,'artist',good.bandsintown_id),409);
  assert.equal(await retry(good.revision,'artist',good.bandsintown_id),202);
  assert.match(patches[0].path,/operation=eq.remove&bandsintown_id=eq.1234/);
  assert.equal(patches[0].data.status,'pending'); assert.ok(patches[0].path.includes('revision=eq.'+good.revision));
  job = {...good, operation:'upsert'};
  assert.equal(await retry(good.revision),409);
  assert.equal(await retry(good.revision,'artist',good.bandsintown_id),409);
  assert.equal(await retry(),202);
});
