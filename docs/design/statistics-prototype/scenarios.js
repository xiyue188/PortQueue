/* 合成事实集：固定北京时间观察时刻；不请求API，不使用随机数或当前系统时钟。
 * id仅在此原型有效，绝不能凭样例船名映射到正式数据库。
 */
(() => {
  const at = (day, hour = 0, minute = 0) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);
  const hour = 3600000;
  const berths = [
    {id:'B1', name:'集装箱1号泊位'},
    {id:'B2', name:'集装箱2号泊位'},
    {id:'B3', name:'综合泊位'},
  ];
  const ships = ['海岚晨星','远川春晖','浦江清和','临港晓风','东泽启航','海宁嘉禾','新澜先锋','东海瑞丰'];
  const anchorages = ['内锚地','外锚地1区','外锚地2区','外锚地3区'];
  const asOf = at('2026-12-04',16);
  const first = at('2026-11-05');
  const visits = [];
  for(let day=0;day<30;day++) {
    for(let slot=0;slot<2;slot++) {
      const n = day*2+slot+1;
      const actual = first + day*24*hour + (6+slot*7)*hour;
      const delta = [-35,0,20,55,-10,90,0,15,-20,40][(day+slot*3)%10];
      const planned = actual-delta*60000;
      const end = actual+(3+(day+slot)%3)*hour;
      const wait = (2+(day*3+slot*5)%12)*hour;
      const left = actual-hour;
      const stays = n%5===0 ? [] : n%8===0 ? [
        {id:`Q${n}a`,anchorage:anchorages[day%4],entered:left-wait-2*hour,left:left-wait/2-2*hour},
        {id:`Q${n}b`,anchorage:anchorages[(day+1)%4],entered:left-wait/2,left},
      ] : [{id:`Q${n}`,anchorage:anchorages[day%4],entered:left-wait,left}];
      const requested = actual-24*hour;
      const registeredDay=new Date(requested-24*hour+8*hour).toISOString().slice(0,10).replace(/-/g,'');
      visits.push({id:`V${n}`,shipId:`S${n%8}`,ship:ships[n%8],callNo:`PC-${registeredDay}-${String(n).padStart(6,'0')}`,
        appointmentNo:`PQ-${registeredDay}-${String(n).padStart(6,'0')}`,berthId:berths[(day+slot)%3].id,
        submitted:requested-24*hour,approved:requested-18*hour,requested,stays,
        portEntered:actual-40*60000,berthed:actual,unberthed:end<=asOf?end:null,
        // 靠泊引用V1；较晚形成的V2仅演示不能用最新版本洗掉已发生偏差。
        executedPlan:{version:1,confirmed:Math.min(planned,...stays.map(s=>s.entered))-hour,berthing:planned,unberthing:planned+(3+(day+slot)%3)*hour},
        latestPlan:n%9===0?{version:2,confirmed:actual+hour,berthing:planned,unberthing:end+hour}:null});
    }
  }
  // 六条仍在等待的独立到访；不参与已完成等待均值。
  for(let i=0;i<6;i++) {
    const entered=asOf-(3+i*7)*hour;
    const n=61+i;
    const registeredDay=new Date(entered-24*hour+8*hour).toISOString().slice(0,10).replace(/-/g,'');
    const waitingShips=['海岚新程','江海明月','临港长风','浦江星辰','东海远航','新澜嘉和'];
    visits.push({id:`V${n}`,shipId:`S${101+i}`,ship:waitingShips[i],callNo:`PC-${registeredDay}-${String(n).padStart(6,'0')}`,
      appointmentNo:`PQ-${registeredDay}-${String(n).padStart(6,'0')}`,berthId:null,submitted:entered-24*hour,approved:entered-18*hour,
      requested:entered-hour,stays:[{id:`Q${n}`,anchorage:anchorages[i%4],entered,left:null}],
      portEntered:null,berthed:null,unberthed:null,executedPlan:null,latestPlan:null});
  }
  window.PQ_SCENARIOS={asOf,visits,berths,ships:[...new Set(visits.map(v=>v.ship))],anchorages};
})();
