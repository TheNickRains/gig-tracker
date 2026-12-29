const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {app,cut,flush}=require('./helpers.cjs');
const {createDraftStore}=require('../app/draft-store');
function harness(){
 const writes=[],toasts=[],inputs={'tpl-body-0':{value:'Private A draft',dataset:{recipient:'a@example.com'},tagName:'TEXTAREA'}};
 const c=vm.createContext({console,URL,crypto:require('node:crypto'),setTimeout:()=>1,clearTimeout(){},createDraftStore,localStorage:{getItem(){return null;},setItem(){}},
 pipeline:[],ME:'artist',draftAngle:{},profile:{name:'Artist'},sendChipDays:{},currentScreen:'detail',currentDetailUuid:'A',
 document:{getElementById:id=>inputs[id]||null,activeElement:inputs['tpl-body-0']},
 showToast:m=>toasts.push(m),openDetail(){},renderHome(){},renderPipeline(){},updateHomeStats(){},backfillWins(){},retryPendingRoute(){},loadActivities(){},loadScheduled(){},loadDealVenueMap(){},pokeWorker(){},loadPipeline(){},rerenderOpenDetail(){},daysAgo:()=>0,
 normalizedEmail:s=>(s||'').trim().toLowerCase(),qlDir:{},quickLogChannel:{},composeOpen:{},
 sb:{rpc:async(name,args)=>{writes.push({name,args});if(name==='save_message_draft')return {data:{request_id:args.p_request,version:(args.p_version||0)+1}};return {data:{id:args.p_id,...args,status:'scheduled'}};},from(table){const q={select(){return q;},eq(){return q;},in(){return q;},order(){return q;},maybeSingle(){return Promise.resolve({data:null});},insert(data){writes.push({table,data});return q;},update(data){writes.push({table,data});return q;},then(resolve){return Promise.resolve({data:c.nextRows||[],error:c.dbError}).then(resolve);}};return q;}}
 });
 vm.runInContext(cut(app,'var dealUuids =','// Staging spine.')+cut(app,'var draftText = {};','// ── Links in drafts:')+cut(app,'function defaultSubject()','// ── Slice C')+cut(app,'async function scheduleSend(', '// "Send now" shouldn'),c);
 c.initDrafts();c.pipeline=[{id:c.dealHandle('A'),uuid:'A',email:'a@example.com',s:'lead'}];c.updateDraft('A','body','Private A draft');
 return {c,writes,toasts,inputs};
}
test('A01: real pipeline reload preserves the open draft’s immutable recipient',async()=>{const h=harness();vm.runInContext(cut(app,'var loadSeq = 0;','// Secondary rooms'),h.c);h.c.nextRows=[{id:'B',person:{email:'b@example.com'}},{id:'A',person:{email:'a@example.com'}}];h.c.loadPipeline();await flush();assert.equal(h.c.pipeline[0].uuid,'B');h.c.sendChipDays[0]='now';await h.c.scheduleSend(0);const sent=h.writes.find(w=>w.name==='queue_message').args;assert.equal(sent.p_entry,'A');assert.equal(sent.p_to,'a@example.com');assert.equal(sent.p_body,'Private A draft');});
test('A01/A07: a changed recipient requires reviewing the newly rendered address',async()=>{const h=harness();h.c.pipeline[0].email='new@example.com';h.c.sendChipDays[0]='now';await h.c.scheduleSend(0);assert.equal(h.writes.length,0);assert.match(h.toasts.at(-1),/contact changed/);});
test('A02: double Send now creates one idempotent submission',async()=>{const h=harness();h.c.sendChipDays[0]='now';await Promise.all([h.c.scheduleSend(0),h.c.scheduleSend(0)]);assert.equal(h.writes.filter(w=>w.name==='queue_message').length,1);});
test('A04: connection display can become disconnected after authoritative refresh',()=>{const c=vm.createContext({googleConnected:true,renderGoogleStatus(){}});vm.runInContext(cut(app,'function setGoogleConnectedUI(','function renderGoogleStatus('),c);c.setGoogleConnectedUI(false);assert.equal(c.googleConnected,false);});
test('A05: failed and uncertain outbox messages remain reviewable',async()=>{for(const status of ['failed','canceled','uncertain','sending']){const h=harness();h.c.restoredMessages={};h.c.renderHomeIfReady=()=>{};h.c.nextRows=[{pipeline_entry_id:'A',id:'saved',body:'Complete original',status}];vm.runInContext(cut(app,'function loadScheduled(','// If the user is watching'),h.c);h.c.loadScheduled(['A']);await flush();assert.equal(h.c.pipeline[0].sched.body,'Complete original');assert.equal(h.c.pipeline[0].sched.status,status);}});
test('A06: failed quick log preserves entered text',async()=>{const h=harness();h.c.dbError={message:'offline'};vm.runInContext(cut(app,'function saveQuickLog(','// ── Slice B:'),h.c);const input={value:'Important call'};h.c.saveQuickLog({key:'Enter',target:input},0);await flush();assert.equal(input.value,'Important call');});
test('A10: opening even a blocked form never records a submission',()=>{const h=harness();h.c.pipeline[0].form='https://example.com/form';h.c.window={open(){return null;}};h.c.linkUrl=s=>s;vm.runInContext(cut(app,'var openedForms = {};','// ── Venue lookup:'),h.c);h.c.openBookingForm(0);assert.equal(h.writes.length,0);assert.equal(h.c.pipeline[0].s,'lead');assert.equal(h.c.openedForms.A,true);});
test('A15: late AI completion preserves human edits and offers its suggestion separately',async()=>{const h=harness();let complete;h.c.sb.auth={getSession:async()=>({data:{session:{access_token:'fake'}}})};h.c.fetch=()=>new Promise(r=>complete=r);h.c.activeTpl={};vm.runInContext(cut(app,'var WORKER_URL =','function emailTpl('),h.c);h.c.aiDraft(0);await flush();h.c.updateDraft('A','body','New human wording');complete({ok:true,json:async()=>({draft:'Late AI text'})});await flush();assert.equal(h.c.draftText.A,'New human wording');assert.equal(h.c.pendingAI.A,'Late AI text');});

async function pendingRevision() {
 const {c, inputs} = harness();
 const editor = inputs['tpl-body-0'];
 c.activeTpl = {};
 c.sb.auth = {getSession:async () => ({data:{session:{access_token:'test'}}})};
 let respond;
 c.fetch = () => new Promise(resolve => { respond = resolve; });
 c.rerenderOpenDetail = () => { editor.value = c.drafts.get('A').body; };
 vm.runInContext(cut(app,'var WORKER_URL =','function emailTpl('),c);
 const request = c.aiDraft(0,'email');
 await flush();
 const saved = await c.drafts.flush('A');
 const { request_id,version,body,subject,angle,ai_draft } = saved;
 return {
   c, editor, revision:saved.revision,
   async reload(changes = {}) {
     c.nextRows=[{pipeline_entry_id:'A',request_id,version,body,subject,angle,ai_draft,...changes}];
     await c.loadDrafts();
   },
   async finish() {
     respond({ok:true,json:async () => ({draft:'Revised booking email'})});
     await request;
   }
 };
}

test('a Realtime echo after autosave lets the requested AI revision replace the editor', async () => {
 const h = await pendingRevision();
 await h.reload({updated_at:'2026-12-29T19:00:00Z'});
 assert.equal(h.c.drafts.get('A').revision,h.revision);
 await h.finish();
 assert.equal(h.editor.value,'Revised booking email');
 assert.equal(h.c.drafts.get('A').body,'Revised booking email');
 assert.equal(h.c.pendingAI.A,undefined);
});

test('a new remote version or changed draft content preserves the remote draft during AI revision', async t => {
 for (const [name,changes] of Object.entries({
   'newer version with a remote edit':{version:2,body:'Edited on my phone'},
   'newer version with the same text':{version:2},
   'body':{body:'Same version, changed body'},
   'subject':{subject:'Edited subject'},
   'direction':{angle:'Mention the festival'},
   'previous AI draft':{ai_draft:'A different previous suggestion'}
 })) await t.test(name,async () => {
   const h = await pendingRevision();
   await h.reload(changes);
   assert.ok(h.c.drafts.get('A').revision > h.revision);
   await h.finish();
   assert.equal(h.c.pendingAI.A,'Revised booking email');
   assert.equal(h.editor.value,changes.body || 'Private A draft');
   for (const [field,value] of Object.entries(changes)) assert.equal(h.c.drafts.get('A')[field],value);
 });
});

test('replacing the request with identical text discards the old AI reply', async () => {
 const h = await pendingRevision();
 await h.reload({request_id:'replacement'});
 await h.finish();
 assert.equal(h.c.drafts.get('A').request_id,'replacement');
 assert.equal(h.editor.value,'Private A draft');
 assert.equal(h.c.pendingAI.A,undefined);
});

test('A14: URLs reject script schemes, credentials, and malformed values',()=>{const c=vm.createContext({URL});vm.runInContext(cut(app,'function linkUrl(','// ── Person page:'),c);for(const s of ['javascript:alert(1)','data:text/html,test','https://user:pass@example.com','http://[bad'])assert.equal(c.linkUrl(s),'');assert.equal(c.linkUrl('example.com'),'https://example.com/');});
test('A14: shared venue header and toast escape executable markup',()=>{const payload='<img src=x onerror="evil()">',el={style:{},classList:{add(){},remove(){}}};const c=vm.createContext({document:{getElementById:()=>el},setTimeout(){},clearTimeout(){},p:{venue:payload,vtype:payload,city:payload,state:payload,pay:payload}});vm.runInContext(cut(app,'function esc(s){','function daysAgo(')+cut(app,'function showToast(', '// ── Supabase client'),c);c.showToast(payload);assert.ok(!el.innerHTML.includes('<img'));const line=app.split('\n').find(l=>l.includes('class="detail-meta"'));assert.ok(line);vm.runInContext('header='+line.trim().slice(1),c);assert.ok(!c.header.includes('<img'));assert.ok(c.header.includes('&lt;img'));});
test('all shipped inline JavaScript parses',()=>{for(const m of app.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);});
