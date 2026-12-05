/* 7D1交互控制器。所有修改只在内存中；正式接入时权限、引用、并发和审计必须由事务承担。
   清单条件与选中档案独立，新增/切换详情不暗中缩小目录。预览返回保留输入，确认才修改样本。 */
(() => {
  'use strict';
  const data = structuredClone(window.PQ_REFERENCE_SCENARIOS);
  const $ = selector => document.querySelector(selector);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const paths = {
    brand:'M3 9c4-11 6 11 11 0s6 11 11 0M3 16c4-11 6 11 11 0s6 11 11 0M3 23c4-11 6 11 11 0s6 11 11 0',
    home:'m3 11 9-8 9 8M5 10v11h14V10M10 21v-7h4v7',
    ship:'M4 14h16l-3 6H7l-3-6ZM8 14V8h8v6M10 8V4h4v4M2 22c3-3 4 3 7 0s4 3 7 0 4 3 6 0',
    anchor:'M12 8v13M5 13H2c0 5 4 8 10 8s10-3 10-8h-3M8 12h8M15 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    berth:'M3 21h18M5 21V10h14v11M3 10l9-7 9 7M9 21v-7m6 7v-7',
    document:'M6 2h8l4 4v16H6V2Zm8 0v5h4M9 11h6m-6 4h6',
    chart:'M4 20V10h4v10m4 0V4h4v16m4 0V8h3v12',
    folder:'M3 7V4h7l2 3h9v14H3V7Zm0 3h18',
    info:'M12 10v7m0-11v1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
    refresh:'M20 8a8 8 0 1 0 0 8M20 3v6h-6',
    plus:'M12 4v16M4 12h16',close:'m6 6 12 12M6 18 18 6',
    left:'m15 5-7 7 7 7',right:'m9 5 7 7-7 7',arrow:'M4 12h16m-6-6 6 6-6 6',
    edit:'m14 5 5 5M4 20l5-1L21 7l-5-5L4 14v6Z',
    history:'M3 10a9 9 0 1 1 0 6M3 4v6h6m3-3v6l4 2'
  };
  const icon = name => `<svg class="icon-svg" viewBox="0 0 ${name === 'brand' ? 28 : 24} ${name === 'brand' ? 28 : 24}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.document}"/></svg>`;
  function hydrate(root = document) { root.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); }); }
  const defaults = () => ({keyword:'',company:'',status:''});
  const state = {tab:'ships',selected:{ships:'s1',companies:'c1'},query:{ships:defaults(),companies:defaults()},draft:{ships:defaults(),companies:defaults()},page:{ships:1,companies:1},size:6,role:'admin',editor:null,pending:null,status:null,option:'',audit:[],sequence:100};
  const company = id => data.companies.find(row => row.id === id);
  const shipType = id => data.types.find(row => row.id === id);
  const references = id => data.references.filter(row => row.ship === id);
  const activeReferences = id => references(id).filter(row => row.active);
  const current = () => data[state.tab].find(row => row.id === state.selected[state.tab]);
  const statusText = row => row.status === 'ACTIVE' ? '启用' : '停用';
  const statusBadge = row => `<span class="status ${row.status === 'ACTIVE' ? '' : 'disabled'}">${statusText(row)}</span>`;
  const numeric = value => value === '' || value == null ? '—' : Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2});
  let toastTimer,returnFocus;
  function toast(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false; toastTimer = setTimeout(() => { $('#toast').hidden = true; },4500); }
  function open(dialog) { returnFocus = document.activeElement; dialog.showModal(); }
  function close(dialog) { dialog.close(); if (returnFocus?.isConnected) returnFocus.focus(); }
  function matching() {
    const q = state.query[state.tab], word = q.keyword.toLocaleLowerCase();
    return data[state.tab].filter(row => (!q.status || row.status === q.status) && (state.tab !== 'ships' || !q.company || row.company === q.company) && (!word || (state.tab === 'ships' ? `${row.name} ${row.imo} ${row.mmsi} ${company(row.company)?.name}` : `${row.name} ${row.code} ${row.contact} ${row.phone}`).toLocaleLowerCase().includes(word)));
  }
  function controls() {
    const draft = state.draft[state.tab];
    $('[data-tab=ships]').setAttribute('aria-pressed',String(state.tab === 'ships'));
    $('[data-tab=companies]').setAttribute('aria-pressed',String(state.tab === 'companies'));
    $('#create span:last-child').textContent = state.tab === 'ships' ? '新增船舶' : '新增船公司';
    $('#create').hidden = state.role !== 'admin';
    $('#keyword').value = draft.keyword; $('#clear-keyword').hidden = !draft.keyword;
    $('#keyword').placeholder = state.tab === 'ships' ? '船名、IMO、MMSI' : '公司名称、代码、联系人';
    $('#company-filter').hidden = state.tab !== 'ships';
    $('#company-filter').innerHTML = '<option value="">全部船公司</option>' + data.companies.map(c => `<option value="${c.id}">${escape(c.name)}</option>`).join('');
    $('#company-filter').value = draft.company; $('#status-filter').value = draft.status;
  }
  function directory() {
    const rows = matching(), page = Math.max(1,Math.min(state.page[state.tab],Math.ceil(rows.length/state.size)||1)); state.page[state.tab] = page;
    $('#directory-title').textContent = state.tab === 'ships' ? '船舶名录' : '船公司名录';
    $('#result-count').textContent = `${rows.length} ${state.tab === 'ships' ? '艘' : '家'}`;
    $('#active-query').hidden = !state.query[state.tab].keyword; $('#active-query').textContent = `${state.query[state.tab].keyword} ×`;
    $('#table-head').innerHTML = state.tab === 'ships' ? '<tr><th style="width:44%">船舶 / IMO</th><th style="width:23%">船型</th><th style="width:20%">船长</th><th style="width:13%">状态</th></tr>' : '<tr><th style="width:49%">公司 / 代码</th><th style="width:25%">联系人</th><th style="width:13%">船舶</th><th style="width:13%">状态</th></tr>';
    const start = (page-1)*state.size;
    $('#table-body').innerHTML = rows.slice(start,start+state.size).map(row => `<tr class="${row.id === state.selected[state.tab] ? 'selected' : ''}"><td><button class="row-name" data-select="${row.id}" ${row.id === state.selected[state.tab] ? 'aria-current="true"' : ''}>${escape(row.name)}</button><small>${state.tab === 'ships' ? `IMO ${row.imo}` : escape(row.code)}</small></td>${state.tab === 'ships' ? `<td>${escape(shipType(row.type).name)}</td><td>${numeric(row.length)} m</td>` : `<td>${escape(row.contact || '—')}</td><td>${data.ships.filter(s => s.company === row.id).length}</td>`}<td>${statusBadge(row)}</td></tr>`).join('');
    $('#empty').hidden = rows.length > 0;
    $('#empty').innerHTML = '没有符合条件的资料。<button class="secondary" data-reset>清除筛选</button>';
    $('#page-range').textContent = rows.length ? `${start+1}–${Math.min(start+state.size,rows.length)} / ${rows.length}` : '0 / 0';
    $('#prev').disabled = page === 1; $('#next').disabled = start+state.size >= rows.length;
  }
  function detail() {
    const row = current();
    if (!row) { $('#detail').innerHTML = '<div class="empty">选择一条资料查看详情。</div>'; return; }
    const footer = `<footer class="detail-footer"><button class="quiet" data-audit>${icon('history')}变更记录</button>${state.role === 'admin' ? `<button class="quiet" data-status>${row.status === 'ACTIVE' ? '停用资料' : '启用资料'}</button><button class="primary" data-edit>${icon('edit')}编辑资料</button>` : ''}</footer>`;
    const head = `<header class="profile-head"><div><h2>${escape(row.name)}</h2>${state.tab === 'ships' ? `<button class="company-link" data-company="${row.company}">${escape(company(row.company).name)}</button>` : ''}</div>${statusBadge(row)}</header>`;
    if (state.tab === 'ships') {
      const refs = references(row.id),active = activeReferences(row.id);
      $('#detail').innerHTML = `${head}<figure class="vessel-image"><img src="../../../web/port-queue-web/src/assets/vessel-reference.png" alt="" draggable="false"></figure><div class="profile-body"><div class="identifiers"><span><small>IMO</small>${row.imo}</span><span><small>MMSI</small>${row.mmsi}</span><span><small>船型</small>${escape(shipType(row.type).name)}</span></div><dl class="facts">${[['船长',row.length,'m'],['船宽',row.breadth,'m'],['最大吃水',row.draft,'m'],['总吨',row.gross,'GT'],['载重吨',row.deadweight,'t']].map(([name,value,unit])=>`<div><dt>${name}</dt><dd>${numeric(value)}${value === '' ? '' : `<small>${unit}</small>`}</dd></div>`).join('')}</dl><section class="detail-section"><div class="section-title"><h3>关联业务</h3><span>${active.length ? `${active.length} 次到访未结束` : '暂无未结束到访'}</span></div>${refs.length ? refs.map(ref=>`<div class="reference-row"><button class="link" data-record="${ref.id}">${ref.call}</button><span>${escape(ref.stage)}</span></div>`).join('') : '<p class="impact">尚无到访记录</p>'}</section></div>${footer}`;
    } else {
      const ships = data.ships.filter(s=>s.company===row.id);
      $('#detail').innerHTML = `${head}<div class="company-identity">${icon('berth')}<div><strong>${escape(row.code)}</strong><small>${ships.length} 艘船舶 · ${ships.filter(s=>s.status==='ACTIVE').length} 艘启用</small></div></div><div class="profile-body"><dl class="company-facts"><dt>联系人</dt><dd>${escape(row.contact || '—')}</dd><dt>联系电话</dt><dd>${escape(row.phone || '—')}</dd></dl><section class="detail-section"><div class="section-title"><h3>所属船舶</h3></div><div class="company-ships">${ships.length ? ships.map(s=>`<button data-ship="${s.id}">${escape(s.name)}</button>`).join('') : '<p class="impact">尚无所属船舶</p>'}</div></section></div>${footer}`;
    }
  }
  function render() { controls(); directory(); detail(); }
  function tab(next,id) { state.tab=next;if(id)state.selected[next]=id;render(); }
  // 创建后稳定的业务标识只读；这些属性不是可供任意重解释的文本。
  const shipFields = [
    ['name','船名','text',100],['imo','IMO','text',7],['mmsi','MMSI','text',9],['type','船型','type'],['company','船公司','company'],
    ['length','船长（m）','number',5],['breadth','船宽（m）','number',5],['draft','最大吃水（m）','number',4],['gross','总吨（GT）','number',10],['deadweight','载重吨（t）','number',10]
  ];
  const companyFields = [['name','公司名称','text',150],['code','公司代码','text',30],['contact','联系人','text',50],['phone','联系电话','text',30]];
  const fields = () => state.editor.tab === 'ships' ? shipFields : companyFields;
  const labelFor = key => fields().find(field=>field[0]===key)?.[1] || key;
  function inputValue() { return Object.fromEntries(fields().map(([key])=>[key,$(`#field-${key}`).value.trim()])); }
  function fieldValue(key,value) { return key === 'company' ? company(value)?.name || '—' : key === 'type' ? shipType(value)?.name || '—' : value === '' ? '—' : value; }
  function beginEdit(isNew) {
    if(state.role!=='admin')return;
    const row = isNew ? null : structuredClone(current());
    state.editor={tab:state.tab,original:row};state.pending=null;
    $('#editor-title').textContent=(isNew?'新增':'编辑')+(state.tab==='ships'?'船舶':'船公司');
    $('#editor-context').textContent=row ? (state.tab==='ships'?`IMO ${row.imo} · MMSI ${row.mmsi}`:row.code) : '';
    $('#fields').innerHTML=fields().map(([key,label,type,max])=>{
      const value=row?.[key]??'',stable=!!row&&['imo','mmsi','code'].includes(key),optional=['gross','deadweight','contact','phone'].includes(key);
      let control;
      if(type==='type'||type==='company'){
        const choices=type==='type'?data.types.filter(t=>t.enabled||t.id===value):data.companies.filter(c=>c.status==='ACTIVE'||c.id===value);
        control=`<select id="field-${key}" name="${key}" required><option value="">请选择</option>${choices.map(c=>`<option value="${c.id}" ${c.id===value?'selected':''}>${escape(c.name)}${type==='company'&&c.status==='DISABLED'?'（停用）':type==='type'&&!c.enabled?'（停用）':''}</option>`).join('')}</select>`;
      }else control=`<input id="field-${key}" name="${key}" type="text" ${type==='number'?'inputmode="decimal"':key==='imo'||key==='mmsi'?'inputmode="numeric"':''} maxlength="${type==='number'?max+3:max}" value="${escape(value)}" ${stable?'readonly':''} ${optional?'':'required'}>`;
      return `<label class="field ${key==='name'?'full':''}"><span>${label}${optional?'（选填）':''}</span>${control}${key==='draft'?'<small>本次到港吃水在预约中填写。</small>':''}${stable?'<small>创建后保留此标识。</small>':''}<small id="error-${key}" class="field-error" hidden></small></label>`;
    }).join('');
    state.editor.initial=inputValue(); $('#form-error').hidden=true;$('#edit-form').hidden=false;$('#preview').hidden=true;open($('#editor'));
  }
  function showErrors(errors) {
    fields().forEach(([key])=>{const el=$(`#field-${key}`),msg=$(`#error-${key}`);el.setAttribute('aria-invalid',String(!!errors[key]));msg.hidden=!errors[key];msg.textContent=errors[key]||'';el.setAttribute('aria-describedby',`error-${key}`)});
    const first=Object.keys(errors)[0];if(first)$(`#field-${first}`).focus();
  }
  function validate(value) {
    const errors={},original=state.editor.original;
    for(const [key,label,type,max]of fields()){
      const optional=['gross','deadweight','contact','phone'].includes(key),v=value[key];
      if(!v&&!optional){errors[key]=`请填写${label}。`;continue}
      if(type==='number'&&v&&(!new RegExp(`^\\d{1,${max}}(?:\\.\\d{1,2})?$`).test(v)||Number(v)<0||(key!=='gross'&&Number(v)===0)))errors[key]=key==='gross'?'请输入不小于0、最多两位小数的总吨。':'请输入大于0、最多两位小数且未超出范围的数值。';
      if(type==='text'&&v.length>max)errors[key]=`最多${max}个字符。`;
    }
    if(state.editor.tab==='ships'){
      if(!/^\d{7}$/.test(value.imo))errors.imo='IMO应为7位数字。';
      if(!/^\d{9}$/.test(value.mmsi))errors.mmsi='MMSI应为9位数字。';
      for(const key of ['imo','mmsi'])if(data.ships.some(s=>s.id!==original?.id&&s[key]===value[key]))errors[key]=`${key.toUpperCase()}已存在，请核对船舶。`;
      if(!shipType(value.type)?.enabled&&value.type!==original?.type)errors.type='请选择启用船型。';
      if(company(value.company)?.status!=='ACTIVE'&&value.company!==original?.company)errors.company='请选择启用船公司。';
      if(original&&activeReferences(original.id).length){for(const key of ['type','company','length','breadth','draft','gross','deadweight'])if(value[key]!==original[key])errors[key]='存在未结束到访，办理结束后才能修改此项。';}
    }else{
      if(!/^[A-Za-z0-9_-]{1,30}$/.test(value.code))errors.code='使用30位以内的字母、数字、短横线或下划线。';
      if(data.companies.some(c=>c.id!==original?.id&&c.code.toUpperCase()===value.code.toUpperCase()))errors.code='公司代码已存在。';
    }
    return errors;
  }
  function preview(event) {
    event.preventDefault();if(state.role!=='admin')return;
    const value=inputValue(),errors=validate(value);showErrors(errors);$('#form-error').hidden=true;if(Object.keys(errors).length)return;
    const original=state.editor.original;
    const changed=fields().filter(([key])=>!original||value[key]!==original[key]);
    if(!changed.length){$('#form-error').textContent='资料未发生变化。';$('#form-error').hidden=false;return}
    state.pending=value;
    $('#change-rows').innerHTML=changed.map(([key,label])=>`<tr><td>${label}</td><td>${original?escape(fieldValue(key,original[key])):'—'}</td><td>${escape(fieldValue(key,value[key]))}</td></tr>`).join('');
    $('#preview-impact').textContent=original?'保存后更新资料及后续候选；已有到访关系保留，记录本次变更。':state.editor.tab==='ships'?'保存为启用船舶，可用于新预约；不会自动生成到访。':'保存为启用船公司，可继续登记所属船舶。';
    $('#edit-form').hidden=true;$('#preview').hidden=false;$('#preview').scrollIntoView({block:'nearest'});$('#save').focus();
  }
  function closeEditor(force=false) {
    if(!force&&JSON.stringify(inputValue())!==JSON.stringify(state.editor.initial)){open($('#discard'));return}
    state.editor=null;state.pending=null;close($('#editor'));
  }
  function save() {
    if(state.role!=='admin'||!state.pending)return;
    const errors=validate(state.pending);if(Object.keys(errors).length){$('#preview').hidden=true;$('#edit-form').hidden=false;showErrors(errors);return}
    const kind=state.editor.tab,old=state.editor.original,id=old?.id||`${kind==='ships'?'s':'c'}${++state.sequence}`;
    const row={...old,...state.pending,id,status:old?.status||'ACTIVE'};
    const at=data[kind].findIndex(item=>item.id===id);if(at<0)data[kind].unshift(row);else data[kind][at]=row;
    state.audit.push({kind,id,title:old?'修改资料':'新增资料',before:old,after:structuredClone(row)});
    state.selected[kind]=id;state.page[kind]=1;closeEditor(true);render();toast(matching().some(item=>item.id===id)?'资料已保存。':'资料已保存，当前筛选未包含该资料。');
  }
  function blockers(row) {
    if(row.status==='ACTIVE')return state.tab==='ships'?activeReferences(row.id).map(r=>({name:r.call,detail:r.stage})):data.ships.filter(s=>s.company===row.id&&s.status==='ACTIVE').map(s=>({name:s.name,detail:'船舶仍启用'}));
    if(state.tab==='companies')return [];
    return [...(company(row.company)?.status!=='ACTIVE'?[{name:company(row.company).name,detail:'所属公司已停用'}]:[]),...(!shipType(row.type)?.enabled?[{name:shipType(row.type).name,detail:'船型已停用'}]:[])];
  }
  function beginStatus() {
    if(state.role!=='admin')return;
    const row=current(),blocked=blockers(row),disabling=row.status==='ACTIVE';state.status={tab:state.tab,id:row.id};
    $('#status-title').textContent=`${disabling?'停用':'启用'}${row.name}`;
    $('#status-impact').innerHTML=blocked.length?`<p class="impact"><strong>当前不能${disabling?'停用':'启用'}，请先处理以下关联。</strong></p><ul class="blocked-list">${blocked.map(b=>`<li>${escape(b.name)}<span>${escape(b.detail)}</span></li>`).join('')}</ul>`:`<p class="impact">${disabling?'停用后退出新的业务选择，已有资料和历史引用保留。':'启用后可再次用于新的业务选择。'}</p>`;
    $('#confirm-status').hidden=blocked.length>0;$('#confirm-status').textContent=disabling?'确认停用':'确认启用';$('#reason-label').hidden=blocked.length>0;$('#status-reason').value='';$('#status-error').hidden=true;open($('#status-dialog'));
  }
  function confirmStatus() {
    const row=data[state.status.tab].find(item=>item.id===state.status.id);if(state.role!=='admin'||blockers(row).length)return;
    if(!$('#status-reason').value.trim()){$('#status-error').textContent='请填写办理原因。';$('#status-error').hidden=false;$('#status-reason').focus();return}
    const before=structuredClone(row);row.status=row.status==='ACTIVE'?'DISABLED':'ACTIVE';
    state.audit.push({kind:state.tab,id:row.id,title:`${statusText(row)}资料`,before,after:structuredClone(row),reason:$('#status-reason').value.trim()});
    close($('#status-dialog'));render();toast(`已${statusText(row)}${row.name}。`);
  }
  function options() {
    const word=$('#option-keyword').value.trim().toLowerCase();
    const rows=data.ships.filter(s=>s.status==='ACTIVE'&&company(s.company).status==='ACTIVE'&&shipType(s.type).enabled&&`${s.name} ${s.imo} ${s.mmsi}`.toLowerCase().includes(word));
    $('#option-list').innerHTML=rows.length?rows.map(s=>`<button data-option="${s.id}" aria-pressed="${state.option===s.id}"><strong>${escape(s.name)}</strong><small>IMO ${s.imo} · ${escape(shipType(s.type).name)}</small></button>`).join(''):'<p class="empty">没有符合条件的可选船舶。</p>';
  }
  function record(id) {
    const ref=data.references.find(r=>r.id===id),ship=data.ships.find(s=>s.id===ref.ship);
    $('#record-title').textContent=ref.call;
    $('#record-content').innerHTML=`<dl class="company-facts">${[['船舶',ship.name],['预约状态',ref.status],['锚地记录',ref.anchorage],['泊位计划',ref.plan],['当前环节',ref.stage]].map(([key,value])=>`<dt>${key}</dt><dd>${escape(value)}</dd>`).join('')}</dl>`;open($('#record-dialog'));
  }
  function audit() {
    const row=current(),changes=state.audit.filter(a=>a.kind===state.tab&&a.id===row.id).reverse();
    // 快照保留稳定引用，展示复用差异预览的名称映射，不把内部键当业务名称。
    const displayValue=(key,value)=>value==null||value===''?'—':key==='status'?(value==='ACTIVE'?'启用':'停用'):fieldValue(key,value);
    $('#record-title').textContent=`${row.name} · 变更记录`;
    $('#record-content').innerHTML=changes.length?changes.map(change=>`<section class="detail-section"><h3>${escape(change.title)}</h3><p class="impact">${escape(change.reason||'资料变更已保留前后值。')}</p><table class="changes"><tbody>${Object.keys(change.after).filter(key=>key!=='id'&&change.before?.[key]!==change.after[key]).map(key=>`<tr><td>${escape(key==='status'?'状态':(state.tab==='ships'?shipFields:companyFields).find(f=>f[0]===key)?.[1]||key)}</td><td>${escape(displayValue(key,change.before?.[key]))}</td><td>${escape(displayValue(key,change.after[key]))}</td></tr>`).join('')}</tbody></table></section>`).join(''):'<p class="impact">当前原型中尚未修改这条资料。</p>';open($('#record-dialog'));
  }
  function reset() {state.query[state.tab]=defaults();state.draft[state.tab]=defaults();state.page[state.tab]=1;render();}
  document.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||button.disabled)return;
    if(button.dataset.tab)tab(button.dataset.tab);
    else if(button.dataset.select){state.selected[state.tab]=button.dataset.select;directory();detail();}
    else if(button.dataset.company)tab('companies',button.dataset.company);
    else if(button.dataset.ship)tab('ships',button.dataset.ship);
    else if(button.hasAttribute('data-edit'))beginEdit(false);
    else if(button.hasAttribute('data-status'))beginStatus();
    else if(button.hasAttribute('data-audit'))audit();
    else if(button.dataset.record)record(button.dataset.record);
    else if(button.dataset.option){state.option=button.dataset.option;options();$('#option-selected').textContent=`已选择：${data.ships.find(s=>s.id===state.option).name}`;}
    else if(button.hasAttribute('data-reset'))reset();
    else if(button.hasAttribute('data-close'))close(button.closest('dialog'));
    else if(button.dataset.nav==='进港预约')$('#booking-options').click();
    else if(button.dataset.nav){$('#record-title').textContent=button.dataset.nav;$('#record-content').innerHTML='<p class="impact">本原型仅包含船舶与公司资料。其他业务请在正式系统中查看。</p>';open($('#record-dialog'));}
  });
  $('#keyword').addEventListener('input',()=>{state.draft[state.tab].keyword=$('#keyword').value;$('#clear-keyword').hidden=!$('#keyword').value});
  $('#company-filter').addEventListener('change',()=>state.draft[state.tab].company=$('#company-filter').value);
  $('#status-filter').addEventListener('change',()=>state.draft[state.tab].status=$('#status-filter').value);
  $('#search').addEventListener('submit',e=>{e.preventDefault();state.query[state.tab]={...state.draft[state.tab],keyword:state.draft[state.tab].keyword.trim()};state.page[state.tab]=1;directory()});
  $('#clear-keyword').onclick=()=>{state.draft[state.tab].keyword='';$('#keyword').value='';$('#clear-keyword').hidden=true;$('#keyword').focus()};
  $('#active-query').onclick=()=>{state.query[state.tab].keyword='';state.draft[state.tab].keyword='';render()};
  $('#reset').onclick=reset;$('#create').onclick=()=>beginEdit(true);
  $('#prev').onclick=()=>{state.page[state.tab]--;directory();$('#table-scroll').scrollTop=0};$('#next').onclick=()=>{state.page[state.tab]++;directory();$('#table-scroll').scrollTop=0};
  $('#edit-form').onsubmit=preview;$('#save').onclick=save;$('#back-edit').onclick=()=>{$('#preview').hidden=true;$('#edit-form').hidden=false;$('#field-name').focus()};
  $('#close-editor').onclick=$('#cancel-edit').onclick=()=>closeEditor();$('#editor').addEventListener('cancel',e=>{e.preventDefault();closeEditor()});
  $('#keep-editing').onclick=()=>close($('#discard'));$('#discard-edit').onclick=()=>{close($('#discard'));closeEditor(true)};
  $('#confirm-status').onclick=confirmStatus;
  $('#booking-options').onclick=()=>{$('#option-keyword').value='';$('#option-selected').textContent='';state.option='';options();open($('#options-dialog'))};$('#option-keyword').oninput=options;
  $('#about').onclick=()=>open($('#about-dialog'));$('#preview-role').onchange=()=>{state.role=$('#preview-role').value;render()};
  // 搜索框的原生Escape会先清空文本而吞掉dialog取消；弹层内统一优先关闭，避免焦点困在候选中。
  document.addEventListener('keydown',event=>{
    const dialog=event.target.closest?.('dialog');
    if(event.key==='Escape'&&dialog?.open&&event.target.matches('input[type=search]')){event.preventDefault();event.stopPropagation();close(dialog)}
  },true);
  hydrate();render();
  const observer=new ResizeObserver(()=>{const size=Math.max(4,Math.min(12,Math.floor(($('#table-scroll').clientHeight-38)/68)));if(size!==state.size){state.size=size;directory()}});observer.observe($('#table-scroll'));
  // 只读验收接口不允许注入样本或绕过确认步骤。
  window.PQ_REFERENCE_APP={read:()=>structuredClone({data,state:{tab:state.tab,selected:state.selected,query:state.query,page:state.page,size:state.size,audit:state.audit}})};
})();
