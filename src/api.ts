import type { ApiProblem, Page } from './types';

export class ApiError extends Error {
  constructor(public status:number, public problem:ApiProblem) {super(problem.message);}
}
function isRecord(value:unknown):value is Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value);
}
function isApiProblem(value:unknown):value is ApiProblem {
  return isRecord(value) && typeof value.code==='string' && typeof value.message==='string' &&
    isRecord(value.fields) && Object.values(value.fields).every(messages=>Array.isArray(messages)&&messages.every(message=>typeof message==='string')) &&
    (value.request_id===undefined || typeof value.request_id==='string') &&
    (value.retry_after_seconds===undefined || value.retry_after_seconds===null || typeof value.retry_after_seconds==='number');
}
export async function api<T>(path:string, options:RequestInit = {}):Promise<T> {
  let response:Response;
  try {
    response=await fetch('/api/v1/'+path,options);
  } catch (error) {
    if (error instanceof DOMException && error.name==='AbortError') throw error;
    throw new ApiError(0,{code:'network_error',message:'Соединение потеряно. Черновик сохранён; повторите тот же запрос.',fields:{}});
  }
  const result:unknown=await response.json().catch((error:unknown)=>{
    if (error instanceof DOMException && error.name==='AbortError') throw error;
    return null;
  });
  if (!response.ok) {
    const problem=isRecord(result) && isApiProblem(result.error) ? result.error :
      {code:'invalid_response',message:'Сервер вернул некорректную ошибку.',fields:{}};
    throw new ApiError(response.status,problem);
  }
  if (!result || typeof result!=='object') throw new ApiError(0,{code:'invalid_response',message:'Не удалось подтвердить операцию. Повторите тот же запрос.',fields:{}});
  return result as T;
}
// Bound lookup loading to 100,000 records at limit=100, even if every cursor is unique.
const MAX_LOOKUP_PAGES=1000;
export async function all<T>(path:string, signal:AbortSignal):Promise<T[]> {
  const items:T[]=[];
  let cursor:string|null=null;
  const cursors=new Set<string>();
  let pages=0;
  do {
    const separator=path.includes('?')?'&':'?';
    const page:Page<T>=await api<Page<T>>(path+separator+'limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''),{signal});
    items.push(...page.items);cursor=page.next_cursor;
    pages++;
    if (cursor) {
      if (cursors.has(cursor)) throw new ApiError(0,{code:'pagination_cycle',message:'Сервер повторил курсор списка. Загрузка остановлена; повторите позже.',fields:{}});
      cursors.add(cursor);
      if (pages>=MAX_LOOKUP_PAGES) throw new ApiError(0,{code:'pagination_limit',message:'Список превышает предел загрузки (1000 страниц). Загрузка остановлена.',fields:{}});
    }
  } while(cursor);
  return items;
}
export function cleanFilters(parameters:URLSearchParams,allowed:readonly string[]):URLSearchParams {
  return new URLSearchParams([...parameters].filter(([key,value])=>allowed.includes(key)&&value.trim()!==''));
}
export function toUtc(value:string):string {
  const date=new Date(value);
  if (!value || Number.isNaN(date.valueOf())) throw new Error('Укажите дату и время.');
  return date.toISOString();
}
