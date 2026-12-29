const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { DEFAULT_GEMINI_MODEL, generateText, thinkingConfig } = require('../worker/gemini');

test('Gemini only accepts completed, visible text and reports a provider retry delay', async t => {
  const options = { key:'fixture' };
  let candidate = { finishReason:'STOP',content:{parts:[{thought:true,text:'private'},{text:'Email body.'}]} };
  let throttled = false;
  t.mock.method(globalThis,'fetch',async (url,req)=>{
    assert.ok(url.endsWith('/'+DEFAULT_GEMINI_MODEL+':generateContent'));
    assert.equal(req.headers['x-goog-api-key'],options.key);
    if (throttled) return Response.json({error:{details:[{retryDelay:'60s'}]}},{status:429});
    return Response.json({candidates:[candidate]});
  });
  assert.equal(await generateText('draft',false,options),'Email body.');
  candidate.finishReason='MAX_TOKENS';
  await assert.rejects(generateText('draft',false,options),/complete answer/);
  candidate={finishReason:'STOP',content:{parts:[{thought:true,text:'private'}]}};
  await assert.rejects(generateText('draft',false,options),/complete answer/);
  throttled=true;
  await assert.rejects(generateText('draft',false,options),e=>e.status===429 && e.retrySeconds===60);
  assert.deepEqual(thinkingConfig('gemini-2.5-flash'),{thinkingConfig:{thinkingBudget:0}});
});

test('the authenticated booking endpoint revises the whole email, even on a contactless deal', async t => {
  Object.assign(process.env,{GEMINI_API_KEY:'fixture',SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_KEY:'fixture',GOOGLE_CLIENT_ID:'fixture',GOOGLE_CLIENT_SECRET:'fixture'});
  const { workerServer }=require('../worker/index');
  const artist='artist', entry='deal', prompts=[];
  let fail=false;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const u=new URL(url);
    if(u.pathname==='/auth/v1/user')return Response.json({id:artist});
    if(u.pathname==='/rest/v1/pipeline_entries')return Response.json([{id:entry,status:'lead',artist_id:artist,venue:{name:'Test room'}}]);
    if(u.pathname==='/rest/v1/artists')return Response.json([{display_name:'Test musician'}]);
    if(['/rest/v1/activities','/rest/v1/deal_venues'].includes(u.pathname))return Response.json([]);
    assert.equal(u.hostname,'generativelanguage.googleapis.com');
    prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    return Response.json({candidates:fail?[]:[{finishReason:'STOP',content:{parts:[{text:'Could we book the evening set?'}]}}]});
  });
  // Use the same HTTP handler as the deployed Worker without binding a port.
  async function post(body){
    const req=Object.assign(new (require('node:stream').PassThrough)(),{
      method:'POST',url:'/ai/draft',headers:{host:'fixture.invalid',origin:'https://gig.nicholasrains.com',authorization:'Bearer test'},
    });
    const res=new http.ServerResponse(req);
    let output;
    const done=once(res,'testresponse');
    res.end=function(data){output=JSON.parse(data);this.emit('testresponse');};
    workerServer.emit('request',req,res); req.end(JSON.stringify({entry_id:entry,...body}));
    await done;return {status:res.statusCode,output};
  }
  const original='I wrote this. '.repeat(180)+'Keep the lantern supper detail.';
  const revised=await post({channel:'email',mode:'enhance',template_text:original});
  assert.equal(revised.status,200);assert.ok(revised.output.draft);
  assert.ok(prompts[0].includes(original));assert.match(prompts[0],/CHANNEL: EMAIL\./);
  assert.match(prompts[0],/Revise the artist's existing draft/);
  await post({channel:'dm',mode:'draft'});assert.match(prompts[1],/CHANNEL: INSTAGRAM DM/);
  await post({mode:'draft'});assert.match(prompts[2],/CHANNEL: TEXT MESSAGE/);
  fail=true;
  const empty=await post({channel:'email',mode:'draft'});
  assert.equal(empty.status,502);assert.equal(empty.output.draft,undefined);
});
