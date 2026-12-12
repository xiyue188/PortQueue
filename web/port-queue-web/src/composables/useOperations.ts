// 分别管理现场待办和到访时间线；切换对象时废弃上一请求的回填。
import {onScopeDispose,ref} from 'vue'
import {fetchOperationDetail,fetchOperationResources,fetchOperationVisits} from '../api/operations'
import type {OperationResource,OperationTask,OperationVisitDetail,OperationVisitPage} from '../types/operations'
import {queryFailure} from '../utils/queryFailure'
export function useOperations(){
  const visits=ref<OperationVisitPage|null>(null),detail=ref<OperationVisitDetail|null>(null),resources=ref<OperationResource[]|null>(null)
  const keyword=ref(''),task=ref<OperationTask|''>(''),page=ref(1),pageSize=ref(20),selectedId=ref('')
  const listLoading=ref(false),detailLoading=ref(false),resourcesLoading=ref(false),listError=ref(''),detailError=ref(''),resourcesError=ref('')
  let listRequest:AbortController|undefined,detailRequest:AbortController|undefined,resourceRequest:AbortController|undefined
  let listRead=0,detailRead=0,resourcesRead=0,listKey='',lifecycle=0
  const key=()=>JSON.stringify([keyword.value,task.value,page.value,pageSize.value])
  const message=(e:unknown)=>queryFailure(e,'读取失败，请重试。')
  async function loadList(){
    listRequest?.abort();const request=new AbortController();listRequest=request;listLoading.value=true;listError.value='';const queryKey=key()
    try{const value=await fetchOperationVisits(keyword.value,task.value,page.value,pageSize.value,request.signal)
      if(listRequest!==request||request.signal.aborted)return
      const last=Math.max(1,Math.ceil(value.totalCount/value.pageSize));if(page.value>last){page.value=last;await loadList();return}
      visits.value=value;listRead=Date.now();listKey=queryKey
    }catch(e){if(listRequest===request&&!request.signal.aborted){visits.value=null;listError.value=message(e)}}
    finally{if(listRequest===request)listLoading.value=false}
  }
  async function select(id:string){
    detailRequest?.abort();const request=new AbortController();detailRequest=request
    if(selectedId.value!==id)detail.value=null
    selectedId.value=id;detailLoading.value=true;detailError.value=''
    try{const value=await fetchOperationDetail(id,request.signal);if(detailRequest===request&&!request.signal.aborted){detail.value=value;detailRead=Date.now()}}
    catch(e){if(detailRequest===request&&!request.signal.aborted){detail.value=null;detailError.value=message(e)}}
    finally{if(detailRequest===request)detailLoading.value=false}
  }
  async function loadResources(){
    resourceRequest?.abort();const request=new AbortController();resourceRequest=request;resourcesLoading.value=true;resourcesError.value=''
    try{const value=await fetchOperationResources(request.signal);if(resourceRequest===request&&!request.signal.aborted){resources.value=value;resourcesRead=Date.now()}}
    catch(e){if(resourceRequest===request&&!request.signal.aborted){resources.value=null;resourcesError.value=message(e)}}
    finally{if(resourceRequest===request)resourcesLoading.value=false}
  }
  async function refresh(force=true){
    const generation=++lifecycle
    const tasks:Promise<void>[]=[]
    if(force||!visits.value||listKey!==key()||Date.now()-listRead>=30000)tasks.push(loadList())
    if(force||!resources.value||Date.now()-resourcesRead>=30000)tasks.push(loadResources())
    if(selectedId.value&&(force||!detail.value||Date.now()-detailRead>=30000))tasks.push(select(selectedId.value))
    await Promise.all(tasks)
    if(generation===lifecycle&&!selectedId.value&&visits.value?.items[0]&&!listRequest?.signal.aborted)await select(visits.value.items[0].appointmentId)
  }
  function suspend(){
    lifecycle++;listRequest?.abort();detailRequest?.abort();resourceRequest?.abort()
    // 保留当前查询意图，但取消新条件读取后不能让旧条件结果重新变为可操作。
    if(visits.value&&listKey!==key()){visits.value=null;listRead=0;listError.value='查询已暂停，请重试清单。'}
    listRequest=detailRequest=resourceRequest=undefined;listLoading.value=detailLoading.value=resourcesLoading.value=false
  }
  function invalidate(){suspend();listRead=detailRead=resourcesRead=0}
  function clear(){invalidate();visits.value=null;detail.value=null;resources.value=null;selectedId.value='';keyword.value='';task.value='';page.value=1;pageSize.value=20;listKey='';listError.value=detailError.value=resourcesError.value=''}
  onScopeDispose(clear)
  return {visits,detail,resources,keyword,task,page,pageSize,selectedId,listLoading,detailLoading,resourcesLoading,listError,detailError,resourcesError,loadList,select,loadResources,refresh,suspend,invalidate,clear}
}
