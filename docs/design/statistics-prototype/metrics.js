/* 原型统一统计口径：所有图形、指标、明细和CSV共享同一批派生样本。
 * 日期为北京时间、结束日包含在输入中，计算改为[from,to)；实际占用截到asOf。
 */
(() => {
  const dayMs=86400000;
  const dayKey = time => new Date(time+8*3600000).toISOString().slice(0,10);
  const midnight = day => Date.parse(`${day}T00:00:00+08:00`);
  const inRange = (time,query) => time>=query.from&&time<query.to;
  const mean = values => values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
  const round = n => Math.round(n*10)/10;
  const visitStatus = v => v.unberthed?'已完成':v.berthed?'在泊':v.portEntered?'待靠泊':'在锚';
  function query(data,options) {
    const from=midnight(options.from),to=midnight(options.to)+dayMs;
    const range={from,to};
    const visits=data.visits.filter(v=>(!options.ship||v.ship===options.ship)&&(!options.berth||v.berthId===options.berth));
    const complete=visits.flatMap(v=>v.stays.filter(s=>s.left!==null&&s.left<=data.asOf&&inRange(s.left,range)).map(s=>({key:s.id,visit:v,date:dayKey(s.left),minutes:(s.left-s.entered)/60000,start:s.entered,end:s.left,anchorage:s.anchorage})));
    const cumulative=visits.flatMap(v=>{
      if(!v.stays.length||v.stays.some(s=>!s.left||s.left>data.asOf))return [];
      const last=Math.max(...v.stays.map(s=>s.left));
      return inRange(last,range)?[{key:v.id,visit:v,date:dayKey(last),minutes:v.stays.reduce((sum,s)=>sum+s.left-s.entered,0)/60000,start:Math.min(...v.stays.map(s=>s.entered)),end:last,anchorage:v.stays.length>1?`${v.stays.length}段锚泊`:v.stays[0].anchorage}]:[];
    });
    // 快照口径不套用离锚日期，也不受趋势下钻日期影响。
    const active=visits.flatMap(v=>v.stays.filter(s=>s.entered<=data.asOf&&(!s.left||s.left>data.asOf)).map(s=>({key:s.id,visit:v,date:dayKey(s.entered),minutes:(data.asOf-s.entered)/60000,start:s.entered,end:null,anchorage:s.anchorage})));
    const deviations=visits.filter(v=>v.berthed!==null&&v.berthed<=data.asOf&&inRange(v.berthed,range)&&v.executedPlan).map(v=>({key:v.id,visit:v,date:dayKey(v.berthed),minutes:(v.berthed-v.executedPlan.berthing)/60000,start:v.executedPlan.berthing,end:v.berthed}));
    const observedEnd=Math.min(to,data.asOf),denominator=Math.max(0,observedEnd-from);
    const occupancies=visits.filter(v=>v.berthed!==null&&v.berthed<observedEnd&&(v.unberthed??data.asOf)>from).map(v=>({key:v.id,visit:v,date:dayKey(v.berthed),start:Math.max(v.berthed,from),end:Math.min(v.unberthed??data.asOf,observedEnd),minutes:(Math.min(v.unberthed??data.asOf,observedEnd)-Math.max(v.berthed,from))/60000}));
    const occupancy=data.berths.filter(b=>!options.berth||b.id===options.berth).map(b=>{const samples=occupancies.filter(s=>s.visit.berthId===b.id);return {...b,samples,minutes:samples.reduce((a,s)=>a+s.minutes,0),percent:denominator?100*samples.reduce((a,s)=>a+s.minutes*60000,0)/denominator:null}});
    const waits=options.unit==='visit'?cumulative:complete;
    const days=[];
    for(let d=from;d<Math.min(to,data.asOf+1);d+=dayMs){const key=dayKey(d),samples=waits.filter(s=>s.date===key);days.push({date:key,count:samples.length,minutes:mean(samples.map(s=>s.minutes))})}
    const onTime=deviations.filter(s=>s.minutes<=0).length;
    const bins=[{id:'early',label:'提前超过30分钟',match:n=>n< -30},{id:'ontime',label:'提前0—30分钟 / 按时',match:n=>n>=-30&&n<=0},{id:'slight',label:'延后1—30分钟',match:n=>n>0&&n<=30},{id:'late',label:'延后31—60分钟',match:n=>n>30&&n<=60},{id:'long',label:'延后超过60分钟',match:n=>n>60}].map(b=>({...b,samples:deviations.filter(s=>b.match(s.minutes))}));
    return {visits,complete,cumulative,active,deviations,occupancies,occupancy,waits,days,bins,observedEnd,denominator,
      averageWait:mean(waits.map(s=>s.minutes)),averageDeviation:mean(deviations.map(s=>s.minutes)),
      onTimePercent:deviations.length?100*onTime/deviations.length:null,onTime,round};
  }
  window.PQ_METRICS={query,dayKey,midnight,mean,round,visitStatus};
})();
