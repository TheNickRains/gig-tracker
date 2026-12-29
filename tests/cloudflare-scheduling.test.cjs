const assert = require('node:assert/strict');
const test = require('node:test');
const { createCalendarPublisher } = require('../worker/calendar-publish');
const { createMailProcessor } = require('../worker/reliable-mail');
const { edgeSiteFetch } = require('../worker/safe-site-fetch');

test('a failed full cloud reconciliation leaves the watch due and retries the same cursor', async () => {
  const state = { calendar_id: 'booking@nickrainsmusic.com', cursor: 'previous', received: 3, processed: 2, channels: [] };
  const seen = [];
  let rejectApply = true;
  const sync = createCalendarPublisher({
    managed: {}, async createState() {}, async refresh() { return 'google-token'; },
    async get(path) { return path.startsWith('calendar_publish_state?') ? [state] : []; },
    async patch(path, value) { if (value.channels) state.channels = value.channels; return [state]; },
    async fetch(url) {
      if (new URL(url).pathname.endsWith('/watch')) { seen.push('watch'); return Response.json({ resourceId:'resource', expiration:Date.now() + 7 * 86400000 }); }
      seen.push('read');
      return Response.json({ items:[], nextSyncToken:'next' });
    },
    async rpc(_name, params) {
      seen.push('apply'); assert.equal(params.p_expected, 'previous');
      if (rejectApply) throw Error('temporary database failure');
      state.cursor = params.p_cursor; state.processed = state.received; return 0;
    },
  }, { SHOW_SYNC_ARTIST_ID:'artist', SHOW_SYNC_URL:'https://incoming.example.com', SHOW_SYNC_GOOGLE_REFRESH_TOKEN:'test' });
  await assert.rejects(sync.scheduled(), /temporary database failure/);
  assert.deepEqual(seen, ['read','apply']);
  assert.equal(state.cursor, 'previous');
  rejectApply = false;
  await sync.scheduled();
  assert.deepEqual(seen, ['read','apply','read','apply','watch']);
  assert.equal(state.cursor, 'next');
  assert.equal(state.channels[0].address, 'https://incoming.example.com/calendar-publish/google');
});

test('the mail cutover lower bound applies to dispatch while reconciliation still checks receipts', async () => {
  const queries = [];
  const mail = createMailProcessor({ async get(path) { queries.push(path); return []; } });
  await mail.process('2026-12-29T11:30:00.000Z');
  const due = new URL('https://supabase.example/' + queries.find(path => path.includes('status=eq.scheduled')));
  assert.ok(due.searchParams.getAll('send_at').includes('gte.2026-12-29T11:30:00.000Z'));
  assert.ok(due.searchParams.getAll('send_at').some(value => value.startsWith('lte.')));
  assert.ok(queries.some(path => path.includes('status.eq.sending')));
  assert.ok(queries.some(path => path.includes('activity_recorded=eq.false')));
});

test('Worker intake reads public text and validates where each redirect goes', async () => {
  const resolve = { async resolve4(host) { return host === 'venue.example' ? ['93.184.216.34'] : ['127.0.0.1']; }, async resolve6() { return []; } };
  const destinations = [];
  const request = async (url, options) => {
    destinations.push(url.host);
    assert.equal(options.redirect, 'manual');
    return url.pathname === '/original'
      ? Response.redirect('https://destination.example/result')
      : new Response('Venue page', { headers: { 'Content-Type':'text/html' } });
  };
  assert.equal(await edgeSiteFetch('https://venue.example', { resolve, request }), 'Venue page');
  await assert.rejects(edgeSiteFetch('https://venue.example/original', { resolve, request }), /public server/);
  assert.deepEqual(destinations, ['venue.example','venue.example']);
});

const { mailboxStep } = require('../worker/cloudflare-mail');
function checkpointStore() {
  const store = new Map();
  return {
    async get(key) { return structuredClone(store.get(key)); },
    async put(key, value) { store.set(key, structuredClone(value)); },
    async delete(key) { store.delete(key); },
  };
}

test('managed Gmail checkpoints a partial history record without advancing the source cursor', async () => {
  const storage = checkpointStore();
  const applied = [];
  const api = {
    async historyPage() { return { historyId:'105', history:[{id:'104',messagesAdded:[1,2,3,4].map(id => ({message:{id:String(id)}}))}],nextPageToken:'further' }; },
    async contacts() { return {}; },
    async readHistoryMessage(_artist,_token,_email,_contacts,id) { applied.push(id); },
  };
  const step = () => mailboxStep(api, storage, 'artist', {history_id:'100'}, 'token', 'owner@example.com');
  assert.deepEqual(await step(), {more:true});
  assert.deepEqual(applied, ['1','2','3']);
  const final = await step();
  assert.equal(final.next,'104');
  assert.equal(final.more,true);
  assert.deepEqual(applied, ['1','2','3','4']);
});

test('an expired Gmail history token resumes contact and inbox pages before committing the captured watermark', async () => {
  const storage = checkpointStore(), seen = [];
  let fail = true, profiles = 0;
  const api = {
    async historyPage() { throw Object.assign(Error('expired'),{status:404}); },
    async contacts() { return { 'buyer@example.com': {id:'deal'} }; },
    async profile() { profiles++; return {emailAddress:'owner@example.com', historyId:'new-watermark'}; },
    async ingest(_artist, _token, _entry, slice) {
      if (slice.pageToken === 'p2' && fail) throw Error('temporary');
      seen.push('contact:' + (slice.pageToken || 'p1'));
      return {pageToken:slice.pageToken ? null : 'p2'};
    },
    async logged() { return []; },
    async searchPage(_token,_q,cursor) { return { messages:[{id:cursor ? 'm2' : 'm1'}], nextPageToken:cursor ? null : 'p2' }; },
    async readInboxMessage(_artist,_token,_email,_contacts,id) { seen.push('inbox:' + id); },
  };
  const step = () => mailboxStep(api, storage, 'artist', {history_id:'expired'}, 'token', 'owner@example.com');
  assert.deepEqual(await step(), {more:true});
  await assert.rejects(step(), /temporary/);
  fail = false;
  assert.deepEqual(await step(), {more:true});
  assert.deepEqual(await step(), {more:true});
  const complete = await step();
  assert.equal(complete.next, 'new-watermark');
  assert.equal(complete.more, true);
  assert.ok(Number.isFinite(Date.parse(complete.syncedAt)));
  assert.deepEqual(seen, ['contact:p1','contact:p2','inbox:m1','inbox:m2']);
  assert.equal(profiles, 1);
});
