const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { app, cut } = require('./helpers.cjs');

function view(response, sessionOwner = 'owner') {
  const elements = new Map(), calls = [];
  function el(id) {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  }
  const context = vm.createContext({
    ME: 'owner', WORKER_URL: 'https://worker.example', document: {getElementById: el},
    sb: {auth: {getSession: async () => ({data: {session: {user: {id: sessionOwner}, access_token: 'fixture'}}})}},
    fetch: async (url, options) => { calls.push({url, options}); return response(); },
  });
  vm.runInContext(cut(app, 'function esc(s){', 'function daysAgo(') +
    cut(app, 'function publishingTime(time){', 'function publishingRow('), context);
  context.publishingCatalogOwner = 'owner';
  return { context, el, calls };
}

test('one artist-dashboard check renders all findings safely without triggering a queue write', async () => {
  const checks = ['absent','listed','conflict'].map((status, i) => ({eventId: String(i), date:'2027-01-01', time:'17:00',
    venue: '<stage>', status, alternatives: i === 2 ? [{date:'2027-01-02',time:'17:00',venue:'<stage>',city:'Key West',status:'Published'}] : []}));
  const { context, el, calls } = view(() => Response.json({checkedAt:'2026-12-30T02:00:00Z',catalogCount:50,checks}));
  await Promise.all([context.checkPublishingCatalog(), context.checkPublishingCatalog()]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://worker.example/calendar-publish/browser/check-upcoming');
  assert.equal(calls[0].options.body,undefined);
  assert.equal(calls[0].options.headers.Authorization,'Bearer fixture');
  const html = el('publishing-catalog-results').innerHTML;
  assert.match(html,/No matching listing/); assert.match(html,/Matching listing found/); assert.match(html,/Possible conflicting listing/);
  assert.match(html,/2027-01-02 · 5:00 PM · &lt;stage&gt; · Key West · Published/);
  assert.doesNotMatch(html,/<stage>|<button|retryPublishing/);
  assert.match(el('publishing-catalog-status').textContent,/50 upcoming artist listings/);
  assert.equal(el('publishing-catalog-check').disabled,false);
});

test('unavailable catalog, malformed results and a different session cannot present an absence', async () => {
  const failed = view(() => Response.json({error:'Dashboard unavailable'},{status:503}));
  await failed.context.checkPublishingCatalog();
  assert.equal(failed.el('publishing-catalog-status').textContent,'Dashboard unavailable');
  assert.equal(failed.el('publishing-catalog-results').innerHTML,'');
  const malformed = view(() => Response.json({checks:[]}));
  await malformed.context.checkPublishingCatalog();
  assert.match(malformed.el('publishing-catalog-status').textContent,/incomplete/);
  const switched = view(() => Response.json({}), 'different');
  await switched.context.checkPublishingCatalog();
  assert.equal(switched.calls.length,0);
  assert.match(switched.el('publishing-catalog-status').textContent,/publishing account/);
});
