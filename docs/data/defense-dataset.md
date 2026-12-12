# 海岚新舟：原泊位撞期，能不能按时接上冷链车队？

在 `D:\program\database design` 打开 PowerShell。**专用网页 http://127.0.0.1:5174/**。周末重练用第一条，续办用第二条，查库用第三条。周一 12:30 按同一模板另建正式场，13:30 开场，申请 14:00 到港、18:00 离港，计划 14:00 至 16:00。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\rehearse.ps1 -New
powershell -NoProfile -ExecutionPolicy Bypass -File .\rehearse.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\show-visit.ps1
```

**先演自己负责的操作。** 分别用 Edge 普通窗口、InPrivate、Chrome 登录调度员、审核员、记录员（演示密码 `123456`）。换窗口先刷新，认准新舟的预约号 `PQ` 和到访号 `PC`。管理员只在问基础资料时登录。

| 角色与页面 | 点哪里 | 讲哪一句 |
|---|---|---|
| 调度员 → 审核员 · 进港预约 | 筛草稿，选新舟直接提交；审核员查同号，填意见批准 | 批准代表同意来港，还没分配泊位。 |
| 记录员 → 调度员 · 南锚地 | 登记入锚；调度刷新，拖第9到第2，填「冷藏箱衔接车队」并确认 | 顺位变了，谁调的、为什么调都留了记录。 |
| 调度员 · 安排泊位 → 编制计划 | 为核实船方首选，主动选集装箱2号，填说明保存，再确认生效 | 远海天际的正式排期与我们重叠，数据库拒绝确认，V1 还是草稿。 |
| 调度员 · 返回 → 编辑草稿 | 全港找空档 → 核对1号和原时段 → 写「2号撞期，改靠1号」→ 保存、确认生效 | 换了泊位，时间没变。V2 生效，船还在锚地。 |
| 记录员 · 锚地 → 进出港记录 | 登记离锚，搜同一 `PC`，依次进港、靠泊、离泊，每步点此刻、核对、确认 | 靠泊才执行，离泊才释放。这里压缩演示时间，没把计划当事实。 |
| 查询统计 · 靠泊准点分析 | 选新舟查询，点同号样本，打开执行计划和实际记录 | 偏差按实际靠泊减 V2 计划靠泊算。 |

**再看数据库。** 执行第三条；VS Code 打开 `artifacts/defense-data/SHOW.sql`，连接 `(localdb)\PortQueueDev`，不要选中局部，点右上角运行全文。结果 1 看申请，2 看调序，3 看 V1/V2，4 看五次事件，5 看审计，6 至 8 看对象数量、表结构和过程。办到哪步就查到哪步。

**老师问实现。** 同船能来多次，所以用 `port_call` 区分到访。`arrival_appointment` 关联本次到访，`berth_plan` 关联预约，`berth_plan_revision` 留每次变更。三视图分别还原排队、当前计划和事件。点确认时，Vue 发 POST → [角色和请求校验](../../src/PortQueue.Api/Controllers/BerthOperationsController.cs) → [Dapper 传参](../../src/PortQueue.Infrastructure/Berths/SqlBerthOperations.cs) → [事务加锁重查](../../database/19_berth_operations.sql)。两个人抢同个泊位，后确认者会看到冲突；失败不会抹掉上次已保存的草稿。前船未离泊可排不重叠的未来计划，但[实际靠泊不可重叠](../../database/23_port_operations.sql)。
