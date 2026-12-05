// 成功结果记住对应条件；取消/失效必须同时废弃请求，迟到响应不能复活旧快照。
import {onScopeDispose,ref} from 'vue'
import {fetchStatistics,StatisticsError} from '../api/statistics'
import type {StatisticsQuery,StatisticsReport} from '../types/statistics'
export function shanghaiDate(value=Date.now()){return new Date(value+8*3600000).toISOString().slice(0,10)}
export function statisticsPeriod(days=7):StatisticsQuery {const to=shanghaiDate();return {from:shanghaiDate(Date.parse(`${to}T00:00:00+08:00`)-(days-1)*86400000),to,shipId:'',berthId:'',status:''}}
export function useStatistics(onUnauthorized?:(source:unknown)=>void,sessionSource?:()=>unknown){
  const query=ref<StatisticsQuery>(statisticsPeriod()),draft=ref<StatisticsQuery>({...query.value}),report=ref<StatisticsReport|null>(null)
  const successfulQuery=ref<StatisticsQuery|null>(null)
  const loading=ref(false),error=ref(''),stale=ref(true)
  let request:AbortController|undefined,successfulKey='',readAt=0
  const key=(q:StatisticsQuery)=>JSON.stringify([q.from,q.to,q.shipId,q.berthId,q.status])
  async function load(next=query.value){
    request?.abort();const current=new AbortController();request=current;query.value={...next};loading.value=true;error.value=''
    const expectedKey=key(next),source=sessionSource?.()
    try{const value=await fetchStatistics(next,current.signal);if(request!==current||current.signal.aborted)return
      report.value=value;successfulQuery.value={...next};successfulKey=expectedKey;readAt=Date.now();stale.value=false
    }catch(e){if(request===current&&!current.signal.aborted){report.value=null;successfulQuery.value=null;successfulKey='';readAt=0;stale.value=true;error.value=e instanceof StatisticsError?e.message:e instanceof Error&&e.name==='TimeoutError'?'统计读取超时，请重试。':'无法连接统计服务，请检查连接后重试。';if(e instanceof StatisticsError&&e.status===401)onUnauthorized?.(source)}}
    finally{if(request===current){loading.value=false;request=undefined}}
  }
  function suspend(){request?.abort();request=undefined;loading.value=false
    if(report.value&&successfulKey!==key(query.value)){report.value=null;successfulQuery.value=null;successfulKey='';readAt=0;stale.value=true}
  }
  function invalidate(){suspend();readAt=0;stale.value=true}
  async function refresh(force=true){if(force||stale.value||!report.value||successfulKey!==key(query.value)||Date.now()-readAt>=30000)await load()}
  function clear(){suspend();report.value=null;successfulQuery.value=null;successfulKey='';readAt=0;stale.value=true;error.value='';query.value=statisticsPeriod();draft.value={...query.value}}
  onScopeDispose(suspend)
  return {query,draft,successfulQuery,report,loading,error,stale,load,refresh,suspend,invalidate,clear}
}
