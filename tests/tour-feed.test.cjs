const { test } = require('node:test');
const assert = require('node:assert/strict');
const {createCalendarPublisher} = require('../worker/calendar-publish');
const listing = {venue:'Geiger Key Marina', city:'Key West', region:'FL', timeZone:'America/New_York',
  showAt:'2091-01-01T02:00:00Z',validationIssue:false, description:'private example', title:'internal title', address:'private address'};
const publicId = 'e85339f6-160c-4ecf-8cdc-40f0b1565669';
const show={public_id:publicId,listing,operation:'upsert',status:'pending',bandsintown_id:'12345',event_id:'private'};
async function tour(rows,live=true) {
  const app=createCalendarPublisher({get:async path=>{
    if(path.startsWith('calendar_publish_state?'))return [{calendar_id:'calendar'}];
    assert.match(path,/artist_id=eq.artist/);
    assert.match(path,/operation=eq.upsert/);
    assert.match(path,/event_id=eq.pilot/);
    assert.match(path,/select=public_id,/);
    return rows;
  },cors:()=>({})},{SHOW_SYNC_ARTIST_ID:'artist',SHOW_SYNC_CALENDAR_ID:'calendar',SHOW_SYNC_URL:'https://worker.example',
    SHOW_SYNC_LIVE:String(live),SHOW_SYNC_PILOT_EVENT_ID:'pilot',SHOW_SYNC_RUNNER_TOKEN:'a'.repeat(36)});
  let data;
  await app.route({method:'GET'},{writeHead(code){assert.equal(code,200)},end(body){data=JSON.parse(body)}},'/calendar-publish/tour');
  return data.shows;
}
test('tour returns only confirmed public details and links only verified receipts',async()=>{
 const later={...show,status:'published',listing:{...listing,showAt:'2091-01-01T03:00:00Z'}};
 const shows=await tour([later,show,show]);
 assert.equal(shows.length,2);
 assert.deepEqual(shows[0],{id:publicId,type:'',address:'',ticketPrice:'',ticketUrl:'',
   venue:listing.venue,city:listing.city,region:listing.region,timeZone:listing.timeZone,showAt:listing.showAt,eventId:null});
 assert.equal(shows[1].eventId,'12345');
});
test('calendar identity survives a move and is independent of the Bandsintown receipt', async () => {
  const price = '$15', url = 'https://tickets.example/show';
  const [original] = await tour([{...show, listing: {...listing, type:'original', address:'Venue Annex, 123 Main St', ticketPrice:price, ticketUrl:url}}]);
  const [moved] = await tour([{...show, status:'published', listing:{...listing, showAt:'2091-01-03T23:00:00Z'}}]);
  assert.equal(original.id, moved.id);
  assert.equal(original.address, '123 Main St');
  assert.equal(original.ticketUrl, url);
  assert.equal(original.ticketPrice, price);
  assert.equal(original.eventId, null);
  assert.equal(moved.eventId, '12345');
});
test('cover and busking dates are always free and old or unsafe ticket links stay private', async () => {
  for (const type of ['cover','busking']) {
    const [free] = await tour([{...show, listing:{...listing, type, ticketPrice:'$50', ticketUrl:'https://tickets.example/buy'}}]);
    assert.equal(free.ticketPrice, 'Free');
    assert.equal(free.ticketUrl, '');
  }
  for (const ticketUrl of ['javascript:alert(1)', 'https://user:secret@tickets.example/show', '/private']) {
    const [unknown] = await tour([{...show, listing:{...listing,ticketUrl}}]);
    assert.equal(unknown.ticketUrl, '');
    assert.equal(unknown.ticketPrice, '');
  }
});
test('stale Bandsintown receipts, cancellations, ignored, invalid and preview rows stay off tour', async()=>{
 const rows=[{...show,status:'preview'},{...show,operation:'remove'},{...show,operation:'ignore'},
  ...[{validationIssue:true},{calendarRemoval:'cancelled'},{exclusion:'private'},{timeZone:'bad'},{showAt:'2000-01-01T03:00:00Z'}]
    .map(patch=>({...show,listing:{...listing,...patch}}))];
 assert.deepEqual(await tour(rows),[]);
 assert.deepEqual(await tour([show],false),[]);
});
