import test from 'node:test';
import assert from 'node:assert/strict';
import { chatUsageToInternal, openaiStreamToEvents, eventsToChatSSE, collectedToChat } from '../src/formats/chat.mjs';
import { eventsToResponsesSSE, responsesStreamToEvents } from '../src/formats/responses.mjs';
import { eventsToMessagesSSE, messagesStreamToEvents } from '../src/formats/anthropic.mjs';
import { geminiStreamToEvents } from '../src/formats/gemini.mjs';
import { canonicalUsage } from '../src/usage-normalization.mjs';

const sse = rows => new Response(rows.map(([type,data])=>`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`).join(''));
const doneUsage = async events => {let result;for await(const event of events)if(event.t==='done')result=event.usage;return result;};
const stringOf = async events => {let result='';for await(const text of events)result+=text;return result;};
async function* done(usage){yield {t:'done',finish:'stop',usage};}

test('Chat usage preserves provider costs, cache read/write and reasoning without inventing currency or missing detail zeros',async()=>{
  const raw={prompt_tokens:100,completion_tokens:20,prompt_tokens_details:{cached_tokens:40,cache_write_tokens:10},completion_tokens_details:{reasoning_tokens:7},cost:0.12,cost_currency:'eur',cost_usd:0.15};
  const expected={input:100,output:20,cached:40,cacheWrite:10,reasoning:7,cost:0.12,costCurrency:'EUR',costUSD:0.15};
  assert.deepEqual(chatUsageToInternal(raw),expected);
  const wire=collectedToChat({text:'',reasoning:'',tools:[],finish:'stop',usage:expected},'model');
  assert.deepEqual(chatUsageToInternal(wire.usage),expected);
  const stream=new Response(`data: ${JSON.stringify({choices:[],usage:raw})}\n\ndata: [DONE]\n\n`);
  assert.deepEqual(await doneUsage(openaiStreamToEvents(stream)),expected);
  const bare=chatUsageToInternal({prompt_tokens:1,completion_tokens:0,cost:0});
  assert.equal(bare.cost,0);assert.equal(bare.costUSD,undefined);assert.equal(bare.costCurrency,undefined);assert.equal(bare.cached,undefined);assert.equal(bare.cacheWrite,undefined);assert.equal(bare.reasoning,undefined);
  const zeros=chatUsageToInternal({prompt_tokens:0,completion_tokens:0,prompt_tokens_details:{cached_tokens:0,cache_write_tokens:0},completion_tokens_details:{reasoning_tokens:0}});
  assert.deepEqual(zeros,{input:0,output:0,cached:0,cacheWrite:0,reasoning:0});
});

test('all invalid primary token counts stay unknown instead of being measured zeros',async()=>{
  for(const invalid of [undefined,null,-1,NaN,Infinity,'5']){
    const usage=chatUsageToInternal({prompt_tokens:invalid,completion_tokens:0});
    assert.equal(usage.input,undefined);assert.equal(usage.output,0);assert.equal(usage.reported,false);
  }
  assert.equal(chatUsageToInternal(null),null);
  assert.equal(chatUsageToInternal({prompt_tokens:0}).output,undefined);
  const partial={input:3,output:undefined,reported:false};
  const wire=await stringOf(eventsToChatSSE(done(partial),{model:'m'}));
  assert.equal((await doneUsage(openaiStreamToEvents(new Response(wire)))).reported,false);
  assert.equal(collectedToChat({text:'',reasoning:'',tools:[],finish:'stop',usage:null},'m').usage,null);
  const usage=canonicalUsage({input:5,output:2,cached:10,cacheWrite:1,reasoning:3,cost:-1});
  assert.equal(usage.cached,undefined);assert.equal(usage.cacheWrite,undefined);assert.equal(usage.reasoning,undefined);assert.equal(usage.cost,undefined);
});

test('Responses usage retains cache writes, explicit zero details and costs in JSON and SSE roundtrips',async()=>{
  const usage={input:100,output:20,cached:0,cacheWrite:5,reasoning:7,cost:0,costCurrency:'USD',costUSD:0};
  const json=JSON.parse(await stringOf(eventsToResponsesSSE(done(usage),{model:'m',stream:false})));
  assert.deepEqual(json.usage.input_tokens_details,{cached_tokens:0,cache_write_tokens:5});
  assert.deepEqual(json.usage.output_tokens_details,{reasoning_tokens:7});
  assert.equal(json.usage.cost,0);assert.equal(json.usage.cost_usd,0);
  const wire=await stringOf(eventsToResponsesSSE(done(usage),{model:'m'}));
  assert.deepEqual(await doneUsage(responsesStreamToEvents(new Response(wire))),usage);
  const unknown=JSON.parse(await stringOf(eventsToResponsesSSE(done(null),{model:'m',stream:false})));
  assert.equal(unknown.usage,null);
  const partial=sse([['response.completed',{response:{usage:{input_tokens:2}}}]]);
  assert.deepEqual(await doneUsage(responsesStreamToEvents(partial)),{input:2,output:undefined,reported:false});
});

test('Anthropic cumulative deltas overwrite counts and include cache creation exactly once',async()=>{
  const response=sse([
    ['message_start',{message:{usage:{input_tokens:10,output_tokens:0,cache_read_input_tokens:100,cache_creation_input_tokens:20}}}],
    ['message_delta',{delta:{},usage:{input_tokens:12,output_tokens:30,cache_read_input_tokens:110,cache_creation_input_tokens:25,cost:0.2}}],
    ['message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:35,cache_creation_input_tokens:25,cost:0.3}}],
  ]);
  const usage=await doneUsage(messagesStreamToEvents(response));
  assert.deepEqual(usage,{input:147,output:35,cached:110,cacheWrite:25,cost:0.3});
  const json=JSON.parse(await stringOf(eventsToMessagesSSE(done(usage),{model:'m',stream:false})));
  assert.equal(json.usage.input_tokens,12);assert.equal(json.usage.cache_read_input_tokens,110);assert.equal(json.usage.cache_creation_input_tokens,25);
  const wire=await stringOf(eventsToMessagesSSE(done(usage),{model:'m'}));
  const first=JSON.parse(wire.split('\n').find(line=>line.startsWith('data: ')).slice(6));
  assert.equal(first.message.usage.input_tokens,0);assert.equal(first.message.usage.output_tokens,0);
  assert.equal(first.message.usage.reported,false);
  assert.deepEqual(await doneUsage(messagesStreamToEvents(new Response(wire))),usage);
});

test('Anthropic wire required zero placeholders preserve unknown measurement via reported extension',async()=>{
  const unknownWire=await stringOf(eventsToMessagesSSE(done(null),{model:'m',inputTokens:999}));
  const unknown=await doneUsage(messagesStreamToEvents(new Response(unknownWire)));
  assert.equal(unknown.reported,false);assert.equal(unknown.input,0);assert.equal(unknown.output,0);
  assert.equal(unknown.cached,undefined);assert.equal(unknown.cacheWrite,undefined);assert.equal(unknown.reasoning,undefined);
  const genuineZero=await stringOf(eventsToMessagesSSE(done({input:0,output:0,cached:0,cacheWrite:0}),{model:'m',inputTokens:999}));
  assert.deepEqual(await doneUsage(messagesStreamToEvents(new Response(genuineZero))),{input:0,output:0,cached:0,cacheWrite:0});
  const missing=sse([['message_start',{message:{usage:{input_tokens:2}}}],['message_delta',{delta:{stop_reason:'end_turn'}}]]);
  const partial=await doneUsage(messagesStreamToEvents(missing));assert.equal(partial.output,undefined);assert.equal(partial.reported,false);
});

test('Gemini cache and thought counters remain subsets of final cumulative totals',async()=>{
  const response=sse([
    ['chunk',{response:{usageMetadata:{promptTokenCount:100,candidatesTokenCount:10,thoughtsTokenCount:5,cachedContentTokenCount:40}}}],
    ['chunk',{response:{candidates:[{finishReason:'STOP'}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:20,thoughtsTokenCount:5,cachedContentTokenCount:40}}}],
  ]);
  assert.deepEqual(await doneUsage(geminiStreamToEvents(response)),{input:100,output:25,cached:40,reasoning:5});
  const noDetails=sse([['chunk',{usageMetadata:{promptTokenCount:0,candidatesTokenCount:0}}]]);
  assert.deepEqual(await doneUsage(geminiStreamToEvents(noDetails)),{input:0,output:0});
  const invalid=sse([['chunk',{usageMetadata:{promptTokenCount:-1,candidatesTokenCount:0,thoughtsTokenCount:NaN}}]]);
  assert.equal((await doneUsage(geminiStreamToEvents(invalid))).reported,false);
});
