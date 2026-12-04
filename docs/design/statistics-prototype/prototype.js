/* 只读交互控制：统一查询→图形选择→明细→事实追溯，样例不进入正式API。
 * SVG只绘制数据几何；原生按钮、表格与焦点提供等价的键盘入口。
 */
(() => {
  const data=window.PQ_SCENARIOS,metrics=window.PQ_METRICS;
  const $=id=>document.getElementById(id);
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const paths={brand:'M2 8c4-8 8 8 12 0s6 0 8-4M2 14c4-8 8 8 12 0s6 0 8-4M2 20c4-8 8 8 12 0s6 0 8-4',home:'M3 10 12 3l9 7M5 9v12h5v-7h4v7h5V9',ship:'M3 16 12 12l9 4-3 5H6zM6 14V9h12v5M9 9V5h6v4M12 5V2M2 22c2-2 3 2 5 0s3 2 5 0 3 2 5 0 3 2 5 0',anchor:'M12 8v13M8 11h8M3 14v3c0 2 4 4 9 4s9-2 9-4v-3M1 16l2-2 2 2m14 0 2-2 2 2M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6',berth:'M3 21V9l9-6 9 6v12M3 9h18M8 21V11m8 10V11M2 21h20M12 3V1',document:'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h7',chart:'M4 21v-7h3v7zm6 0V8h3v13zm6 0V3h3v18z',info:'M12 11v6m0-10v.1M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0',download:'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',refresh:'M20 7v5h-5M4 17v-5h5M5 7a8 8 0 0 1 13-2l2 3M4 16l2 3a8 8 0 0 0 13-2',close:'M6 6 18 18M18 6 6 18',arrow:'M4 12h16m-6-6 6 6-6 6',left:'m14 6-6 6 6 6',right:'m10 6 6 6-6 6',clock:'M12 7v6l4 2M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0'};
  const icon=name=>`<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]??paths.info}"/></svg>`;
  document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
  const number=(value,digits=1)=>value===null?'—':Number(value).toLocaleString('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const date=value=>new Date(value+8*3600000).toISOString().slice(0,16).replace('T',' ');
  const hours=minutes=>number(minutes===null?null:minutes/60);
  const berthName=id=>data.berths.find(b=>b.id===id)?.name??'未安排泊位';
  const defaultQuery={from:'2026-11-28',to:'2026-12-04',ship:'',berth:'',unit:'stay'};
  const state={query:{...defaultQuery},view:'waiting',wait:'complete',drill:null,page:1,pageSize:10,mode:'normal',selectedId:null,record:'timeline'};
  let result,rows=[],generation=0,pending,toastTimer,dialogTrigger;
  const labelForUnit=()=>state.query.unit==='stay'?'段':'次到访';
  function notify(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3200)}
  function showDialog(id){dialogTrigger=document.activeElement;$(id).showModal()}
  function closeDialog(dialog){dialog.close();dialogTrigger?.focus({preventScroll:true})}
  function metric(label,value,unit,sample,symbol){return `<div class="metric"><span class="metric-symbol">${icon(symbol)}</span><span class="metric-label">${label}</span><div class="metric-value">${value}<small>${unit}</small>${sample?`<em>${sample}</em>`:''}</div></div>`}
  // 摘要只取全局查询范围；图形下钻保留背景总体，避免局部样本冒充全港。
  function renderSummary(){
    if(state.mode==='error'){$('summary').innerHTML=state.view==='waiting'?metric('已离锚平均等待','—','小时','','anchor')+metric('当前在锚','—','艘','','ship')+metric('泊位观测占用','—','%','','berth'):metric('平均靠泊偏差','—','分钟','','clock')+metric('按计划或提前','—','%','','berth')+metric('实际靠泊','—','次','','ship');return}
    if(state.view==='waiting'){
      const occupied=result.occupancy.reduce((sum,b)=>sum+b.minutes,0),den=result.denominator*result.occupancy.length/60000;
      $('summary').innerHTML=metric('已离锚平均等待',hours(result.averageWait),'小时',`${result.waits.length}${labelForUnit()}`,'anchor')+metric('当前在锚',String(result.active.length),'艘','截至12/04 16:00','ship')+metric('泊位观测占用',number(den?100*occupied/den:null),'%',`${result.occupancies.length}次靠泊`,'berth');
    } else $('summary').innerHTML=metric('平均靠泊偏差',result.averageDeviation===null?'—':`${result.averageDeviation>0?'+':''}${number(result.averageDeviation)}`,'分钟','','clock')+metric('按计划或提前',number(result.onTimePercent),'%',`${result.onTime}/${result.deviations.length}次`,'berth')+metric('实际靠泊',String(result.deviations.length),'次','按靠泊日统计','ship');
  }
  const isSelected=(type,value)=>state.drill?.type===type&&state.drill.value===value;
  function target(type,value,tip,content){return `<g class="chart-target${isSelected(type,value)?' is-selected':''}" role="button" tabindex="0" data-pick="${type}" data-value="${escape(value)}" data-tip="${escape(tip)}" aria-label="${escape(tip)}，查看明细" aria-pressed="${isSelected(type,value)}">${content}</g>`}
  const text=(x,y,value,anchor='start',className='axis-label')=>`<text x="${x}" y="${y}" text-anchor="${anchor}" class="${className}">${escape(value)}</text>`;
  const line=(x1,y1,x2,y2,className='grid-line')=>`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
  function emptyChart(message,retry=false){$('main-chart').innerHTML=`<div class="empty"><span>${escape(message)}</span>${retry?'<button class="secondary" data-retry>重新读取</button>':''}</div>`}
  function drawWaiting(w,h){
    const days=result.days,L=39,R=30,T=25,B=28,pw=w-L-R,ph=h-T-B;
    const max=Math.max(2,Math.ceil(Math.max(0,...days.map(d=>(d.minutes??0)/60))/2)*2),maxCount=Math.max(1,...days.map(d=>d.count));
    const x=i=>L+(i+.5)*pw/days.length,y=v=>T+ph-v/max*ph;
    let svg=text(0,12,'小时')+text(w,12,labelForUnit(),'end');
    for(let i=0;i<=4;i++){const value=max*i/4,py=y(value);svg+=line(L,py,w-R,py)+text(L-8,py+4,number(value,Number.isInteger(value)?0:1),'end')}
    const countStep=Math.max(1,Math.ceil(maxCount/4));
    for(let count=0;count<=maxCount;count+=countStep)svg+=text(w-R+8,T+ph-count/maxCount*ph+4,String(count));
    const step=days.length>10?Math.ceil(days.length/7):1;
    let path='',area='';
    days.forEach((d,i)=>{
      if(d.minutes===null){path+=' ';return}
      const previous=days[i-1];path+=`${!previous||previous.minutes===null?'M':'L'}${x(i)},${y(d.minutes/60)} `;
    });
    // 只连接连续样本；缺失日期不补零，不跨缺口画趋势。
    const groups=path.trim().split(/ (?=M)/);
    for(const group of groups){if(!group.trim())continue;const coords=[...group.matchAll(/[ML]([\d.]+),([\d.]+)/g)];if(coords.length>1)area+=`<path d="${group} L${coords.at(-1)[1]},${T+ph} L${coords[0][1]},${T+ph} Z" fill="#a3d7fb" opacity=".2"/>`}
    svg+=area;
    days.forEach((d,i)=>{const bh=d.count/maxCount*ph;svg+=`<rect class="sample-bar" x="${x(i)-Math.min(17,pw/days.length*.23)}" y="${T+ph-bh}" width="${Math.min(34,pw/days.length*.46)}" height="${bh}" rx="3"/>`});
    svg+=`<path d="${path.trim()}" fill="none" stroke="#0872dc" stroke-width="2.5"/>`;
    days.forEach((d,i)=>{
      const tip=`${d.date} · ${d.count}${labelForUnit()} · ${d.minutes===null?'无已离锚样本':`平均${hours(d.minutes)}小时`}`;
      svg+=target('date',d.date,tip,`<rect class="hit" x="${L+i*pw/days.length}" y="${T}" width="${pw/days.length}" height="${ph}" rx="4"/>${d.minutes===null?'':`<circle class="point" cx="${x(i)}" cy="${y(d.minutes/60)}" r="4.5"/>`}`);
      if(i%step===0||i===days.length-1)svg+=text(x(i),h-5,d.date.slice(5).replace('-','/'),'middle');
    });
    $('main-chart').innerHTML=`<svg viewBox="0 0 ${w} ${h}" aria-label="按离锚日统计的平均等待与样本数量">${svg}</svg>`;
  }
  function drawActive(w,h){
    const samples=result.active.slice().sort((a,b)=>b.minutes-a.minutes);
    if(!samples.length){emptyChart('当前范围没有在锚船舶');return}
    const L=95,R=53,T=11,B=25,ph=h-T-B,row=ph/samples.length,max=Math.ceil(Math.max(...samples.map(s=>s.minutes))/60/10)*10;
    let svg='';
    for(let i=0;i<=4;i++){const px=L+(w-L-R)*i/4;svg+=line(px,T,px,h-B)+text(px,h-5,number(max*i/4,0),'middle')}
    samples.forEach((s,i)=>{const y=T+i*row+row/2,bw=s.minutes/60/max*(w-L-R),tip=`${s.visit.ship} · ${s.anchorage} · 已等待${hours(s.minutes)}小时`;
      svg+=target('sample',s.key,tip,`<rect class="hit" x="0" y="${T+i*row}" width="${w}" height="${row}"/>${text(L-10,y+4,s.visit.ship,'end')}<rect x="${L}" y="${y-5}" width="${bw}" height="10" rx="3" fill="${i%2?'#38a8ee':'#137cdb'}"/><circle class="point" cx="${L+bw}" cy="${y}" r="3.5"/>${text(L+bw+8,y+4,hours(s.minutes))}`)});
    svg+=text(w,h-5,'小时','end');
    $('main-chart').innerHTML=`<svg viewBox="0 0 ${w} ${h}" aria-label="当前在锚船舶已等待时长">${svg}</svg>`;
  }
  function drawDeviations(w,h){
    const samples=result.deviations;
    if(!samples.length){emptyChart('该时段没有实际靠泊样本');return}
    const L=43,R=15,T=23,B=27,pw=w-L-R,ph=h-T-B;
    const min=Math.min(-30,Math.floor(Math.min(...samples.map(s=>s.minutes))/30)*30),max=Math.max(30,Math.ceil(Math.max(...samples.map(s=>s.minutes))/30)*30);
    const from=metrics.midnight(state.query.from),end=Math.min(metrics.midnight(state.query.to)+86400000,data.asOf),span=end-from;
    const x=time=>L+(time-from)/span*pw,y=n=>T+(max-n)/(max-min)*ph;
    let svg=text(0,12,'偏差 / 分钟');
    for(let n=min;n<=max;n+=30){const py=y(n);svg+=line(L,py,w-R,py)+text(L-7,py+4,n>0?`+${n}`:String(n),'end')}
    svg+=`<line x1="${L}" x2="${w-R}" y1="${y(0)}" y2="${y(0)}" stroke="#153a56" stroke-width="1.2"/>`;
    const days=result.days,step=days.length>8?Math.ceil(days.length/6):1;
    days.forEach((d,i)=>{if(i%step===0)svg+=text(x(metrics.midnight(d.date)+6*3600000),h-5,d.date.slice(5).replace('-','/'),'middle')});
    samples.forEach(s=>{const tip=`${s.visit.ship} · ${date(s.end)} · ${s.minutes>0?'延后':s.minutes<0?'提前':'按时'}${Math.abs(s.minutes)}分钟`;
      svg+=target('sample',s.key,tip,`<circle class="hit" cx="${x(s.end)}" cy="${y(s.minutes)}" r="14"/><circle class="point" cx="${x(s.end)}" cy="${y(s.minutes)}" r="5.5" style="fill:${s.minutes>0?'#174c9a':'#38a8ee'};stroke:#f8fcff;stroke-width:1.7"/>`)});
    $('main-chart').innerHTML=`<svg viewBox="0 0 ${w} ${h}" aria-label="实际靠泊相对执行版本计划的偏差">${svg}</svg>`;
  }
  // 两种分析主题共用筛选；每种图形明确自己的单位、基准和空状态。
  function renderCharts(){
    const execution=state.view==='execution',active=state.wait==='active';
    $('wait-switch').hidden=execution;$('unit').hidden=execution||active;
    $('main-title').textContent=execution?'靠泊计划偏差':active?'当前在锚等待':'等泊时长趋势';
    $('main-context').textContent=execution?`${state.query.from.slice(5)}—${state.query.to.slice(5)} · 按实际靠泊日`:active?'截至12/04 16:00':`${state.query.from.slice(5)}—${state.query.to.slice(5)} · 按${state.query.unit==='stay'?'离锚':'最后离锚'}日`;
    $('comparison-title').textContent=execution?'靠泊偏差分布':'泊位实际占用';
    $('comparison-unit').textContent=execution?'到访次数':'占用率';
    $('main-legend').innerHTML=execution?'<span><i class="sky"></i>提前 / 按时</span><span><i class="deep"></i>延后</span>':active?'<span><i></i>当前停留已等待</span>':`<span><i class="line"></i>平均等待</span><span><i></i>已离锚${labelForUnit()}</span>`;
    if(state.mode==='error'){emptyChart('统计暂未读取成功',true);$('comparison-chart').innerHTML='<div class="empty">未读取</div>';$('comparison-foot').textContent='';return}
    const w=Math.max(300,$('main-chart').clientWidth),h=Math.max(130,$('main-chart').clientHeight);
    if(execution)drawDeviations(w,h);else if(active)drawActive(w,h);else if(!result.waits.length)emptyChart('该时段没有已离锚样本');else drawWaiting(w,h);
    if(execution){
      const max=Math.max(1,...result.bins.map(b=>b.samples.length));
      $('comparison-chart').innerHTML=result.bins.map(b=>`<button class="distribution" data-pick="bin" data-value="${b.id}" aria-pressed="${isSelected('bin',b.id)}"><span>${b.label}</span><strong>${b.samples.length}</strong><span class="track"><i style="width:${b.samples.length/max*100}%"></i></span></button>`).join('');
      $('comparison-foot').textContent=`${result.deviations.length}次实际靠泊 · 0为计划时刻`;
    } else {
      $('comparison-chart').innerHTML=result.occupancy.map(b=>`<button class="resource" data-pick="berth" data-value="${b.id}" aria-pressed="${isSelected('berth',b.id)}"><span>${b.name}<strong>${number(b.percent)}<small>%</small></strong></span><span class="track"><i style="width:${Math.min(100,b.percent??0)}%"></i></span><small>${hours(b.minutes)}小时实际占用 · ${b.samples.length}次靠泊</small></button>`).join('');
      $('comparison-foot').textContent=`观测 ${date(metrics.midnight(state.query.from)).slice(5)} 至 ${date(result.observedEnd).slice(5)}`;
    }
  }
  // 图形选择只决定明细样本集合，不改写原始事实或后台状态。
  function allSamples(){
    if(state.mode==='error')return [];
    if(state.view==='execution')return result.deviations;
    if(state.drill?.type==='berth')return result.occupancies;
    return state.wait==='active'?result.active:result.waits;
  }
  function selectedSamples(){
    let samples=allSamples();const d=state.drill;
    if(d?.type==='date')samples=samples.filter(s=>s.date===d.value);
    if(d?.type==='berth')samples=samples.filter(s=>s.visit.berthId===d.value);
    if(d?.type==='bin')samples=result.bins.find(b=>b.id===d.value)?.samples??[];
    if(d?.type==='sample')samples=samples.filter(s=>s.key===d.value);
    return samples.slice().sort((a,b)=>(b.end??data.asOf)-(a.end??data.asOf)||a.key.localeCompare(b.key));
  }
  function selectionLabel(){const d=state.drill;if(!d)return '';if(d.type==='date')return d.value;if(d.type==='berth')return berthName(d.value);if(d.type==='bin')return result.bins.find(b=>b.id===d.value)?.label??'';return allSamples().find(s=>s.key===d.value)?.visit.ship??'所选样本'}
  function renderTable(){
    rows=selectedSamples();const d=state.drill,occupancy=d?.type==='berth',active=state.wait==='active'&&state.view==='waiting'&&!occupancy,execution=state.view==='execution';
    const maxPage=Math.max(1,Math.ceil(rows.length/state.pageSize));state.page=Math.min(state.page,maxPage);
    const start=(state.page-1)*state.pageSize,current=rows.slice(start,start+state.pageSize);
    $('sample-count').textContent=state.mode==='error'?'未读取':`${rows.length}条样本`;
    $('selection').innerHTML=d?`<button id="clear-selection" aria-label="清除图形筛选">${escape(selectionLabel())}${icon('close')}</button>`:'';
    $('return-chart').hidden=!d;$('clear-chart').hidden=!d;
    const headings=execution?['船舶 / 本次到访','执行基准','计划靠泊','实际靠泊','偏差（分钟）']:occupancy?['船舶 / 本次到访','泊位','实际靠泊','实际离泊','区间占用（小时）']:['船舶 / 本次到访','锚泊经历',active?'实际入锚':'开始等待',active?'观察时刻':'结束等待','等待（小时）'];
    $('table-head').innerHTML=`<tr>${headings.map((title,i)=>`<th style="width:${i===0?'26':i===1?'20':'18'}%">${title}</th>`).join('')}</tr>`;
    $('table-body').innerHTML=current.map(s=>{
      const v=s.visit,values=execution?[`V${v.executedPlan.version}`,date(s.start).slice(5),date(s.end).slice(5),`${s.minutes>0?'+':''}${number(s.minutes,0)}`]:occupancy?[berthName(v.berthId),date(v.berthed).slice(5),v.unberthed?date(v.unberthed).slice(5):'尚未离泊',hours(s.minutes)]:[s.anchorage,date(s.start).slice(5),date(s.end??data.asOf).slice(5),hours(s.minutes)];
      return `<tr><td><button data-visit="${v.id}" aria-label="查看${v.ship}的${v.callNo}">${escape(v.ship)}</button><span class="minor">${v.callNo}</span></td>${values.map(value=>`<td title="${escape(value)}">${escape(value)}</td>`).join('')}</tr>`;
    }).join('');
    $('empty').hidden=!!rows.length;$('empty').innerHTML=state.mode==='error'?'<span>明细未读取，尚不能导出</span><button class="secondary" data-retry>重新读取</button>':`<span>${d?'所选范围没有对应样本':'该范围没有统计样本'}</span>${d?'<button class="quiet" data-clear>返回全部样本</button>':''}`;
    $('table-unit').textContent=execution?'偏差基准：所执行的确认版本':occupancy?'占用时长已截取到查询时段':active?'当前等待快照 · 不计入已离锚平均值':state.query.unit==='stay'?'每次锚泊为一条样本':'同次到访合并锚泊时长';
    $('page-range').textContent=rows.length?`${start+1}–${start+current.length} / ${rows.length}`:'0 / 0';
    $('prev').disabled=state.page<=1;$('next').disabled=state.page>=maxPage;$('export').disabled=!rows.length||state.mode==='error';
  }
  function render(){renderSummary();renderCharts();renderTable();$('chart-tooltip').hidden=true}
  function compute(){const source=state.mode==='empty'?{...data,visits:[]}:data;result=metrics.query(source,state.query)}
  function reload(){
    const ticket=++generation;clearTimeout(pending);$('chart-tooltip').hidden=true;$('main-chart').classList.add('loading');$('export').disabled=true;$('content').setAttribute('aria-busy','true');document.querySelector('.analysis-grid').inert=true;document.querySelector('.samples').inert=true;
    pending=setTimeout(()=>{if(ticket!==generation)return;compute();render();$('main-chart').classList.remove('loading');$('content').setAttribute('aria-busy','false');document.querySelector('.analysis-grid').inert=false;document.querySelector('.samples').inert=false},180);
  }
  function pick(type,value){if(state.mode==='error')return;const focused=document.activeElement?.closest('[data-pick]');state.drill=isSelected(type,value)?null:{type,value};state.page=1;renderCharts();renderTable();$('sample-scroll').scrollTop=0;if(focused)document.querySelector(`[data-pick="${type}"][data-value="${CSS.escape(value)}"]`)?.focus({preventScroll:true})}
  function clearPick(){state.drill=null;state.page=1;renderCharts();renderTable()}
  function syncQueryInputs(){for(const key of ['from','to'])$(key).value=state.query[key];$('ship-filter').value=state.query.ship;$('berth-filter').value=state.query.berth;$('unit').value=state.query.unit}
  function commitQuery(){
    const from=$('from').value,to=$('to').value;
    let error='';if(!from||!to)error='请选择完整的起止日期。';else if(from>to)error='开始日期不能晚于结束日期。';else if(to>'2026-12-04')error='结束日期不能晚于观察日期12月4日。';else if((metrics.midnight(to)-metrics.midnight(from))/86400000>365)error='一次查询最多选择366天。';
    $('query-error').textContent=error;$('query-error').hidden=!error;if(error)return;
    state.query={from,to,ship:$('ship-filter').value,berth:$('berth-filter').value,unit:$('unit').value};state.drill=null;state.page=1;
    document.querySelectorAll('[data-days]').forEach(b=>b.setAttribute('aria-pressed',String(to==='2026-12-04'&&metrics.midnight(to)-metrics.midnight(from)===(Number(b.dataset.days)-1)*86400000)));reload();
  }
  // 详情按原型ID定位同次到访；不按船名跳到真实库中另一航次。
  function openVisit(id,record='timeline'){
    const visit=data.visits.find(v=>v.id===id);if(!visit)return;
    state.selectedId=id;state.record=record;$('visit-title').textContent=visit.ship;$('visit-code').textContent=visit.callNo;renderVisit();showDialog('visit-dialog');
  }
  const facts=pairs=>`<dl class="record-facts">${pairs.map(([label,value])=>`<dt>${label}</dt><dd>${escape(value)}</dd>`).join('')}</dl>`;
  function renderVisit(){
    const v=data.visits.find(v=>v.id===state.selectedId);if(!v)return;
    document.querySelectorAll('[data-record]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.record===state.record)));
    if(state.record==='appointment'){$('visit-content').innerHTML=facts([['预约编号',v.appointmentNo],['本次到访',v.callNo],['申请到港',date(v.requested)],['提交时间',date(v.submitted)],['批准时间',date(v.approved)],['当前情况',metrics.visitStatus(v)]]);return}
    if(state.record==='plan'){$('visit-content').innerHTML=v.executedPlan?facts([['泊位',berthName(v.berthId)],['执行版本',`V${v.executedPlan.version}`],['确认时间',date(v.executedPlan.confirmed)],['计划靠泊',date(v.executedPlan.berthing)],['计划离泊',date(v.executedPlan.unberthing)],['后续安排',v.latestPlan?`V${v.latestPlan.version}于${date(v.latestPlan.confirmed)}调整计划离泊；靠泊执行基准保留V1`:'无后续版本']]):'<div class="empty">尚未执行靠泊计划</div>';return}
    if(state.record==='events'){
      const events=v.stays.flatMap(s=>[[`${s.anchorage} · 入锚`,s.entered],[`${s.anchorage} · 离锚`,s.left]]).concat([['实际进港',v.portEntered],['实际靠泊',v.berthed],['实际离泊',v.unberthed]]).filter(([,time])=>time!==null).sort((a,b)=>a[1]-b[1]);
      $('visit-content').innerHTML=facts(events.map(([name,time])=>[name,date(time)]));return;
    }
    const wait=v.stays.reduce((sum,s)=>sum+((s.left??data.asOf)-s.entered)/60000,0);
    const records=[['预约提交',v.submitted,v.appointmentNo],['审核批准',v.approved,'允许后续办理'],...v.stays.flatMap(s=>[['实际入锚',s.entered,s.anchorage],...(s.left?[['实际离锚',s.left,s.anchorage]]:[])])];
    if(v.executedPlan)records.push(['计划确认',v.executedPlan.confirmed,`${berthName(v.berthId)} · 执行V${v.executedPlan.version}`]);
    for(const [label,key] of [['实际进港','portEntered'],['实际靠泊','berthed'],['实际离泊','unberthed']])if(v[key])records.push([label,v[key],key==='berthed'?`相对计划${v.berthed-v.executedPlan.berthing>0?'延后':'提前或按时'} ${Math.abs((v.berthed-v.executedPlan.berthing)/60000)}分钟`:'已发生事实']);
    records.sort((a,b)=>a[1]-b[1]);
    $('visit-content').innerHTML=`<div class="detail-stat"><strong>${hours(wait)}<small>小时</small></strong><span>${v.stays.length?`本次到访${v.stays.length}段锚泊${v.stays.some(s=>!s.left)?' · 包含当前等待':''}`:'直接进港 · 无锚泊经历'}</span></div><ol class="visit-timeline">${records.map(([label,time,description])=>`<li><strong>${label}</strong><time>${date(time)}</time><small>${escape(description)}</small></li>`).join('')}</ol>`;
  }
  function exportRows(){
    if(!rows.length||state.mode==='error')return;
    const quote=value=>{let s=String(value??'');if(typeof value==='string'&&/^[=+@-]/.test(s))s="'"+s;return `"${s.replace(/"/g,'""')}"`};
    const lines=[['船名','到访编号','样本编号','统计类型','开始时间','结束时间','时长或偏差(分钟)','泊位','执行版本']];
    const type=state.view==='execution'?'靠泊偏差':state.drill?.type==='berth'?'实际占用':state.wait==='active'?'当前等待':state.query.unit==='stay'?'分段等待':'到访累计';
    rows.forEach(s=>lines.push([s.visit.ship,s.visit.callNo,s.key,type,date(s.start),s.end?date(s.end):date(data.asOf),s.minutes,berthName(s.visit.berthId),s.visit.executedPlan?`V${s.visit.executedPlan.version}`:'']));
    const blob=new Blob(['\ufeff'+lines.map(row=>row.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`PortQueue-${type}-${state.query.from}-${state.query.to}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notify(`已导出当前范围全部${rows.length}条明细`);
  }
  function tip(target){const box=target.getBoundingClientRect(),el=$('chart-tooltip');el.textContent=target.dataset.tip;el.hidden=false;el.style.left=`${Math.max(12,Math.min(innerWidth-el.offsetWidth-16,box.x+box.width/2-el.offsetWidth/2))}px`;el.style.top=`${Math.max(12,box.y-el.offsetHeight-8)}px`}
  $('query').addEventListener('submit',event=>{event.preventDefault();commitQuery()});
  $('unit').addEventListener('change',()=>{state.query.unit=$('unit').value;clearPick();reload()});
  $('export').addEventListener('click',exportRows);
  $('reset').addEventListener('click',()=>{state.query={...defaultQuery};state.view='waiting';state.wait='complete';state.mode='normal';$('preview-state').value='normal';$('query-error').hidden=true;state.drill=null;state.page=1;syncQueryInputs();syncTabs();reload()});
  $('about').addEventListener('click',()=>showDialog('about-dialog'));
  $('definition').addEventListener('click',()=>showDialog('definition-dialog'));
  $('preview-state').addEventListener('change',()=>{state.mode=$('preview-state').value;state.drill=null;state.page=1;reload()});
  $('prev').addEventListener('click',()=>{state.page--;renderTable();$('sample-scroll').scrollTop=0});
  $('next').addEventListener('click',()=>{state.page++;renderTable();$('sample-scroll').scrollTop=0});
  $('clear-chart').addEventListener('click',clearPick);$('return-chart').addEventListener('click',clearPick);
  function syncTabs(){document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===state.view)));document.querySelectorAll('[data-wait]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.wait===state.wait)))}
  document.addEventListener('click',event=>{
    const button=event.target.closest('button,[data-pick]');if(!button)return;
    if(button.dataset.close!==undefined){closeDialog(button.closest('dialog'));return}
    if(button.dataset.pick){pick(button.dataset.pick,button.dataset.value);return}
    if(button.dataset.view){state.view=button.dataset.view;state.drill=null;state.page=1;syncTabs();render();return}
    if(button.dataset.wait){state.wait=button.dataset.wait;state.drill=null;state.page=1;syncTabs();render();return}
    if(button.dataset.days){$('to').value='2026-12-04';$('from').value=metrics.dayKey(metrics.midnight('2026-12-04')-(Number(button.dataset.days)-1)*86400000);commitQuery();return}
    if(button.dataset.visit){openVisit(button.dataset.visit);return}
    if(button.dataset.record){state.record=button.dataset.record;renderVisit();return}
    if(button.dataset.section){if(!state.selectedId){notify('先从统计明细选择一次到访，再查看对应记录');return}const record={'进港预约':'appointment','泊位计划':'plan','进出港记录':'events','锚地排队':'events','总览':'timeline'}[button.dataset.section];openVisit(state.selectedId,record);return}
    if(button.dataset.clear!==undefined||button.id==='clear-selection'){clearPick();return}
    if(button.dataset.retry!==undefined){state.mode='normal';$('preview-state').value='normal';reload()}
  });
  document.addEventListener('keydown',event=>{const target=event.target.closest('g[data-pick]');if(target&&(event.key==='Enter'||event.key===' ')){event.preventDefault();pick(target.dataset.pick,target.dataset.value)}});
  document.addEventListener('pointerover',event=>{const target=event.target.closest('[data-tip]');if(target)tip(target)});
  document.addEventListener('pointerout',event=>{if(event.target.closest('[data-tip]'))$('chart-tooltip').hidden=true});
  document.addEventListener('focusin',event=>{const target=event.target.closest('[data-tip]');if(target)tip(target)});
  document.addEventListener('focusout',()=>$('chart-tooltip').hidden=true);
  document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('cancel',event=>{event.preventDefault();closeDialog(dialog)}));
  $('ship-filter').innerHTML+=[...data.ships].sort((a,b)=>a.localeCompare(b,'zh')).map(ship=>`<option>${escape(ship)}</option>`).join('');
  $('berth-filter').innerHTML+=data.berths.map(b=>`<option value="${b.id}">${b.name}</option>`).join('');
  compute();render();new ResizeObserver(()=>{if(!$('content').getAttribute('aria-busy')||$('content').getAttribute('aria-busy')==='false')renderCharts()}).observe($('main-chart'));
  // 可核查接口仅暴露原型状态快照，不提供任何写入正式业务的入口。
  window.PQ_STATS_APP={read:()=>({state:JSON.parse(JSON.stringify(state)),rows:rows.map(s=>({key:s.key,visitId:s.visit.id,minutes:s.minutes})),result})};
})();
