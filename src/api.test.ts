import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, all, cleanFilters, toUtc, ApiError } from './api';
afterEach(()=>vi.unstubAllGlobals());
describe('API boundary',()=>{
 it('passes abort signal and exact retry key without automatic retry',async()=>{
  const signal=new AbortController().signal;const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({data:{id:'a'}})));
  vi.stubGlobal('fetch',fetch);await api('companies',{signal,headers:{'Idempotency-Key':'stable'}});
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/v1/companies',{signal,headers:{'Idempotency-Key':'stable'}});
 });
 it('retains field errors from server conflicts',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{code:'message_conflict',message:'Conflict',fields:{body:['Changed']}}}),{status:409})));
  await expect(api('conversations/a/messages')).rejects.toMatchObject({status:409,problem:{code:'message_conflict',fields:{body:['Changed']}}});
 });
 it('marks network loss as unconfirmed',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new TypeError('Failed')));
  await expect(api('companies')).rejects.toBeInstanceOf(ApiError);
 });
 it('keeps cancellation distinct from server errors',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new DOMException('cancel','AbortError')));
  await expect(api('companies')).rejects.toMatchObject({name:'AbortError'});
 });
 it('loads all bounded lookup pages',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({items:[1],next_cursor:'opaque'}))).mockResolvedValueOnce(new Response(JSON.stringify({items:[2],next_cursor:null})));
  vi.stubGlobal('fetch',fetch);expect(await all('companies',new AbortController().signal)).toEqual([1,2]);
  expect(fetch.mock.calls[1][0]).toContain('cursor=opaque');
 });
});
it('filters reset pagination and preserve literal text',()=>{
 expect(cleanFilters(new URLSearchParams('q=Rust%25&status=saved&cursor=old&company_id='),['q','status','company_id']).toString()).toBe('q=Rust%25&status=saved');
});
it('requires an occurrence time',()=>{
 expect(()=>toUtc('')).toThrow('Укажите дату и время.');
 expect(toUtc('2026-10-09T12:00:00Z')).toBe('2026-10-09T12:00:00.000Z');
});

it('filter query preserves repeated selections and removes stale cursor and empty fields',()=>{
 expect(cleanFilters(new URLSearchParams('status=new&status=saved&company_id=a&company_id=b&company_id=&cursor=old&search_configuration_id=profile'),['status','company_id','search_configuration_id']).toString()).toBe('status=new&status=saved&company_id=a&company_id=b&search_configuration_id=profile');
});

describe('API response regressions',()=>{
 const malformedProblems=[null,[], 'error',42,{}, {code:12,message:'Bad',fields:{}}, {code:'bad',message:null,fields:{}}, {code:'bad',message:'Bad'}, {code:'bad',message:'Bad',fields:null}, {code:'bad',message:'Bad',fields:[]}, {code:'bad',message:'Bad',fields:{name:'Required'}}, {code:'bad',message:'Bad',fields:{name:[1]}}, {code:'bad',message:'Bad',fields:{},request_id:42}, {code:'bad',message:'Bad',fields:{},retry_after_seconds:'later'}];
 it.each(malformedProblems.map((error,index)=>({error,index})))('falls back safely for malformed error $index and keeps HTTP status',async({error})=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error}),{status:503})));
  const failure=await api('companies').catch((error:unknown)=>error);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({status:503,problem:{code:'invalid_response',fields:{}}});
  expect((failure as ApiError).message).toBeTruthy();
 });
 it('preserves a complete valid server problem',async()=>{
  const problem={code:'rate_limited',message:'Wait',fields:{name:['Required']},request_id:'request',retry_after_seconds:2};
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:problem}),{status:429})));
  await expect(api('companies')).rejects.toMatchObject({status:429,problem});
 });
 it.each([200,503])('propagates the original body AbortError for HTTP %i',async(status)=>{
  const aborted=new DOMException('Body cancelled','AbortError');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:status===200,status,json:vi.fn().mockRejectedValue(aborted)}));
  await expect(api('companies')).rejects.toBe(aborted);
 });
 it.each([200,503])('still classifies invalid JSON for HTTP %i',async(status)=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{',{status})));
  await expect(api('companies')).rejects.toMatchObject({status:status===200?0:status,problem:{code:'invalid_response'}});
 });
});

describe('pagination regressions',()=>{
 const signal=new AbortController().signal;
 it('loads normal pages with filters, opaque cursors, signal and no retry',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({items:[1],next_cursor:'a /?&'}))).mockResolvedValueOnce(new Response(JSON.stringify({items:[2],next_cursor:'b'}))).mockResolvedValueOnce(new Response(JSON.stringify({items:[3],next_cursor:null})));
  vi.stubGlobal('fetch',fetch);
  expect(await all('companies?q=literal',signal)).toEqual([1,2,3]);
  expect(fetch.mock.calls).toEqual([
   ['/api/v1/companies?q=literal&limit=100',{signal}],
   ['/api/v1/companies?q=literal&limit=100&cursor=a%20%2F%3F%26',{signal}],
   ['/api/v1/companies?q=literal&limit=100&cursor=b',{signal}],
  ]);
 });
 it.each([{name:'repeated cursor',cursors:['a','a'],requests:2},{name:'cursor cycle',cursors:['a','b','a'],requests:3}])('rejects a $name before fetching it again',async({cursors,requests})=>{
  let count=0;
  const fetch=vi.fn().mockImplementation(async()=>new Response(JSON.stringify({items:[++count],next_cursor:cursors[count-1]??null})));
  vi.stubGlobal('fetch',fetch);
  await expect(all('companies',signal)).rejects.toMatchObject({status:0,problem:{code:'pagination_cycle'}});
  expect(fetch).toHaveBeenCalledTimes(requests);
 });
 it('rejects continuing pagination at 1000 pages without requesting page 1001',async()=>{
  let count=0;
  const fetch=vi.fn().mockImplementation(async()=>new Response(JSON.stringify({items:[++count],next_cursor:count<=1000?String(count):null})));
  vi.stubGlobal('fetch',fetch);
  await expect(all('companies',signal)).rejects.toMatchObject({status:0,problem:{code:'pagination_limit'}});
  expect(fetch).toHaveBeenCalledTimes(1000);
 });
 it('allows the last permitted page to terminate normally',async()=>{
  let count=0;
  const fetch=vi.fn().mockImplementation(async()=>new Response(JSON.stringify({items:[++count],next_cursor:count<1000?String(count):null})));
  vi.stubGlobal('fetch',fetch);
  const items=await all('companies',signal);
  expect(items).toHaveLength(1000);
  expect(items[999]).toBe(1000);
  expect(fetch).toHaveBeenCalledTimes(1000);
 });
});
