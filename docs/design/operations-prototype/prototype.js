/* 6A原型控制层：下一待办由事实推导，登记需预览确认；只更新内存，不发送API、不模拟身份认证。 */
'use strict';
(() => {
 const $=id=>document.getElementById(id), source=window.operationsScenario;
 let visits=structuredClone(source.visits),selected=visits[0].id,filter='all',page=0,role='DISPATCHER',pending=null,trigger=null,toast;
 let formVisit='',formAction='';
 const berths=['综合泊位','集装箱1号泊位','集装箱2号泊位'];
 const now=Date.parse(source.now),names={SUBMITTED:'预约提交',APPROVED:'预约批准',CONFIRMED:'计划确认',ANCHORAGE_ENTER:'实际入锚',ANCHORAGE_LEAVE:'实际离锚',PORT_ENTER:'实际进港',BERTHING:'实际靠泊',UNBERTHING:'实际离泊'};
 const paths={brand:'M3 8c4-5 7-5 11-1s6 4 9-1M3 14c4-5 7-5 11-1s6 4 9-1M3 20c4-5 7-5 11-1s6 4 9-1',home:'M3 10 12 3l9 7M5 9v12h5v-7h4v7h5V9',ship:'M3 16 12 12l9 4-3 5H6zM6 14V9h12v5M9 9V5h6v4M12 5V2',anchor:'M12 8v13M8 11h8M3 14v3c0 2 4 4 9 4s9-2 9-4v-3M1 16l2-2 2 2m14 0 2-2 2 2M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6',berth:'M3 21V9l9-6 9 6v12M3 9h18M8 21V11m8 10V11M2 21h20',document:'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h7',chart:'M4 21v-7h3v7zm6 0V8h3v13zm6 0V3h3v18z',search:'M16 16l5 5M18 10a8 8 0 1 0-16 0 8 8 0 0 0 16 0',arrow:'M4 12h16m-6-6 6 6-6 6',refresh:'M20 7v5h-5M4 17v-5h5M5 7a8 8 0 0 1 13-2l2 3M4 16l2 3a8 8 0 0 0 13-2',clock:'M12 7v6l4 2M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0'};
 const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.document}"/></svg>`;
 document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const local=t=>new Date(Date.parse(t)+8*3600000).toISOString().slice(0,16),full=t=>t?local(t).slice(5).replace('T',' '):'未登记',hm=t=>t?local(t).slice(11):'未登记';
 const current=()=>visits.find(v=>v.id===selected),event=(v,type)=>v.events.find(e=>e[0]===type);
 function stage(v){return event(v,'UNBERTHING')?'done':event(v,'BERTHING')?'leave':event(v,'PORT_ENTER')?'berth':'port'}
 const stageName=v=>({done:'已完成',leave:'在泊作业',berth:'待靠泊',port:'待进港'}[stage(v)]);
 // 下一步只由实际事件和前置条件决定，不从计划时刻推断完成。
 function next(v){
  if(stage(v)==='done')return {title:'登记完成',code:null};
  if(v.anchor&&!event(v,'ANCHORAGE_LEAVE'))return {title:'先登记实际离锚',link:'锚地排队',reason:'仍在'+v.anchor};
  if(stage(v)==='port')return {title:'进港登记',code:'PORT_ENTER'};
  if(stage(v)==='berth'&&!v.berth)return {title:'先确认泊位安排',link:'泊位计划',reason:'尚无适用的确认版本'};
  return stage(v)==='berth'?{title:'靠泊登记',code:'BERTHING'}:{title:'离泊登记',code:'UNBERTHING'};
 }
 function facts(v){return [['SUBMITTED',v.submitted],['APPROVED',v.approved],...(v.confirmed?[['CONFIRMED',v.confirmed]]:[]),...v.events].sort((a,b)=>Date.parse(a[1])-Date.parse(b[1]));}
 function notify(message){clearTimeout(toast);$('feedback').textContent=message;$('feedback').hidden=false;toast=setTimeout(()=>$('feedback').hidden=true,4500)}
 function open(id){trigger=document.activeElement;$(id).showModal()}
 function close(dialog){dialog.close();pending=null;trigger?.focus({preventScroll:true})}
 document.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>close(button.closest('dialog'))));
 document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('cancel',e=>{e.preventDefault();close(dialog)}));
 function list(){
  const q=$('search').value.trim().toLowerCase();return visits.filter(v=>(filter==='all'||stage(v)===filter)&&(!q||(v.ship+' '+v.id).toLowerCase().includes(q)));
 }
 function render({keepSelection=false}={}){
  const items=list(),pages=Math.max(1,Math.ceil(items.length/4));page=Math.min(page,pages-1);
  // 保存后保留正在办理的到访；用户主动改变查询条件时才重新选择。
  if(!keepSelection&&!items.some(v=>v.id===selected))selected=items[0]?.id??'';
  $('total').textContent=items.length+' 艘次';$('page').textContent=`${page+1} / ${pages}`;$('prev').disabled=page===0;$('next').disabled=page+1>=pages;
  $('tasks').innerHTML=items.slice(page*4,page*4+4).map(v=>`<button class="task" data-id="${v.id}" aria-pressed="${selected===v.id}"><strong>${icon('ship')}${v.ship}</strong><small>${v.id}</small><span class="task-bottom"><span class="state">${stageName(v)}</span><span class="${stage(v)==='leave'&&Date.parse(v.planEnd)<now?'late':''}">${stage(v)==='leave'&&Date.parse(v.planEnd)<now?'计划离泊已过':v.anchor&&!event(v,'ANCHORAGE_LEAVE')?'等候离锚':v.berth||'待安排泊位'}</span></span></button>`).join('');
  if(!items.length)$('tasks').innerHTML='<p class="task-empty">没有符合条件的到访</p>';
  $('selected-work').hidden=!current();$('empty').hidden=!!current();
  $('scope-label').textContent=role==='REVIEWER'?'只读查看':'';
  document.querySelectorAll('[data-filter]').forEach(b=>{const f=b.dataset.filter;const count=visits.filter(v=>f==='all'||stage(v)===f).length;b.innerHTML=({all:'全部',port:'待进港',berth:'待靠泊',leave:'在泊',done:'已完成'}[f])+`<span>${count}</span>`});
  document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter===filter)));
  if(!current())return;
  const v=current(),action=next(v),records=facts(v);
  $('call').textContent=v.id;$('ship').textContent=v.ship;$('ship-meta').textContent=`${v.type} · 船长 ${v.length} m · 吃水 ${v.draft} m`;$('stage').textContent=stageName(v);$('anchor-link').hidden=!v.anchor;
  $('route').innerHTML=['PORT_ENTER','BERTHING','UNBERTHING'].map((type,i)=>{const fact=event(v,type),active=action.code===type;return `<button class="route-step ${fact?'done':''} ${active?'current':''}" data-node="${type}"><span class="orb">${icon(['ship','berth','anchor'][i])}</span><strong>${['进港','靠泊','离泊'][i]}</strong><small>${fact?hm(fact[1]):'未登记'}</small></button>`}).join('');
  renderHandling(v,action);
  $('timeline').innerHTML=records.map((r,i)=>`<button class="fact-node" data-fact="${i}"><i></i><strong>${names[r[0]]}</strong><span>${full(r[1])}</span></button>`).join('');
  $('fact-summary').textContent=`${records.length} 条记录 · ${v.anchor?'经锚地等泊':'直接进港'}`;
  $('comparison').innerHTML=`<table><thead><tr><th>作业节点</th><th>计划</th><th>实际</th></tr></thead><tbody><tr><td>靠泊</td><td>${v.planStart?full(v.planStart):'未安排'}</td><td>${full(event(v,'BERTHING')?.[1])}</td></tr><tr><td>离泊</td><td>${v.planEnd?full(v.planEnd):'未安排'}</td><td>${full(event(v,'UNBERTHING')?.[1])}</td></tr></tbody></table>`;
 }
 $('tasks').addEventListener('click',e=>{const b=e.target.closest('[data-id]');if(b){selected=b.dataset.id;render()}});
 document.querySelectorAll('[data-filter]').forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;page=0;render()}));
 $('search').addEventListener('input',e=>{if(e.isComposing)return;page=0;render()});$('search').addEventListener('compositionend',()=>{page=0;render()});
 $('prev').onclick=()=>{page--;render()};$('next').onclick=()=>{page++;render()};$('clear-search').onclick=()=>{filter='all';$('search').value='';render()};
 $('facts-tab').onclick=()=>{$('facts-tab').setAttribute('aria-pressed','true');$('plan-tab').setAttribute('aria-pressed','false');$('timeline').hidden=false;$('comparison').hidden=true};
 $('plan-tab').onclick=()=>{$('facts-tab').setAttribute('aria-pressed','false');$('plan-tab').setAttribute('aria-pressed','true');$('timeline').hidden=true;$('comparison').hidden=false};
 function detail(title,html){$('detail-title').textContent=title;$('detail-content').innerHTML=html;open('detail-dialog')}
 function showFact(record){const v=current();detail(v.ship+' · '+names[record[0]],`<dl><dt>发生时刻</dt><dd>${full(record[1])}</dd><dt>本次到访</dt><dd>${v.id}</dd><dt>关联记录</dt><dd>${record[0]==='CONFIRMED'?v.berth+' · V'+v.version:['BERTHING','UNBERTHING'].includes(record[0])?v.berth+' · 执行版本 V'+v.version:names[record[0]]}</dd><dt>记录说明</dt><dd>${esc(record[2]||'按对应业务记录还原')}</dd></dl>`)}
 $('timeline').onclick=e=>{const node=e.target.closest('[data-fact]');if(node)showFact(facts(current())[Number(node.dataset.fact)])};
 $('route').onclick=e=>{const node=e.target.closest('[data-node]');if(!node)return;const fact=event(current(),node.dataset.node);if(fact)showFact(fact);else if(next(current()).code===node.dataset.node&&role!=='REVIEWER')record();else detail(names[node.dataset.node],'<p>此节点尚未发生。请按当前待办顺序办理。</p>')};
 $('history').onclick=()=>detail(current().ship+' · 全部记录',facts(current()).map(r=>`<details><summary>${full(r[1])} · ${names[r[0]]}</summary><p>${esc(r[2]||'对应本次到访 '+current().id)}</p></details>`).join(''));
 function related(name){const v=current();if(!v)return;
  const body=name==='进港预约'?`<dl><dt>船舶</dt><dd>${v.ship}</dd><dt>审核结果</dt><dd>已批准</dd><dt>批准时间</dt><dd>${full(v.approved)}</dd><dt>到访编号</dt><dd>${v.id}</dd></dl>`:name==='泊位计划'?v.berth?`<dl><dt>泊位</dt><dd>${v.berth}</dd><dt>确认版本</dt><dd>V${v.version}</dd><dt>计划靠泊</dt><dd>${full(v.planStart)}</dd><dt>计划离泊</dt><dd>${full(v.planEnd)}</dd></dl>`:'<p>尚未确认泊位安排。</p>':name==='锚地排队'?v.anchor?`<dl><dt>锚地</dt><dd>${v.anchor}</dd><dt>实际入锚</dt><dd>${full(event(v,'ANCHORAGE_ENTER')?.[1])}</dd><dt>实际离锚</dt><dd>${full(event(v,'ANCHORAGE_LEAVE')?.[1])}</dd></dl><p>实际离锚在锚地工作区办理。</p>`:'<p>本次到访直接进港，没有锚地停留记录。</p>':'<p>此入口将在真实模块接入后定位到同一次到访。</p>';
  detail(v.ship+' · '+name,body);
 }
 document.querySelectorAll('[data-link]').forEach(b=>b.onclick=()=>related(b.dataset.link));
 // 现场占用只由实际靠泊/离泊决定；点泊位选择船舶，不登记或改计划。
 function occupant(berth){return visits.find(v=>v.berth===berth&&event(v,'BERTHING')&&!event(v,'UNBERTHING'))}
 function difference(actual,planned){
  if(!actual||!planned)return '';
  const minutes=Math.round((Date.parse(actual)-Date.parse(planned))/60000);
  return minutes===0?'与计划一致':`${minutes<0?'提前':'延后'} ${Math.abs(minutes)} 分钟`;
 }
 function duration(from,to){const minutes=Math.max(0,Math.round((Date.parse(to)-Date.parse(from))/60000));return `${Math.floor(minutes/60)}小时${minutes%60?minutes%60+'分':''}`}
 function renderHandling(v,action){
  $('next-title').textContent=action.title;
  $('scope-hint').textContent=v.berth?`${v.berth} · V${v.version}`:'尚无泊位安排';
  $('registration-context').textContent=stage(v)==='leave'?`已靠泊 ${full(event(v,'BERTHING')[1])} · 已停靠 ${duration(event(v,'BERTHING')[1],source.now)}`:stage(v)==='berth'?`已进港 ${hm(event(v,'PORT_ENTER')[1])} · ${v.planStart?'计划靠泊 '+full(v.planStart):'等待确认安排'}`:stage(v)==='done'?`实际离泊 ${full(event(v,'UNBERTHING')[1])}`:v.anchor?`${v.anchor} · ${event(v,'ANCHORAGE_LEAVE')?'已离锚 '+hm(event(v,'ANCHORAGE_LEAVE')[1]):'尚未离锚'}`:'直接进港 · 预约已批准';
  $('entry-form').hidden=!action.code;
  $('blocked-action').hidden=!action.link;
  $('completion').hidden=stage(v)!=='done';
  $('restriction').textContent=action.reason||'';
  $('resolve').textContent='前往'+(action.link||'');
  // 只读用户仍可回查前置记录，不能提交登记。
  for(const el of $('entry-form').querySelectorAll('input,button'))el.disabled=role==='REVIEWER';
  if(formVisit!==v.id||formAction!==action.code){$('event-time').value=local(source.now);$('remark').value='';$('record-error').textContent='';pending=null;formVisit=v.id;formAction=action.code}
  $('entry-impact').textContent=action.code==='BERTHING'?'确认后开始实际占用':action.code==='UNBERTHING'?'确认后结束实际占用':action.code==='PORT_ENTER'?'确认后进入待靠泊':'';
  if(stage(v)==='done')$('completion-summary').textContent=`${v.berth} · 实际停靠 ${duration(event(v,'BERTHING')[1],event(v,'UNBERTHING')[1])}`;
  $('next-vessel').disabled=!visits.some(other=>other.id!==v.id&&next(other).code);
  $('occupied-count').textContent=berths.filter(b=>occupant(b)).length+' / '+berths.length+' 已占用';
  $('berth-board').innerHTML=berths.map(b=>{const ship=occupant(b),planned=v.berth===b&&!ship&&!event(v,'UNBERTHING');return `<button class="berth-slot ${ship?'occupied':''} ${v.berth===b?'selected':''}" data-berth="${b}" aria-label="${b}，${ship?ship.ship+'，已占用':'未占用'}"><span class="quay"><strong>${b.replace('泊位','')}</strong><small>${ship?'实际在泊':'未占用'}</small></span><span class="water"><span class="vessel ${ship?'moored':planned?'reserved':''}">${icon('ship')}<span>${ship?ship.ship:planned?'本船计划靠泊':'查看泊位'}</span></span></span></button>`}).join('');
  $('inline-comparison').innerHTML=['BERTHING','UNBERTHING'].map((type,i)=>{const actual=event(v,type)?.[1],planned=i?v.planEnd:v.planStart;const delta=actual?difference(actual,planned):planned&&Date.parse(planned)<now?'已过计划时刻，待登记':'';return `<div class="compare-row"><strong>${i?'离泊':'靠泊'}</strong><span><small>计划</small>${planned?full(planned):'未安排'}</span><span><small>实际</small>${actual?full(actual):'未登记'}</span><em class="${!actual&&planned&&Date.parse(planned)<now?'delayed':''}">${delta}</em></div>`}).join('');
  updateDifference();
 }
 function updateDifference(){const v=current();if(!v)return;const action=next(v);const planned=action.code==='BERTHING'?v.planStart:action.code==='UNBERTHING'?v.planEnd:null;const time=$('event-time').value;const valid=time&&Number.isFinite(Date.parse(time+':00+08:00'));$('time-difference').textContent=planned&&valid?difference(time+':00+08:00',planned):''}
 $('berth-board').onclick=e=>{const slot=e.target.closest('[data-berth]');if(!slot)return;const b=slot.dataset.berth,v=occupant(b);if(v){selected=v.id;render({keepSelection:true})}else detail(b,`<p>当前没有未离泊的实际占用。</p><p>${visits.filter(v=>v.berth===b&&!event(v,'UNBERTHING')).map(v=>esc(v.ship)+' · 计划 '+full(v.planStart)).join('<br>')||'暂无后续确认安排'}</p>`)};
 $('resolve').onclick=()=>related(next(current()).link);
 $('next-vessel').onclick=()=>{const v=visits.find(v=>v.id!==selected&&next(v).code);if(v){selected=v.id;filter='all';$('search').value='';page=Math.floor(visits.indexOf(v)/4);render()}};
 // 快捷输入只改变待确认时间，不把计划时间冒充事实、不立即写入。
 $('use-now').onclick=()=>{$('event-time').value=local(source.now);updateDifference()};
 document.querySelectorAll('[data-minutes]').forEach(b=>b.onclick=()=>{const stamp=Date.parse($('event-time').value+':00+08:00');if(Number.isFinite(stamp))$('event-time').value=local(new Date(stamp+Number(b.dataset.minutes)*60000).toISOString());updateDifference()});
 ['event-time','remark'].forEach(id=>$(id).addEventListener('input',()=>{pending=null;$('record-error').textContent='';updateDifference()}));
 function record(){const action=next(current());if(role==='REVIEWER')return;if(action.link){related(action.link);return}if(action.code){$('event-time').focus();$('entry-form').classList.remove('attention');void $('entry-form').offsetWidth;$('entry-form').classList.add('attention')}}
 $('entry-form').onsubmit=e=>{e.preventDefault();const v=current(),action=next(v);if(!action.code||role==='REVIEWER')return;
  const time=$('event-time').value+':00+08:00',timestamp=Date.parse(time);
  const lower=action.code==='PORT_ENTER'?Math.max(Date.parse(v.approved),Date.parse(event(v,'ANCHORAGE_LEAVE')?.[1]||v.approved)):action.code==='BERTHING'?Math.max(Date.parse(event(v,'PORT_ENTER')[1]),Date.parse(v.confirmed)):Date.parse(event(v,'BERTHING')[1]);
  $('record-error').textContent='';
  if(!Number.isFinite(timestamp)||timestamp>now){$('record-error').textContent='实际时间不能晚于观察时刻 11/29 16:00。';return}
  if(timestamp<lower){$('record-error').textContent='实际时间不能早于前序记录 '+full(new Date(lower).toISOString())+'。';return}
  if(action.code==='BERTHING'&&visits.some(other=>other.id!==v.id&&other.berth===v.berth&&event(other,'BERTHING')&&(!event(other,'UNBERTHING')||Date.parse(event(other,'UNBERTHING')[1])>timestamp))){$('record-error').textContent='该泊位在此时仍有船舶未离泊，请核实占用记录。';return}
  pending={id:v.id,code:action.code,time,remark:$('remark').value.trim()};
  $('record-title').textContent='确认'+action.title;$('record-identity').textContent=v.ship+' · '+v.id;
  $('record-baseline').textContent=action.code==='PORT_ENTER'?'预约已批准 · '+(v.anchor?'已登记离锚':'直接进港'):`${v.berth} · 执行版本 V${v.version}`;
  $('record-preview').innerHTML=`<strong>${names[action.code]} · ${full(time)}</strong><p>${esc($('time-difference').textContent)}</p><p>${esc(pending.remark||'未填写备注')}</p><span>${$('entry-impact').textContent}</span>`;
  open('record-dialog');
 };
 $('record-form').onsubmit=e=>{e.preventDefault();const v=current();if(!pending||role==='REVIEWER'||pending.id!==v.id||next(v).code!==pending.code)return;
  v.events.push([pending.code,pending.time,pending.remark]);close($('record-dialog'));render({keepSelection:true});notify('登记已更新');
 };
 // 角色只预览界面差异，生产授权由后续真实会话及服务端承担。
 $('about').onclick=()=>open('about-dialog');$('role').onchange=()=>{role=$('role').value;render()};
 $('reset').onclick=()=>{visits=structuredClone(source.visits);selected=visits[0].id;filter='all';page=0;formVisit='';$('search').value='';render();notify('已恢复初始场景')};
 render();
})();
