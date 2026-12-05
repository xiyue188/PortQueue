<script setup lang="ts">
// 图表只接收既有统计结果的投影。离页停止工作；按需加载失败可原位重试。
import {nextTick,onMounted,onScopeDispose,ref,watch} from 'vue'
import type {EChartsCoreOption,EChartsType} from 'echarts/core'
const props=defineProps<{option:EChartsCoreOption;active:boolean;label:string;minHeight?:number}>()
const emit=defineEmits<{pick:[type:'date'|'sample',value:string]}>()
const host=ref<HTMLDivElement>(),error=ref(''),loading=ref(false)
let chart:EChartsType|undefined,observer:ResizeObserver|undefined,generation=0,disposed=false
async function render(){
  if(!props.active||!host.value||disposed)return
  const ticket=++generation;loading.value=true;error.value=''
  try{
    const [core,charts,components,renderers]=await Promise.all([import('echarts/core'),import('echarts/charts'),import('echarts/components'),import('echarts/renderers')])
    if(disposed||ticket!==generation||!props.active||!host.value)return
    core.use([charts.LineChart,charts.BarChart,charts.ScatterChart,components.GridComponent,components.TooltipComponent,components.MarkLineComponent,renderers.CanvasRenderer])
    if(!chart){chart=core.init(host.value,undefined,{renderer:'canvas'});chart.on('click',event=>{const data=event.data as {pickType?:'date'|'sample';pickValue?:string}|undefined;if(data?.pickType&&data.pickValue)emit('pick',data.pickType,data.pickValue)})}
    chart.setOption(props.option,{notMerge:true});chart.resize()
  }catch{if(ticket===generation)error.value='图表暂未加载成功。'}
  finally{if(ticket===generation)loading.value=false}
}
onMounted(()=>{observer=new ResizeObserver(()=>{if(props.active)chart?.resize()});if(host.value)observer.observe(host.value);void render()})
watch(()=>[props.option,props.active,props.minHeight],async()=>{if(!props.active){generation++;chart?.hideLoading();return}await nextTick();void render()})
onScopeDispose(()=>{disposed=true;generation++;observer?.disconnect();chart?.dispose()})
</script>
<template>
  <div class="stats-chart-frame" :aria-label="label" role="img" :aria-busy="loading">
    <div ref="host" class="stats-chart-canvas" :style="minHeight?{minHeight:`${minHeight}px`}:undefined" aria-hidden="true"></div>
    <div v-if="error" class="stats-chart-message" role="alert"><span>{{error}}</span><button class="button" @click="render">重新加载图表</button></div>
    <span v-else-if="loading" class="stats-chart-loading" role="status">正在加载图表…</span>
  </div>
</template>
