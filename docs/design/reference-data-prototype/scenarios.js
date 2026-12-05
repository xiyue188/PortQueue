// 独立合成资料与引用快照，仅用于7D1交互验证；不混入现有数据库或统计样本。
window.PQ_REFERENCE_SCENARIOS = {
  types: [{id:'container',name:'集装箱船',enabled:true},{id:'bulk',name:'散货船',enabled:true},{id:'tanker',name:'油船',enabled:true},{id:'retired',name:'旧船型',enabled:false}],
  companies: [
    {id:'c1',code:'HAILAN',name:'海岚航运有限公司',contact:'陈晟',phone:'021-5558-0216',status:'ACTIVE'},
    {id:'c2',code:'YUANCHUAN',name:'远川海运有限公司',contact:'林悦',phone:'021-5558-1732',status:'ACTIVE'},
    {id:'c3',code:'HAIYUE',name:'海越船务有限公司',contact:'许舟',phone:'021-5558-1960',status:'ACTIVE'},
    {id:'c4',code:'XINGHAI',name:'星海物流有限公司',contact:'周宁',phone:'021-5558-2331',status:'ACTIVE'},
    {id:'c5',code:'LINGANG',name:'临港航运有限公司',contact:'郑琪',phone:'021-5558-2518',status:'ACTIVE'},
    {id:'c6',code:'OLDSEA',name:'长海船务有限公司',contact:'',phone:'',status:'DISABLED'}
  ],
  ships: [
    {id:'s1',name:'海岚晨晖',imo:'9411001',mmsi:'413901001',type:'container',company:'c1',length:'238.00',breadth:'32.20',draft:'12.50',gross:'42500.00',deadweight:'51800.00',status:'ACTIVE'},
    {id:'s2',name:'海岚星河',imo:'9411002',mmsi:'413901002',type:'container',company:'c1',length:'220.00',breadth:'30.00',draft:'11.50',gross:'36000.00',deadweight:'44000.00',status:'ACTIVE'},
    {id:'s3',name:'远川星河',imo:'9411003',mmsi:'413901003',type:'bulk',company:'c2',length:'190.00',breadth:'28.00',draft:'10.20',gross:'28200.00',deadweight:'42000.00',status:'ACTIVE'},
    {id:'s4',name:'远川春晖',imo:'9411004',mmsi:'413901004',type:'bulk',company:'c2',length:'185.00',breadth:'28.50',draft:'10.00',gross:'26000.00',deadweight:'38000.00',status:'ACTIVE'},
    {id:'s5',name:'海越朝阳',imo:'9411005',mmsi:'413901005',type:'tanker',company:'c3',length:'200.00',breadth:'32.00',draft:'11.80',gross:'31000.00',deadweight:'48000.00',status:'ACTIVE'},
    {id:'s6',name:'星海远帆',imo:'9411006',mmsi:'413901006',type:'container',company:'c4',length:'260.00',breadth:'36.00',draft:'13.20',gross:'56000.00',deadweight:'68000.00',status:'ACTIVE'},
    {id:'s7',name:'临港海风',imo:'9411007',mmsi:'413901007',type:'bulk',company:'c5',length:'160.00',breadth:'25.00',draft:'8.50',gross:'17000.00',deadweight:'26000.00',status:'ACTIVE'},
    {id:'s8',name:'海岚明珠',imo:'9411008',mmsi:'413901008',type:'container',company:'c1',length:'212.00',breadth:'30.00',draft:'11.00',gross:'33500.00',deadweight:'41000.00',status:'ACTIVE'},
    {id:'s9',name:'远川海燕',imo:'9411009',mmsi:'413901009',type:'bulk',company:'c2',length:'175.00',breadth:'27.00',draft:'9.80',gross:'23000.00',deadweight:'35000.00',status:'ACTIVE'},
    {id:'s10',name:'海越清波',imo:'9411010',mmsi:'413901010',type:'tanker',company:'c3',length:'180.00',breadth:'30.00',draft:'10.50',gross:'25000.00',deadweight:'39000.00',status:'ACTIVE'},
    {id:'s11',name:'星海云帆',imo:'9411011',mmsi:'413901011',type:'container',company:'c4',length:'245.00',breadth:'34.00',draft:'12.80',gross:'48000.00',deadweight:'59000.00',status:'ACTIVE'},
    {id:'s12',name:'临港潮声',imo:'9411012',mmsi:'413901012',type:'bulk',company:'c5',length:'155.00',breadth:'24.50',draft:'8.30',gross:'15800.00',deadweight:'24500.00',status:'DISABLED'},
    {id:'s13',name:'长海启航',imo:'9411013',mmsi:'413901013',type:'retired',company:'c6',length:'148.00',breadth:'23.00',draft:'8.00',gross:'14000.00',deadweight:'21000.00',status:'DISABLED'}
  ],
  references: [
    {id:'r1',ship:'s1',call:'PC20261205-0082',status:'已批准',active:true,anchorage:'东锚地',plan:'集装箱1号泊位 · 已确认',stage:'在锚待泊'},
    {id:'r2',ship:'s1',call:'PC20261120-0064',status:'已完成',active:false,anchorage:'西锚地 · 已离锚',plan:'集装箱2号泊位 · 已完成',stage:'已离泊'},
    {id:'r3',ship:'s2',call:'PC20261205-0083',status:'待审核',active:true,anchorage:'—',plan:'—',stage:'等待审核'},
    {id:'r4',ship:'s3',call:'PC20261128-0075',status:'已完成',active:false,anchorage:'南锚地 · 已离锚',plan:'综合泊位 · 已完成',stage:'已离泊'},
    {id:'r5',ship:'s12',call:'PC20261115-0056',status:'已完成',active:false,anchorage:'—',plan:'综合泊位 · 已完成',stage:'已离泊'}
  ]
};
