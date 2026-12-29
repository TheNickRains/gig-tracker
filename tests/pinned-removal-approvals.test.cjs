const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { app, cut, flush } = require('./helpers.cjs');

const owner = 'owner';
const revision = '6714a8b1-34d4-4894-bd6e-16cd773e029f';
const newer = '15ba17da-c4e1-410b-9b91-6d5dd1927d6a';
function show(id, changes = {}) {
  return {
    artist_id: owner, event_id:'calendar-' + id, revision, operation:'remove', status:'review', bandsintown_id:id,
    listing:{venue:'Test room', date:'2099-01-02', time:'17:00', showAt:'2099-01-02T22:00:00Z',
      timeZone:'America/New_York', calendarRemoval:'cancelled'},
    ...changes,
  };
}

function fixture(ids = ['100','200'], rows = ids.map(id => show(id))) {
  const payload = ids.map(id => id + '.' + revision).join(',');
  const state = {mode:'live', status:200, rows, session:{access_token:'test-only',user:{id:owner}}};
  const reads = [], retries = [], nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, {hidden:false, disabled:false, innerHTML:'', textContent:''});
    return nodes.get(id);
  }
  const sb = {
    auth:{getSession:async () => ({data:{session:state.session}})},
    from(table) {
      assert.equal(table,'calendar_publish_shows');
      const q = {
        select(fields, opts) { assert.equal(opts.count,'exact'); return q; },
        eq(key, value) { assert.equal(key,'artist_id'); q.artist=value; return q; },
        in(key, values) {
          assert.equal(key,'bandsintown_id');
          const ids = [...values];
          reads.push({artist:q.artist,ids});
          const data = state.rows.filter(row => row.artist_id === q.artist && ids.includes(row.bandsintown_id));
          return Promise.resolve({data:structuredClone(data), count:Object.hasOwn(state,'total') ? state.total : data.length});
        },
      };
      return q;
    },
  };
  const response = (status, data = {}) => ({ok:status>=200 && status<300,status,json:async () => data});
  function queue(row) { row.status='pending'; row.revision=newer; return response(202); }
  const ctx = vm.createContext({
    ME:owner, WORKER_URL:'https://worker.example', URLSearchParams, location:{hash:'#calendar/removals/'+payload}, sb,
    document:{getElementById:el},
    fetch:async (url, options) => {
      const request = new URL(url);
      assert.equal(request.origin,'https://worker.example');
      assert.equal(options.method,'POST');
      assert.equal(options.headers.Authorization,'Bearer test-only');
      if (request.pathname === '/calendar-publish/status') return response(state.status,{mode:state.mode});
      assert.equal(request.pathname,'/calendar-publish/retry');
      const params = Object.fromEntries(request.searchParams);
      retries.push(params);
      const row = state.rows.find(item => item.event_id===params.event && item.bandsintown_id===params.receipt &&
        item.artist_id===owner && item.status==='review' && item.operation==='remove' && item.revision===params.revision);
      if (!row) return response(409);
      return state.onRetry ? state.onRetry(row,queue,response) : queue(row);
    },
  });
  vm.runInContext(cut(app,'function esc(s){','function daysAgo(') +
    cut(app,'// Pinned Bandsintown removals','// End pinned Bandsintown removals'),ctx);
  return {ctx, state, payload, reads, retries, el, open:() => ctx.openRemovalBookmark(payload), approve:() => ctx.approvePinnedRemovals()};
}

test('bookmark accepts only unique public IDs paired with pinned revisions', () => {
  const {ctx,payload} = fixture();
  const parse = input => ctx.parseRemovalBookmark(input);
  assert.deepEqual(Array.from(parse(payload), pin => [pin.id,pin.revision]),[['100',revision],['200',revision]]);
  const max = Array.from({length:75},(_,i)=>(i+1)+'.'+revision).join(',');
  assert.equal(parse(max).length,75);
  for (const bad of ['',payload+',',payload+',100.'+newer,'100', '100.invalid', '00.'+revision,
    '100.'+revision+'?secret=invalid', '#calendar/removals/'+payload, 'test.'+revision, max+',76.'+revision]) {
    assert.equal(parse(bad),null);
  }
});

test('only uniquely identified future live removals are eligible', () => {
  const {ctx} = fixture();
  const pin={id:'100',revision}, row=show('100');
  const kind=(rows, mode='live')=>ctx.classifyRemovalPin(pin,rows,mode).kind;
  assert.equal(kind([row]),'ready');
  for(const mode of ['pilot','preview',undefined]) {
    if(mode===undefined) assert.notEqual(ctx.classifyRemovalPin(pin,[row],mode).kind,'ready');
    else assert.notEqual(kind([row],mode),'ready');
  }
  assert.equal(kind([show('100',{status:'pending',revision:newer})]),'queued');
  assert.equal(kind([show('100',{status:'working',revision:newer})]),'queued');
  assert.equal(kind([show('100',{status:'removed',revision:newer})]),'removed');
  assert.equal(kind([show('100',{revision:newer})]),'stale');
  // A completed remove normally clears bandsintown_id. Without a matching receipt
  // the bookmark cannot identify that row as the linked event.
  assert.equal(kind([show('100',{status:'removed',bandsintown_id:null})]),'stale');
  assert.equal(kind([show('101',{status:'removed'})]),'stale');
  assert.equal(kind([]),'stale');
  assert.equal(kind([row,show('100',{event_id:'duplicate'})]),'stale');
  assert.equal(kind([show('100',{operation:'upsert',status:'pending'})]),'stale');
  for(const patch of [{time:'16:00'},{date:'2099-01-03'},{timeZone:'Bad/Zone'},
    {showAt:'2001-01-02T22:00:00Z',date:'2001-01-02'},{validationIssue:true},{calendarRemoval:null}]) {
    assert.notEqual(kind([show('100',{listing:{...row.listing,...patch}})]),'ready');
  }
});

test('opening displays the owner’s pinned rows without queuing, and approval skips queued or stale rows',async () => {
  const target=show('100');
  target.listing.venue='<img src=x onerror=oops>';
  const h=fixture(['100','200','300','400'],[target,show('200',{status:'pending',revision:newer}),
    show('300',{revision:newer}),show('400',{artist_id:'different-owner'}),show('500')]);
  await h.open();
  assert.equal(h.retries.length,0);
  assert.ok(h.reads.length);
  for (const query of h.reads) assert.deepEqual(query,{artist:owner,ids:['100','200','300','400']});
  assert.match(h.el('removal-counts').textContent,/already queued.*1/i);
  assert.match(h.el('removal-counts').textContent,/changed.*2/i);
  assert.doesNotMatch(h.el('removal-list').innerHTML,/<img/i);
  await Promise.all([h.approve(),h.approve()]);
  assert.deepEqual(h.retries,[{event:'calendar-100',revision,receipt:'100'}]);
  assert.equal(h.el('removal-approve').disabled,true);
  await h.approve();
  assert.equal(h.retries.length,1);
});

test('sign-in, RLS results, complete reads and publishing mode are required before approval', async () => {
  const cases=[{session:null},{session:{access_token:'test-only',user:{id:'other'}}},{status:403},{total:10},{total:null},{mode:'preview'},{mode:'pilot'}];
  for (const patch of cases) {
    const h=fixture();
    Object.assign(h.state,patch);
    await h.open(); await h.approve();
    assert.equal(h.el('removal-approve').disabled,true);
    assert.equal(h.retries.length,0);
  }
});

test('an owner click re-reads eligibility and never sends a different revision or newly eligible row', async () => {
  const h=fixture(['100','200','300'],[show('100'),show('200',{revision:newer}),show('300')]);
  await h.open();
  h.state.rows[0].revision=newer;
  h.state.rows[1].revision=revision;
  await h.approve();
  assert.deepEqual(h.retries.map(r=>r.receipt),['300']);
});

test('stale, interrupted and already accepted requests are reconciled before an explicit retry',async () => {
  const h=fixture(['100','200','300','400']);
  h.state.onRetry=async (row,queue,response)=>{
    if(row.bandsintown_id==='100'){row.revision=newer;return response(409);}
    if(row.bandsintown_id==='300'){queue(row);throw Error('lost acknowledgement');}
    return queue(row);
  };
  await h.open(); await h.approve();
  assert.deepEqual(h.retries.map(r=>r.receipt),['100','200','300']);
  assert.match(h.el('removal-feedback').textContent,/interrupted/i);
  assert.equal(h.el('removal-approve').disabled,false);
  delete h.state.onRetry;
  await h.approve();
  assert.deepEqual(h.retries.map(r=>r.receipt),['100','200','300','400']);
  assert.equal(h.el('removal-approve').disabled,true);
});

test('an unexpected HTTP success is not treated as a queued removal',async () => {
  const h=fixture();
  h.state.onRetry=async (_row,_queue,response)=>response(200);
  await h.open(); await h.approve();
  assert.deepEqual(h.retries.map(r=>r.receipt),['100']);
  assert.match(h.el('removal-feedback').textContent,/0 queued/i);
  assert.equal(h.el('removal-approve').disabled,false);
});

test('navigating away stops the remaining queued requests',async () => {
  const h=fixture();
  h.state.onRetry=async (row,queue)=>{
    h.ctx.location.hash='#calendar';
    h.ctx.closeRemovalBookmark();
    return queue(row);
  };
  await h.open(); await h.approve();
  assert.deepEqual(h.retries.map(r=>r.receipt),['100']);
  assert.equal(h.el('removal-bookmark').hidden,true);
});

test('the normal calendar route and bookmarked calendar both navigate without side effects',async () => {
  const h=fixture();
  const visits=[];
  h.ctx.currentScreen='home';
  h.ctx.go=screen=>{visits.push(screen); h.ctx.currentScreen=screen;};
  vm.runInContext(cut(app,'function applyRoute(){','function retryPendingRoute()'),h.ctx);
  h.ctx.location.hash='#calendar';
  h.ctx.applyRoute(); await flush();
  assert.deepEqual(visits,['calendar']);
  assert.equal(h.reads.length,0);
  h.ctx.location.hash='#calendar/removals/'+h.payload;
  h.ctx.applyRoute(); await flush();
  assert.equal(h.el('removal-bookmark').hidden,false);
  assert.equal(h.reads.length,1);
  h.ctx.applyRoute(); await flush();
  assert.equal(h.reads.length,1);
  h.ctx.location.hash='#calendar';
  h.ctx.applyRoute();
  assert.equal(h.el('removal-bookmark').hidden,true);
  assert.equal(h.ctx.currentScreen,'calendar');
  assert.equal(h.retries.length,0);
});
