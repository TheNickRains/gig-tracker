const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {app}=require('./helpers.cjs');
const {createDraftStore}=require('../app/draft-store');
function appHarness(){
 const elements=new Map(),storage=new Map();
 function el(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',value:'',style:{},dataset:{},classList:{add(){},remove(){},toggle(){},contains(){return false;}},setAttribute(){},removeAttribute(name){delete this[name];},querySelector(){return null;},querySelectorAll(){return [];}});return elements.get(id);}
 const sb={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}},from(){const q=new Proxy({then(resolve){return Promise.resolve({data:[]}).then(resolve);}},{get(o,k){return k in o?o[k]:()=>q;}});return q;}};
 const c=vm.createContext({console,URL,URLSearchParams,Date,crypto:require('node:crypto'),createDraftStore,
  GIG_CONFIG:{SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'fake'},supabase:{createClient:()=>sb},
  document:{getElementById:el,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},documentElement:el('root')},
  localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},sessionStorage:{getItem:()=>null},
  location:{hash:'#home',origin:'https://example.invalid'},navigator:{},setTimeout:()=>1,clearTimeout(){},setInterval(){},addEventListener(){},scrollTo(){},innerWidth:1000
 });c.window=c;
 for(const m of app.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))vm.runInContext(m[1],c);
 c.ME='artist';c.initDrafts();c.pipeline=[{id:c.dealHandle('A'),uuid:'A',venue:'Room <img src=x onerror="oops()">',vtype:'Bar',city:'Austin',state:'TX',pay:'$150',s:'lead',t:'soft',contact:'Booker',email:'a@example.com',activity:[],contactsAll:[],dealVenues:[]}];
 return {c,el};
}
test('full app renders drafts and every outbox state without runtime errors',()=>{const {c,el}=appHarness();c.openDetail(0);assert.match(el('detail-container').innerHTML,/updateDraft/);assert.match(el('detail-container').innerHTML,/data-recipient="a@example.com"/);assert.ok(!el('detail-container').innerHTML.includes('<img src=x'));
 for(const status of ['scheduled','ready','sending','uncertain','failed','canceled']){c.pipeline[0].sched={id:'m',status,body:'Full saved text',subject:'Saved subject',to_email:'old@example.com',send_at:new Date().toISOString(),rfc_message_id:'id@example.com'};c.openDetail(0);const html=el('detail-container').innerHTML;assert.ok(html.includes('Full saved text'),status);assert.ok(html.includes('old@example.com'),status);if(['sending','uncertain'].includes(status))assert.ok(!html.includes('onclick="editSched'),status);}
 c.pipeline[0].s='dead';c.openDetail(0);assert.ok(el('detail-container').innerHTML.includes('Full saved text'));
});
test('home surfaces failed mail and archived venue detail remains reachable',()=>{const {c,el}=appHarness();c.pipeline[0].sched={status:'failed',cancel_reason:'Reconnect Gmail'};c.actsReady=true;c.schedReady=true;c.renderHome();assert.match(el('war-needs').innerHTML,/Email was not sent/);assert.match(el('war-needs').innerHTML,/Reconnect Gmail/);
 c.venues=[{id:'venue',name:'Archived room',city:'Austin',state:'TX',archived:true}];c.openVenueDetail('venue');assert.match(el('venue-container').innerHTML,/Restore archived venue/);
});

test('publishing preview shows venue-local time, destination, and a safe Calendar link', () => {
 const { c } = appHarness();
 const row = c.publishingRow({
  status:'review', issue:'Check the advertised time', listing:{ title:'Kill Your Idol', type:'original',
   date:'2026-12-02', time:'20:00', venue:'Example venue', city:'Key West', region:'FL', validationIssue:true },
  calendar_link:'https://www.google.com/calendar/event?eid=example'
 });
 assert.match(row,/Dec 2, 2026 · 8:00 PM · Example venue · Key West, FL/);
 assert.match(row,/Bandsintown \+ Live site/);
 assert.match(row,/Check the advertised time/);
 assert.match(row,/Fix in Calendar/);
 assert.doesNotMatch(row,/Retry Bandsintown/);
 const off = c.publishingRow({ status:'ignored', listing:{ title:'Geiger Key', exclusion:'Gray on Calendar' } });
 assert.match(off,/Gray on Calendar/);
 assert.doesNotMatch(off,/Bandsintown/);
});

test('publishing preview labels doors and advertised show time separately', () => {
 const { c } = appHarness();
 const row = c.publishingRow({ status:'preview', listing:{
  title:'Kill Your Idol', type:'original', date:'2026-12-02', time:'22:00', doors:'20:00',
  showAt:'2026-12-03T03:00:00.000Z', timeZone:'America/New_York', ticketPrice:'Free',
 } });
 assert.match(row,/Show 10:00 PM EST/);
 assert.match(row,/Doors 8:00 PM · Free/);
});

test('a held removal names the action and binds approval to the displayed revision', () => {
 const { c } = appHarness();
 const row = { event_id:'show-9', revision:'shown-revision', operation:'remove', status:'review', bandsintown_id:'123',
  listing:{ title:'The Reserve', calendarRemoval:'cancelled', date:'2099-01-01', time:'19:00',
   timeZone:'America/New_York', showAt:'2099-01-02T00:00:00Z' } };
 assert.match(c.publishingRow(row,'live'), /data-removal-revision="shown-revision"[^>]*>Approve Bandsintown removal/);
 assert.doesNotMatch(c.publishingRow({...row,listing:null},'live'), /Approve Bandsintown removal|Retry Bandsintown/);
 assert.doesNotMatch(c.publishingRow({...row,bandsintown_id:null},'live'), /Approve Bandsintown removal/);
});

test('the preview supplies a one-show trial ID and keeps fixes on flagged rows', () => {
 const { c } = appHarness();
 const ready = c.publishingRow({ event_id:'show-42', status:'preview', listing:{ title:'The Reserve' } }, 'preview');
 assert.match(ready,/Ready to publish/);
 assert.match(ready,/data-publishing-event="show-42".*Copy trial ID/);
 const flagged = c.publishingRow({ event_id:'show-43', status:'review',
  calendar_link:'https://www.google.com/calendar/event?eid=example',
  issue:'Replace Show time: <evening>\nAdd the address in Calendar → Location.',
  listing:{ title:'The Reserve', validationIssue:true },
 }, 'preview');
 assert.match(flagged, /<li>Replace Show time: &lt;evening&gt;<\/li><li>Add the address/);
 assert.match(flagged, /Fix in Calendar/);
 assert.doesNotMatch(flagged, /Copy trial ID|Retry Bandsintown/);
});

function draftHarness() {
  const { c, el } = appHarness();
  const calls = [], messages = [];
  c.sb.auth.getSession = async () => ({ data: { session: { access_token:'fixture' } } });
  c.showToast = msg => messages.push(msg);
  c.fetch = async (_url, req) => {
    calls.push(JSON.parse(req.body));
    return {ok:true, json: async () => ({ draft:'Suggested wording' })};
  };
  return { c, el, calls, messages };
}

test('the booking composer revises the visible text with or without a template, targeting email or an explicit DM', async () => {
  const { c, el, calls } = draftHarness();
  c.pipeline[0].email = '';
  c.openDetail(0);
  assert.match(el('detail-container').innerHTML, /onclick="aiDraft\(0,'email'\)"[^>]*>.*?Draft with AI/);
  await c.aiDraft(0);
  assert.equal(calls[0].channel,'email'); assert.equal(calls[0].mode,'draft'); assert.equal(calls[0].template_text,null);
  assert.equal(el('draft-action-0').textContent,'Revise with AI');
  await c.aiDraft(0);
  assert.equal(calls[1].mode,'enhance'); assert.equal(calls[1].template_text,'Suggested wording');
  const typed = '  Dear booker,\nHere is the text I need revised.  ';
  el('tpl-body-0').value = typed;
  c.updateDraft('A','body',typed);
  c.updateDraft('A','angle','Keep the date.');
  await c.aiDraft(0, 'email');
  assert.equal(calls[2].template_text,typed); assert.equal(calls[2].template_kind,null); assert.equal(calls[2].angle,'Keep the date.');
  c.activeTpl[0] = 'intro';
  el('tpl-body-0').value='My edited template';
  await c.aiDraft(0,'dm');
  assert.equal(calls[3].channel,'dm'); assert.equal(calls[3].template_kind,'intro'); assert.equal(calls[3].template_text,'My edited template');
  el('tpl-body-0').value=''; c.updateDraft('A','body','');
  assert.equal(el('draft-action-0').textContent,'Draft with AI');
  await c.aiDraft(0, 'dm'); assert.equal(calls[4].mode,'draft'); assert.equal(calls[4].channel,'dm');
});

test('empty, malformed, gateway and network failures give a retry action and preserve the editor', async () => {
  for (const response of [() => ({ok:true,json:async()=>({draft:' \n '})}), () => ({ok:true,json:async()=>({})}),
    () => ({ok:true,json:async()=>{throw Error('private upstream markup');}}),
    () => ({ok:false,status:502,json:async()=>({error:'private internal detail'})}),
    () => { throw Error('private upstream address'); }]) {
    const { c, el, messages } = draftHarness();
    el('tpl-body-0').value='My booking email'; c.updateDraft('A','body','My booking email'); c.fetch=response;
    await c.aiDraft(0);
    assert.equal(el('tpl-body-0').value,'My booking email'); assert.equal(c.drafts.get('A').body,'My booking email');
    assert.equal(c.drafts.get('A').ai_draft,null); assert.match(messages.at(-1),/Revise with AI to try again/);
    assert.doesNotMatch(messages.at(-1),/private/);
  }
});

test('late AI replies stay attached to their original request and preserve newer work', async () => {
  const { c, el, messages } = draftHarness();
  const responses=[];
  c.fetch=()=>new Promise(done=>responses.push(done));
  el('tpl-body-0').value='First draft'; c.updateDraft('A','body','First draft');
  const first=c.aiDraft(0); await new Promise(setImmediate);
  const second=c.aiDraft(0); await new Promise(setImmediate);
  assert.equal(responses.length,2);
  const latest=responses.pop();
  el('tpl-body-0').value='My updated version'; c.updateDraft('A','body','My updated version');
  latest({ok:true,json:async()=>({draft:'Proposed alternative'})}); await second;
  responses[0]({ok:false,status:503});
  await first;
  assert.equal(c.draftText.A,'My updated version'); assert.equal(el('tpl-body-0').value,'My updated version');
  assert.equal(c.pendingAI.A,'Proposed alternative'); assert.match(messages.at(-1),/suggestion is ready/);
});

test('a disconnected publishing browser directs the owner to the private sign-in', async () => {
  const { c, el } = draftHarness();
  let connected=false;
  c.fetch=async () => ({ ok:true,json:async()=>({ mode:'live',browserLogin:true,runnerConnected:connected }) });
  await c.loadPublishingInbox();
  assert.equal(el('publishing-artist-dashboard').hidden,true);
  assert.equal(el('publishing-browser').hidden,false);
  assert.match(el('publishing-next').textContent,/Connect Bandsintown.*private publishing browser/);
  connected=true; await c.loadPublishingInbox();
  assert.equal(el('publishing-artist-dashboard').hidden,false);
});
