// 资源条身与把手共用 Pointer 状态机；只产出提案，不执行写入或更改正式条目。
import { computed, onScopeDispose, ref, type Ref } from 'vue'
import type { BerthRevision, BerthSchedule, BerthVisitDetail } from '../types/berth'
import { resourceIssue, type BerthProposal } from '../utils/berthPlanning'
import { fetchBerthVisit } from '../api/berths'
export function useBerthDrag(scroll:Ref<HTMLElement|undefined>,schedule:()=>BerthSchedule,enabled:()=>boolean,onDrop:(revision:BerthRevision,proposal:BerthProposal)=>void) {
  const preview = ref<(BerthProposal & {revision:BerthRevision;valid:boolean;issue:string})|null>(null)
  let gesture:{revision:BerthRevision;pointer:number;x:number;y:number;scrollLeft:number;target:HTMLElement;active:boolean;lastX:number;lastY:number;visit?:BerthVisitDetail;request:AbortController}|undefined
  const interacting = ref(false)
  let frame=0, suppressClick=false
  const dragging = computed(()=>!!preview.value)
  function movable(revision:BerthRevision){return enabled()&&['DRAFT','CONFIRMED'].includes(revision.planStatusCode)}
  function update(x:number,y:number) {
    const g=gesture,host=scroll.value;if(!g||!host)return
    const lanes=Array.from(host.querySelectorAll<HTMLElement>('.bp-lane'))
    const bounds=host.getBoundingClientRect()
    const lane=lanes.find(el=>{const b=el.getBoundingClientRect();return y>=b.top&&y<b.bottom})
    const berthId=lane?.dataset.berthId??''
    const resource=schedule().resources.find(r=>r.berthId===berthId)
    const delta=x-g.x+host.scrollLeft-g.scrollLeft
    const time=Math.round((Date.parse(g.revision.plannedBerthingAt)+delta/48*3600_000)/900_000)*900_000
    const duration=Date.parse(g.revision.plannedUnberthingAt)-Date.parse(g.revision.plannedBerthingAt)
    const issue=resource&&g.visit?resourceIssue(resource,g.visit):''
    preview.value={revision:g.revision,berthId,plannedBerthingAt:new Date(time).toISOString(),plannedUnberthingAt:new Date(time+duration).toISOString(),issue:issue||(!g.visit?'正在核对船舶条件':''),valid:!issue&&!!resource&&resource.statusCode==='AVAILABLE'&&resource.terminalStatusCode==='AVAILABLE'&&resource.portStatusCode==='ENABLED'&&x>=bounds.left+142&&x<=bounds.right&&y>=bounds.top+45&&y<=bounds.bottom}
  }
  function tick(){
    const g=gesture,host=scroll.value;if(!g?.active||!host)return
    const b=host.getBoundingClientRect()
    const dx=g.lastX>b.right-45?12:g.lastX<b.left+185?-12:0
    const dy=g.lastY>b.bottom-35?8:g.lastY<b.top+80?-8:0
    if(dx||dy){host.scrollLeft+=dx;host.scrollTop+=dy;update(g.lastX,g.lastY)}
    frame=requestAnimationFrame(tick)
  }
  function clear(){cancelAnimationFrame(frame);gesture?.request.abort();if(gesture?.target.hasPointerCapture(gesture.pointer))gesture.target.releasePointerCapture(gesture.pointer);gesture=undefined;preview.value=null;interacting.value=false}
  function start(event:PointerEvent,revision:BerthRevision){
    if(event.button!==0||!movable(revision)||!scroll.value)return
    clear();suppressClick=false
    const target=event.currentTarget as HTMLElement
    const g={revision,pointer:event.pointerId,x:event.clientX,y:event.clientY,lastX:event.clientX,lastY:event.clientY,scrollLeft:scroll.value.scrollLeft,target,active:false,request:new AbortController()} as NonNullable<typeof gesture>
    gesture=g;interacting.value=true
    void fetchBerthVisit(revision.appointmentId,g.request.signal).then(visit=>{if(gesture===g){g.visit=visit;if(g.active)update(g.lastX,g.lastY)}}).catch(()=>{})
    target.setPointerCapture(event.pointerId)
  }
  function move(event:PointerEvent){
    const g=gesture;if(!g||event.pointerId!==g.pointer)return
    g.lastX=event.clientX;g.lastY=event.clientY
    if(!g.active&&Math.hypot(event.clientX-g.x,event.clientY-g.y)<7)return
    if(!g.active){g.active=true;frame=requestAnimationFrame(tick)}
    event.preventDefault();update(event.clientX,event.clientY)
  }
  function end(event:PointerEvent){
    const g=gesture;if(!g||event.pointerId!==g.pointer)return
    const next=preview.value,revision=g.revision;suppressClick=g.active
    clear()
    if(next?.valid&&(next.berthId!==revision.berthId||Date.parse(next.plannedBerthingAt)!==Date.parse(revision.plannedBerthingAt)))onDrop(revision,next)
  }
  function cancel(){if(gesture?.active)suppressClick=true;clear()}
  function click(event:MouseEvent,select:()=>void){if(suppressClick){event.preventDefault();event.stopPropagation();suppressClick=false}else select()}
  function key(event:KeyboardEvent){if(event.key==='Escape'&&gesture){event.preventDefault();cancel()}}
  window.addEventListener('keydown',key)
  window.addEventListener('blur',cancel)
  onScopeDispose(()=>{clear();window.removeEventListener('keydown',key);window.removeEventListener('blur',cancel)})
  return {preview,dragging,interacting,movable,start,move,end,cancel,click}
}
