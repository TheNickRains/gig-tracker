const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

process.env.SUPABASE_URL = 'https://db.example.invalid';
process.env.SUPABASE_SERVICE_KEY = 'test-only';
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-only';
const runtime = require('../worker/index.js');

const artist = 'test-artist';
const eventId = '00000000000040008000000000000001';
const baseEvent = {
  id: '00000000-0000-4000-8000-000000000001', status: 'booked',
  gig_date: new Date(Date.now() + 14 * 86400000).toISOString(),
  gig_date_dirty: false, google_event_id: null, venue: { name: 'Test Room' },
};
const eventsPath = '/calendar/v3/calendars/primary/events';
const date = baseEvent.gig_date.slice(0,10);
const response = (status, body) => body === undefined ? new Response(null,{status}) : Response.json(body, {status});

function calendar(t, options = {}) {
  const calls = [], provider = [], writes = [], unexpected = [];
  const entries = structuredClone(options.entries || []);
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null;
    const call = { url, method, headers: new Headers(init.headers), body };
    calls.push(call);
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') return Response.json({access_token:'test-access'});
    if (url.hostname === 'www.googleapis.com') {
      provider.push(call);
      if (url.pathname === eventsPath && method === 'GET') {
        if (options.list) return options.list(url.searchParams);
        return Response.json({timeZone:'UTC',items:[]});
      }
      if (options.event) return options.event(call);
    }
    if (url.hostname === 'db.example.invalid') {
      switch (method + ' ' + url.pathname) {
        case 'GET /auth/v1/user': return Response.json({id:artist});
        case 'GET /rest/v1/google_connections': return Response.json([{artist_id:artist,refresh_token:'test-refresh'}]);
        case 'POST /rest/v1/rpc/replace_calendar_busy': return new Response(null,{status:204});
        case 'PATCH /rest/v1/artists': return Response.json([]);
        case 'GET /rest/v1/pipeline_entries': return Response.json(entries);
        case 'PATCH /rest/v1/pipeline_entries': {
          writes.push(call);
          const e = entries.find(row => 'eq.' + row.id === url.searchParams.get('id'));
          assert.equal(url.searchParams.get('gig_date'), 'eq.' + e.gig_date);
          assert.equal(url.searchParams.get('gig_date_dirty'), 'eq.' + e.gig_date_dirty);
          assert.equal(url.searchParams.get('google_event_id'), e.google_event_id ? 'eq.' + e.google_event_id : 'is.null');
          Object.assign(e, body);
          return Response.json([e]);
        }
      }
    }
    unexpected.push(method + ' ' + url.pathname);
    throw new Error('Unexpected fixture request');
  });
  t.after(() => { assert.deepEqual(unexpected, []); runtime.setPlatform(undefined); });
  return { calls, provider, writes, entries };
}

test('calendar-only poll reads all Google pages and only writes derived busy days', async t => {
  t.mock.method(console, 'log', () => {});
  const fx = calendar(t, { list(params) {
    return Response.json(params.has('pageToken') ? {timeZone:'UTC',items:[
      { id:'appointment', start:{dateTime:date+'T17:00:00Z'}, end:{dateTime:date+'T18:00:00Z'} },
      { id:'free', transparency:'transparent', start:{date} },
    ]} : {timeZone:'UTC',items:[],nextPageToken:'next'});
  }});
  const previous = process.env.INBOX_SYNC_ENABLED;
  process.env.INBOX_SYNC_ENABLED = 'false';
  t.after(() => { if (previous == null) delete process.env.INBOX_SYNC_ENABLED; else process.env.INBOX_SYNC_ENABLED = previous; });
  runtime.setPlatform({pollConnection:(id,kind) => runtime.pollArtistTask(id,kind)});
  await runtime.tick();
  assert.deepEqual(fx.provider.map(r => [r.method,r.url.pathname]), [['GET',eventsPath],['GET',eventsPath]]);
  const writes = fx.calls.filter(r => r.method !== 'GET' && r.url.hostname === 'db.example.invalid');
  assert.deepEqual(writes.map(r => r.url.pathname), ['/rest/v1/rpc/replace_calendar_busy']);
  assert.deepEqual(writes[0].body.p_rows,[{event_id:'appointment',day:date}]);
  assert.equal(writes[0].body.p_artist,artist);
});

test('an incomplete availability read leaves the existing busy window intact', async t => {
  const fx = calendar(t, {list(params) {
    return params.has('pageToken') ? response(503) : Response.json({items:[],nextPageToken:'next'});
  }});
  await assert.rejects(runtime.pollArtistTask(artist,'availability'), /Calendar list failed: 503/);
  assert.ok(fx.calls.every(r => r.url.hostname !== 'db.example.invalid' || r.method === 'GET'));
});

test('inbox-enabled poll keeps full calendar and outbound processing on its offset run', async t => {
  calendar(t);
  const previous = process.env.INBOX_SYNC_ENABLED, kinds = [];
  process.env.INBOX_SYNC_ENABLED = 'true';
  t.after(() => { if (previous == null) delete process.env.INBOX_SYNC_ENABLED; else process.env.INBOX_SYNC_ENABLED = previous; });
  runtime.setPlatform({async pollConnection(id,kind) { assert.equal(id,artist); kinds.push(kind); }, async runOutbound() {kinds.push('outbound');}});
  await runtime.tick();
  assert.deepEqual(kinds.sort(), ['calendar','fallback','inbox','outbound','tone']);
});

test('the independent ten-minute triggers dispatch their jobs and paused cutover ignores both', async () => {
  const config = fs.readFileSync(require.resolve('../deploy/cloudflare/cloudflare.config.ts'),'utf8');
  const configBlock = config.slice(config.indexOf('    triggers:'),config.indexOf('    exports:'));
  const readTriggers = mode => vm.runInNewContext('({' + configBlock + '})',{mode,triggers:{scheduled:({schedule})=>schedule}}).triggers;
  const source = fs.readFileSync(require.resolve('../worker/cloudflare.mjs'),'utf8');
  const handler = source.slice(source.indexOf('export default {') + 'export default '.length).trim().replace(/;$/,'');
  const seen = [], env = {SHOW_SYNC_LIVE:'true', SCHEDULES_PAUSED:'false'};
  const dispatch = vm.runInNewContext('(' + handler + ')',{env,http:{fetch() {}},runtime:{configured:true},
    scheduler:() => ({async poll(){seen.push('poll');},async syncShows(){seen.push('shows');}}),
    browser:() => ({async drain(){seen.push('publish');}}),
  });
  const both = ['*/10 * * * *','5-59/10 * * * *'];
  assert.deepEqual(Array.from(readTriggers('calendar-only')),both);
  assert.deepEqual(Array.from(readTriggers('inbox-enabled')),both);
  assert.deepEqual(Array.from(readTriggers('cutover')),[]);
  for (const cron of both) await dispatch.scheduled({cron});
  assert.deepEqual(seen,['shows','publish','poll']);
  seen.length = 0; env.SCHEDULES_PAUSED='true';
  for (const cron of both) await dispatch.scheduled({cron});
  assert.deepEqual(seen,[]);
});

for (const [name, remote] of [
  ['cancelled', () => Response.json({id:eventId,status:'cancelled'})],
  ['gone', () => response(410)],
]) {
  test('a ' + name + ' deterministic event stays deleted across complete synchronizations', async t => {
    const fx = calendar(t,{entries:[{...baseEvent, gig_date_dirty:true}],event({method}) {
      return method === 'POST' ? response(409) : remote();
    }});
    await runtime.pollArtistTask(artist,'calendar');
    await runtime.pollArtistTask(artist,'calendar');
    assert.deepEqual(fx.writes.map(r => r.body),[{google_event_id:eventId,gig_date_dirty:false}]);
    assert.deepEqual(fx.provider.filter(r => r.url.pathname !== eventsPath || r.method !== 'GET').map(r=>r.method), ['POST','GET']);
  });
}

test('a previous insert receipt recovers an active event without inventing an edit', async t => {
  const fx = calendar(t,{entries:[baseEvent],event({method}) {
    return method === 'POST' ? response(409) : Response.json({id:eventId,status:'confirmed',etag:'"v1"'});
  }});
  await runtime.pollArtistTask(artist,'calendar');
  await runtime.pollArtistTask(artist,'calendar');
  assert.deepEqual(fx.writes.map(r => r.body),[{google_event_id:eventId,gig_date_dirty:false}]);
  assert.equal(fx.provider.filter(r=>r.method==='PATCH').length,0);
});

test('the manual app poke also honors a Google cancellation', async t => {
  t.mock.method(console, 'log', () => {});
  const fx = calendar(t,{entries:[{...baseEvent,gig_date_dirty:true}],event({method}) {
    return method === 'POST' ? response(409) : Response.json({id:eventId,status:'cancelled'});
  }});
  const finished = new Promise((resolve, reject) => {
    runtime.setPlatform({waitUntil(work) { work.then(resolve,reject); }});
  });
  const previousInbox = process.env.INBOX_SYNC_ENABLED, previousMail = process.env.MAIL_SEND_FROM;
  process.env.INBOX_SYNC_ENABLED = 'false';
  process.env.MAIL_SEND_FROM = 'disabled';
  t.after(() => {
    if (previousInbox == null) delete process.env.INBOX_SYNC_ENABLED; else process.env.INBOX_SYNC_ENABLED = previousInbox;
    if (previousMail == null) delete process.env.MAIL_SEND_FROM; else process.env.MAIL_SEND_FROM = previousMail;
  });
  let status;
  runtime.workerServer.emit('request',{method:'POST',url:'/poke',headers:{authorization:'Bearer test-session'}},
    {writeHead(code){status=code;},end(){}});
  await finished;
  assert.equal(status,202);
  assert.deepEqual(fx.writes.map(r=>r.body),[{google_event_id:eventId,gig_date_dirty:false}]);
  assert.equal(fx.provider.filter(r=>r.method==='PATCH').length,0);
});

test('an intentional app edit survives a duplicate insert and updates the existing live event', async t => {
  const fx = calendar(t,{entries:[{...baseEvent,gig_date_dirty:true}],event({method}) {
    if(method==='POST') return response(409);
    return Response.json({id:eventId,status:'confirmed',etag:'"v1"'});
  }});
  await runtime.pollArtistTask(artist,'calendar');
  await runtime.pollArtistTask(artist,'calendar');
  assert.deepEqual(fx.writes.map(r=>r.body),[{google_event_id:eventId,gig_date_dirty:true},{gig_date_dirty:false}]);
  const edits = fx.provider.filter(r=>r.method==='PATCH');
  assert.equal(edits.length,1);
  assert.equal(edits[0].headers.get('If-Match'),'"v1"');
  assert.equal(edits[0].body.start.dateTime,baseEvent.gig_date);
});

test('cancellation during a linked edit prevents the stale write and preserves the Google cancellation on retry', async t => {
  let cancelled=false;
  const fx = calendar(t,{entries:[{...baseEvent,google_event_id:eventId,gig_date_dirty:true}],event({method}) {
    if(method==='PATCH') { cancelled=true; return response(412); }
    return Response.json({id:eventId,status:cancelled?'cancelled':'confirmed',etag:'"v1"'});
  }});
  await runtime.pollArtistTask(artist,'calendar');
  assert.deepEqual(fx.writes,[]);
  await runtime.pollArtistTask(artist,'calendar');
  assert.deepEqual(fx.writes.map(r=>r.body),[{gig_date_dirty:false}]);
  assert.equal(fx.provider.filter(r=>r.method==='PATCH').length,1);
});

test('a failed conflict lookup leaves the first booking untouched and another booking can be created', async t => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const second={...baseEvent,id:'00000000-0000-4000-8000-000000000002'};
  const fx=calendar(t,{entries:[baseEvent,second],event({method,body}) {
    if (method==='GET') return response(404);
    return body.id===eventId?response(409):Response.json({id:body.id});
  }});
  await runtime.pollArtistTask(artist,'calendar');
  assert.deepEqual(fx.writes.map(r=>r.body),[{google_event_id:second.id.replace(/-/g,''),gig_date_dirty:false}]);
});
