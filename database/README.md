# PortQueue 数据库脚本

Web业务库使用`AUTO_CLOSE OFF`。00已明确设置，独立答辩库创建也复用00；LocalDB默认开启自动关闭会在空闲后释放缓存，下一次查询重新打开数据库，内存压力下容易反复超时。已有库需在核对名称后显式执行`ALTER DATABASE [实际库名] SET AUTO_CLOSE OFF;`，不需要重建表、重导数据或重启SQL Server。引导脚本只提示选项，不在启动时隐式修改既有库。

2026-12-06排期读取优化同时更新09的最小列授权：已有受限应用账号的库需显式重跑09，再构建API。只增加靠离泊所需的事件ID、类型、时间与版本关联读取，不开放事实写入、备注或审计快照。

脚本面向 SQL Server Developer/Express。以下为全新空库部署顺序；已有青岛场景库先阅读末尾“中期主港资料调整”，执行 15 后才能重跑更新后的 05/10/13：

1. `00_create_database.sql`：创建数据库并设置基础选项。
2. `01_schema.sql`：创建 21 个基本关系、约束和索引。
3. `02_views.sql`：创建 3 个业务查询视图。
4. `03_triggers.sql`：创建字典船型引用、事件分类、字典标识和审计追加保护触发器。
5. `16_anchorage_operations.sql`：确认人工预计增量列并创建人工预计事务过程；空库已有列时安全跳过加列。
6. `04_procedures.sql`：创建预约审核、队列调序、计划版本、计划确认、锚地事件、实际进港和靠离泊过程。
7. `14_appointment_registration.sql`：创建登记、草稿编辑、提交、驳回更正重申及受控申报历史查询（增量文件，须先于权限脚本）。
8. `19_berth_operations.sql`：创建泊位草稿、确认、调整/延期/取消事务及原请求核对过程；必须在04之后、09之前执行。
9. `22_appointment_lifecycle.sql`：创建关联影响查询、预约撤销与条件变更事务、只读操作回执；随后执行 `23_port_operations.sql` 创建实际作业查询、登记、更正与回执，再执行 `24_statistics.sql` 创建正式统计只读过程；再依次执行 `25_reference_data.sql`（资料目录/公司/船舶/认证版本）、`26_facility_maintenance.sql`（设施）和 `27_governance_maintenance.sql`（船型/账号），均先于09授权。
10. `05_seed_reference.sql`：写入可重复执行的角色、字典和参考设施；不重新启用已停用字典项。
11. `15_yangshan_reference.sql`：新库确认主港资料；已有旧场景库使用文末单独升级顺序。
12. `09_permissions.sql`：创建应用最小权限角色和无登录验证用户。
13. `10_seed_demo.sql`：按需加载原五条流程样例，同时识别整理后的业务编号，重跑不会复制旧样例；不由启动脚本自动装载。
14. `11_statistics.sql`：早期口径演算示例，保留供历史核对；正式页面和导出统一使用24的过程，不能以11替代正式统计。
15. `12_refresh_sample_labels.sql`：整理原五条样例的编号、船名、IMO 和旧审核文案，保留关联及业务事实，追加修改快照。
16. `13_seed_port_scenarios.sql`：按需增加 48 条合成场景，覆盖六种预约状态、锚地等待、确认计划和已完成作业；重跑跳过已存在编号。

建议在 SSMS、VS Code SQL Server 扩展或 `sqlcmd` 中按顺序执行。脚本中的 `GO` 是 SQL Server 客户端批处理分隔符，不是 T-SQL 语句。

`01_schema.sql` 是空数据库的一次性建表脚本。对已经存在业务表的 `PortQueue` 再次执行时，脚本会在第一张表之前给出一条明确提示并停止，不会重复建表。已有数据库的对象更新请执行下方“当前已有库增量部署”中的增量脚本；查看当前结构请执行 `06_smoke_tests.sql`，不要把 `01_schema.sql` 当作日常启动或升级命令。

如果不确定本机 LocalDB 实例是否存在，优先执行仓库内的 `bootstrap-localdb.ps1`。它会检查并启动 `PortQueueDev`，只有数据库及旧 MDF/LDF 都不存在时才按上述依赖部署结构、14/16/19/22/23/24/25/26/27过程、05/15参考资料和09权限。已有库或安全挂接的旧库只检查，不自动迁移资料、改号或更新过程；兼容识别8、9、11、12、15、20、21、27、28、29和30个过程，并提示旧库显式升级。完整当前验收要求30个过程，不能把引导脚本兼容旧库等同于最新业务已部署。

## 7D 基础资料维护增量（2026-12-05）

已有统计基线按 **14 → 25 → 26 → 27 → 09 → 06** 显式升级。25提供管理员专用目录/详情、船舶与公司事务、完整快照、审计及原操作者回执；14在新增、编辑、提交时同时要求船舶、船型、公司启用，09只增加三个资料公开过程、可信认证读取过程和候选所需公司状态列。私有资料分派/快照/写入 helper 不授权，基础表仍禁止直接写入。此批不重装样本、不清洗业务事实、不改变21表3视图；7D1及可信认证审计版本后共28过程，7D2部署后共29过程，7D3完成后共30过程、8表级触发器、3个内联表值函数。

空库在24之后、09之前依次执行25、26、27。26落实港口/码头/锚地/泊位维护，保留父级和历史支持关系；有效安排或未离泊时阻止泊位能力变更，锚地缩容不得小于实际在场。27只维护SHIP_TYPE和既有四种角色账号；重置密码不混入资料更正，凭据及其摘要不写审计/公开JSON。账号审计版本参与旧会话永久撤销，启停和角色往返不能恢复旧会话。已有库启动脚本只检查，不代替显式升级。资料业务编号与请求键分离；历史引用不删除。完整快照覆盖原始资料、关联安排/队列/实际事件和最新审计。所有资料读写在 PortQueue.Schedule 事务锁内重验管理员，未知响应先只读核对回执。

## 当前已有库增量部署

当前 `09_permissions.sql` 包含统计和资料授权，必须先部署 `24_statistics.sql`、`25_reference_data.sql`、`26_facility_maintenance.sql`、`27_governance_maintenance.sql`。下方各阶段记录保留当时变更背景；升级到当前版本统一遵循本节完整顺序，已有第六阶段库执行24并接续上述7D增量；下方历史阶段命令如包含09/06，统一以当前完整顺序为准。

已有第四阶段库按 **14 → 04 → 19 → 22 → 23 → 24 → 25 → 26 → 27 → 09 → 20** 显式升级，再更新并重启API。14和04使用`CREATE OR ALTER`，19创建或更新泊位事务与请求核对过程，24创建只读统计，09调整最小授权；不会重建关系、清空记录或重新装载场景。更早的库须先补齐16增量列和主港参考资料。当前对象基线为21表、3视图、30过程、8表级触发器、3个内联表值函数。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('14_appointment_registration.sql','04_procedures.sql','19_berth_operations.sql','22_appointment_lifecycle.sql','23_port_operations.sql','24_statistics.sql','25_reference_data.sql','26_facility_maintenance.sql','27_governance_maintenance.sql','09_permissions.sql','20_business_numbers.sql','06_smoke_tests.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Database upgrade failed: $file" }
}
```

20只整理有原创建审计证明的旧UUID业务编号。有待整理记录时需要已有启用的ADMIN账号记录改号审计（优先`demo.admin`）；脚本不创建账号、不设置密码。新库由14直接生成新号，无需运行20。实际改号追加前后快照、原因及批次，保留主外键、状态、计划/实际时间与原审计；人工自定义编号保留，重跑无重复修改。

预约号与到访号分别形如`PQ-20261129-000072`、`PC-20261129-000071`，日期为首次登记的上海日期，末段为至少六位的完整主键。UUID仅用于原请求核对，保存在首次登记审计中，不再用于页面展示。旧请求即使已改号仍定位原预约，17/18场景脚本也按原请求审计识别来源，不依赖展示编号。

### 第七阶段统计增量

已有第六阶段库按 **24 → 14 → 25 → 26 → 27 → 09 → 06** 显式执行，然后构建并重启API。不重建21张表、3个视图，不写入或整理业务事实。24只新增 `usp_query_statistics`；接续7D后完整对象数为21表、3视图、30过程、8表级触发器、3个内联表值函数；应用角色只增加此过程的EXECUTE，不增加原始事实或审计列权限。引导脚本对已有库仍只读检查，不自动升级。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('24_statistics.sql','14_appointment_registration.sql','25_reference_data.sql','26_facility_maintenance.sql','27_governance_maintenance.sql','09_permissions.sql','06_smoke_tests.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Statistics upgrade failed: $file" }
}
```

查询参数 `@from` / `@to` 是含首尾的北京时间日期，最多366日；过程转成UTC半开区间。`@as_of` 固定同一观察时刻，普通HTTP查询由服务器确定，导出仅用于重算同一报告。离锚分段按实际离锚日归组，到访累计只对全部已离锚段求和、排除间隔；当前等待单列快照，不套离锚日期。直进不补零等待样本，无样本均值为NULL，真正零分钟仍是有效样本。

泊位占用取实际靠泊至实际离泊或观察时刻与查询区间的交集，保留样本原事实端点；不按计划结束释放。泊位分母是所选本港资源的日历观测秒数，包含历史停用资源，未记录维护历史，不能称作设备可用率。偏差为实际靠泊减固定执行版本的计划靠泊；不晚于计划即按时，不另设容差。后续候选或延期不改历史基准，事件时间正式更正后重新计算。状态按预约当前状态筛选，不筛状态时保留撤销、重审后的既有事实。

过程与写入共用 `PortQueue.Schedule` 事务锁，构建完整JSON后先提交再返回；参数错误52601，业务忙52602。JSON内主外键为十进制文本，时间含UTC偏移（SQL Server可能规范输出Z），全部数组固定输出[]，Snapshot留空供API对原JSON计算SHA-256。正常查询、详情追溯和CSV的一致性由同一统计契约验收。

`StatisticsSqlTests` 在随机独立库用真实事件过程建立固定历史小样本，核对手算、边界、最小权限和对象数量。该核验不操作用户 `PortQueue` 库；API、浏览器和视觉验收分别记录，不能由SQL通过替代。

### 第五阶段收口与3D1升级

已有5A—5D数据库依次显式重跑 `04_procedures.sql`、`14_appointment_registration.sql`、`19_berth_operations.sql`、`22_appointment_lifecycle.sql`、`09_permissions.sql` 和 `06_smoke_tests.sql`，再构建并重启API。泊位写入新增预览时计划状态基准；审核新增读取时申报版本。旧页面需刷新后办理，旧请求仍可核对历史回执。

`21_berth_scenarios.sql` 是可选的四条完整到访场景，依赖05、10、13、15、19。脚本整理三个已知泊位的中文名称，保留代码和主键；仅首次新增草稿、确认及候选、执行中、已完成。历史申请/版本有明确来源，实际进港和靠离泊经事务过程登记；编制和确认后的待办安排位于未来，实际事实位于过去，跨午夜时使用日期切换或48小时观察。重跑按来源审计跳过，不覆盖用户后续办理，不随启动重置日期。本批仍是合成业务场景，最终展示数据整理按统一验收计划执行。

3D1在同一次到访中更正被驳回申报并返回待审核，保留船舶、预约和到访编号；两份修改前后快照与重新提交一起提交。历史内容经 `usp_get_appointment_resubmissions` 按预约读取，HTTP要求登录，不扩大原始审计表权限。当前审核字段清空，下一次审核必须匹配最新申报版本。网络中断只读核对原请求，不能用当前“待审核”状态推断某次请求成功。

## 本地连接示例

### 第六阶段实际作业升级与事实时间语义

已有第五阶段库先执行 `04_procedures.sql`、`23_port_operations.sql`、`09_permissions.sql`，再执行 `06_smoke_tests.sql` 并重启API。04保留历史种子入口的原调用签名，追加可选参数关闭内部结果集；23受控入口在全部校验、审计及外层提交后才返回回执。09撤销应用对旧进港/靠离泊入口的EXECUTE，应用只可调用新入口，仍禁止所有直接表写入。内部快照与全链验证过程不授予应用EXECUTE。

23创建一个专用内联查询函数、三个对应用开放的过程（待办/详情/资源查询、事实命令、原请求核对）和两个内部过程（快照、事实校验）。查询用参数化字面搜索、全量计数和分页；完成、撤销、重审但存在事实的到访仍可追溯。已靠泊的计划/实际比较使用原执行版本，资源区的预计离泊保留最新安排；实际占用只由靠离泊事件决定。

旧 `CK_port_event_created_before_event` 将实际事件时间约束为不晚于原录入时间，不适用于记录本身误录后的正式更正。23幂等移除这一CHECK，01新库同步移除；不修改已有数据、`created_at` 或审计。未来时间限制由普通登记和受控更正事务按服务器当前UTC时钟重新验证，应用不能直接UPDATE绕过。更正只能改变 `event_time`，保持事件身份、类型、原记录人、原录入时间、分类关联和实际执行版本，另追加原值、新值、原因、操作者及更正时间。更正允许晚于原录入时间，但不能在未来或破坏审批、前后事实、执行版本、同船相邻到访、泊位实际占用及锚地任意历史时段容量。

所有6B/6C写入共享既有调度事务锁，快照同时覆盖预约审批、计划状态和全部版本、锚泊、实际事件及更正审计。请求键与内容摘要按账号保存于追加审计；重复同内容返回原回执，异内容拒绝。回执为只读查询，并等待在途事务结束，不用未提交的404判断写入失败。登记备注可空，更正原因必填。ADMIN / DISPATCHER / RECORDER可登记与更正，REVIEWER只读。

每次入锚更正按该段停留原始INSERT审计中的时间定位当时适用批准，再用预约审核和变更审计还原该次批准的失效边界。复审前已合法发生的旧停留可更正，复审后新停留不能倒移到再次批准之前，也不能借用本次到访最早的一次批准。审核时间线按实际状态展示批准或驳回，撤销后的现有审核字段用中性“审核完成”，避免把仍保留的历史审核误标为当前批准。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
& $sqlcmd -C -S '(localdb)\PortQueueDev' -i 'database\00_create_database.sql'
```

这里的 `(localdb)\PortQueueDev` 是本机 LocalDB 实例名，`PortQueue` 是实例中的数据库名。实例停止时先执行 `SqlLocalDB start PortQueueDev`；实例启动和数据库创建是两个步骤。`00_create_database.sql` 不会创建 LocalDB 实例，只会在 SQL Server 连接成功后创建数据库。

当前项目不把连接密码写入脚本。若 LocalDB 无法启动，请安装 SQL Server Developer 或 Express 并在本地配置连接字符串；不要因为客户端工具不同而改动关系模型。

## 物理设计原则

- 表、视图和过程全部使用 `dbo` 架构。
- 业务表的标识使用 `BIGINT IDENTITY(1,1)`，便于演示环境稳定生成；业务编号和联合候选键仍由唯一约束保证。
- `datetime2(0)` 统一保存 UTC 并精确到秒；页面按港口时区 Asia/Shanghai 转换。
- 字符串业务文本使用 `nvarchar`，代码和状态使用 `varchar`。
- 历史记录不级联删除；外键默认 `NO ACTION`。
- 跨表约束不能用普通 `CHECK` 表达的部分，由触发器和事务过程共同保证。

## 验证脚本

`06_smoke_tests.sql` 检查 21 张表、3 个视图、30 个过程（含受控内部助手）、8 个表级业务触发器、过滤唯一索引、业务表索引和参考种子数据；参考数据包括港口、码头、锚地、泊位及泊位船型关系。`07_business_smoke_test.sql` 回滚式贯通审核、锚地事件、计划确认、实际进港、靠泊和离泊；`08_constraint_smoke_tests.sql` 回滚式验证错误字典类型被拒绝。

SQL 文件按 UTF-8 保存。通过 Windows ODBC 版 `sqlcmd` 执行含中文脚本时必须显式指定 `-f 65001`；否则可能把中文解析为错误字节并报字符串未闭合等误导性错误。当前参考设施与场景使用中文业务名称；不要通过改中文内容来绕过客户端编码配置。

连接成功后，SQL Server 扩展的对象树可以直接展开 `PortQueue` 查看这些对象；对象树不显示行数据，行数据通过 `SELECT` 查询或 `06_smoke_tests.sql` 结果查看。

以下阶段记录保留各批次当时的对象数与改动背景；执行当前仓库的09权限脚本前必须先部署19、22、23，当前升级入口统一使用上方“当前已有库增量部署”，不直接照抄历史批次顺序。

## 阶段 1 已有数据库升级

以下保留早期基线准备方式；当前已有第四阶段库使用上方“当前已有库增量部署”。更早的库先补齐触发器和16增量列，按主港迁移要求先15后05，再完成当前过程与权限部署；不要重跑 `01_schema.sql`，也不删除旧数据库文件。`bootstrap-localdb.ps1` 对已有库只读检查，不自动执行这些升级。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('03_triggers.sql','16_anchorage_operations.sql','04_procedures.sql','14_appointment_registration.sql','19_berth_operations.sql','22_appointment_lifecycle.sql','23_port_operations.sql','24_statistics.sql','15_yangshan_reference.sql','05_seed_reference.sql','09_permissions.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Database deployment failed: $file" }
}
```

`-f 65001` 明确 UTF-8，`-b` 保证失败停止。`09` 只创建无登录验证用户；实际 API 使用低权限连接须另外映射非管理员 Windows 身份，LocalDB 所有者不会被此脚本降权。

## 阶段 1 验收与演示

```powershell
# SQL Server 2019 语法检查，复用 SQL Server VS Code 扩展中的 ScriptDom。
powershell -ExecutionPolicy Bypass -File tests/database/check-sql.ps1
# 标准库 Python + sqlcmd；随机测试库内完成事务、权限、并发和演示验证后清理。
python tests/database/run_stage1.py
# 独立装载合成演示事实；重跑不会重置业务状态。
sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i database/10_seed_demo.sql
sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i database/11_statistics.sql
```

此处记录阶段3C时的历史基线：21 表、3 视图、8 业务过程、8 表级触发器、45 个业务表索引。此前的 203 包含系统索引，不作为业务对象数量。完整设计和用例见 `docs/stages/stage-1-database.md`，结果见 `docs/reviews/2026-11-02-stage1-database-review.md`。

## 阶段 2 场景数据与总览

本机已于 2026-11-08 装载本批数据。新环境在基线部署完成后按 `10 → 12 → 13` 执行；`11` 是查询，不是数据导入依赖。现有库不重跑 `01_schema.sql`。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('10_seed_demo.sql','12_refresh_sample_labels.sql','13_seed_port_scenarios.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Scenario import failed: $file" }
}
```

仅有项目场景数据时共 53 条预约：草稿 8、待审核 9、已批准 10、已驳回 8、已撤销 8、已完成 10；49 个不同申请到港时刻。原五条历史申请时间保留。数据不是实时港口或 AIS 数据；船舶标识的格式正确不代表注册资料已核实。脚本用整批事务与应用锁防止半批写入，重复执行不重置已有状态；`12` 每次实际改名保留前后审计快照。

`queries/overview.sql` 为只读 API 的 SQL 源，通过现有表与视图计算全量预约状态、队列/计划概要、三个主指标及分页实际事件；它不创建第 4 个 VIEW。`13` 的历史审核/确认是有明确时间的归档快照，实际事件通过现有事务过程登记，不能把该初始化脚本当作日常审核入口。场景账号使用不可登录的随机占位哈希，没有可供用户登录的预设密码。

业务口径、角色边界和后续实现顺序见 `docs/business-flow.md`；独立测试库会验证导入、幂等性、责任人、最小读取权限和总览结果。


阶段 3A 新增 `queries/account.sql` 与 `queries/manage-account.sql`：前者供可信后端验证账号，后者只由本机管理命令执行账号维护和脱敏审计。`09_permissions.sql` 增加必要的认证列读取，仍禁止应用角色直接写表。本机本轮已部署该权限更新，其他环境按顺序执行一次即可，不需要重建 21 张表。个人账号密码由操作者在管理命令中隐藏输入；3B 另依用户授权新增四个公开初始密码的专用演示账号，使用方法见 [3B 交付说明](../docs/stages/stage-3b-delivery-guide.md)。

## 独立答辩数据

数据整理使用独立新库，详见[答辩数据与业务故事](../docs/data/defense-dataset.md)。在根目录Release构建后执行`powershell -ExecutionPolicy Bypass -File .\database\prepare-defense-data.ps1`；工具创建新库、部署当前对象、初始化真实开发账号、执行28并用29核验，输出清单和启动命令。它不会修改默认PortQueue连接、覆盖旧快照或重置用户操作。不要把28/29直接在开发库运行，它们会拒绝非答辩库。

`-VerifyDatabase <完整库名>`只读检查现有快照；`tests/database/verify_defense_data.py`检查幂等与非空/未来参数保护。目标日期默认2026-12-14、答辩时间13:30—14:00（北京时间），事实仍以真实SQL时钟为准，临近答辩显式准备新快照。备份、数据库文件、运行日志与清单位于忽略目录，不提交Git。

## 阶段 3B 更新

本机已执行更新后的 `04_procedures.sql` 和 `09_permissions.sql`，不需重跑建表或场景脚本。其他已有基线的环境按此顺序执行这两个脚本，再更新后端。审核过程新增 ADMIN/REVIEWER 的事务内授权、空白驳回原因校验；权限脚本补齐完整申报详情的必要读取列。仍为 21 表、3 视图、7 过程、8 表级触发器。

`queries/appointment-detail.sql` 是后端嵌入查询，更新程序集后生效，不作为新数据库对象部署。四个专用账号通过 `account seed-demo` 显式初始化，本机已完成；过程不重置现有个人账号。后续演示审核会真实改变预约和审计，不能为恢复初始统计数字直接改状态或删除历史。

## 阶段 3C 增量部署

本机开发库已于 2026-11-09 完成。其他已有数据库先部署 `14_appointment_registration.sql`，再执行 `09_permissions.sql`；按需重跑 `12_refresh_sample_labels.sql` 将早期种子中的港口、公司和设施显示名称整理为中文。12 仅匹配指定代码及原始名称，每次实际变化追加审计，重复执行不追加相同修改；不能把名称整理误作基础资料管理功能。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('14_appointment_registration.sql','09_permissions.sql','12_refresh_sample_labels.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Deployment failed: $file" }
}
```

阶段3C完成时的对象数：21 表、3 视图、8 过程、8 表级触发器、45 个业务表索引。新增过程为 `usp_save_appointment`；编号生成、原请求重放、并发版本、值域、角色、状态与审计均在事务边界内处理。完整契约见 [3C 设计](../docs/stages/stage-3c-registration-and-port-overview.md)。

总览的服务港口由 API 配置 `Port:Code` 指定（当前 SH-YS）。`queries/registration-options.sql` 读取真实候选，不新增数据库视图；后续业务通用列表 SQL/API 已撤下。SQL 源文件在构建时嵌入后端，修改查询 SQL 后需重新构建并重启 API。

## 中期主港资料调整（2026-11-10）

当前主港为上海洋山深水港，`SH-YS` 是项目内部代码。对已有青岛场景库，**先执行 15，再重跑更新后的 05**；否则会先在新主港生成同编码设施，造成需要人工核对的冲突。全新库按上方顺序，05 已直接建立洋山资料，15 可安全重跑。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('15_yangshan_reference.sql','05_seed_reference.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Reference migration failed: $file" }
}
```

本机已执行 15。脚本只迁移匹配已知代码及名称的合成码头和锚地，保留设施主键、泊位引用、用户预约与历史事件；旧青岛港保留为前后港可用的外部资料。旧锚地坐标清空，不冒充洋山坐标。每次实际变化追加审计，重跑不重复写入。目标代码冲突时整笔回滚，不覆盖人工资料。21 表、3 视图、8 过程、8 表级触发器及 45 个业务索引保持不变。

3 座码头、4 处锚地、3 个泊位是系统内课程场景登记量，不代表现实洋山港完整设施规模。所有预约总量和状态来自数据库，用户登记审核后应随之改变。数据库基线已具有后续业务规则；专用业务页面/API 仍待接入，两者分别验收。

## 阶段4C：锚地实际登记与人工预计

已有4B数据库只执行下列增量，随后构建并重启API；不要重建业务表、清空业务事实或把历史预计回填成人工预计。三个业务视图的现有列保持兼容。阶段4C完成时为21表、3视图、9业务过程、8表级触发器；当前完整部署增加19中的两个过程，共11个。

```powershell
$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'
foreach ($file in @('16_anchorage_operations.sql','04_procedures.sql','09_permissions.sql')) {
    & $sqlcmd -S '(localdb)\PortQueueDev' -E -C -b -f 65001 -i (Join-Path 'database' $file)
    if ($LASTEXITCODE -ne 0) { throw "Anchorage deployment failed: $file" }
}
```

16可重复执行：增加可空的`manual_estimated_berthing_at`和默认0的`estimate_version`，保留`estimated_berthing_at`原值、队列顺位、事件和审计。增量先加列，再绑定检查约束，兼容尚未具有新列的旧表。04的确认计划过程不再复制任何预计时间；人工预计由`usp_set_anchorage_estimate`维护，要求当前在场有效停留、ADMIN/DISPATCHER、原版本、未来秒精度时间（或NULL清除）及必填原因。成功增加版本，审计同笔提交并保存`operation_reason`。

`usp_record_anchorage_event`保留原前六个参数与默认两列返回。新增末尾参数`@queue_entry_id`、`@home_port_code`和`@return_details`。**离锚必须显式传入选定的停留ID**；过程在调度锁内验证其仍未关闭，不能用预约号自动关闭另一段新停留。入离锚仅ADMIN/DISPATCHER/RECORDER可操作；入锚校验本港、设施启用/容量、批准时刻、船舶当前在场、既有进港与历史时间交叠；停用设施仍可登记已有停留离锚。API通过真实会话传操作者，并校验CSRF，客户端不能传角色或操作者。

写成功返回事件/停留或预计新版本，不追加一次可能失败的详情查询来决定保存结果。HTTP成功后读取失败按“已保存、刷新失败”处理；响应不明时按原停留和事件时间核对，不自动重写。查询SQL在构建时嵌入，新增候选提供关键词、分页和总量；没有新增通用业务列表。

验证使用随机独立库：`dotnet test PortQueue.sln -c Release`，以及`python tests/database/run_stage1.py`。4C测试包括真实旧结构迁移两次、四角色、未来/倒置时刻、满容量、撤销仍在场、同物理船重复、旧停留晚到请求、并发预计、事件分类与审计回滚、应用最小权限和计划不覆盖预计。旧历史SQL夹具显式设定历史批准时刻并传停留ID，生产规则不为测试放宽。

## 阶段4D：完整队列快照调序

阶段4反馈修订部署：重跑`09_permissions.sql`补历史版本最小列权限，构建并重启API。样例按`17_seed_anchorage_scenarios.sql`→`18_refine_anchorage_scenarios.sql`显式执行；已有17样例的库只执行18，不随应用启动自动执行。18简化已知设施名，保留主键、代码、容量和引用；只整理原登记请求审计、船舶、账号、初始单次事件及同刻时间链都匹配的12条合成停留。每船时间分散，记录时间`created_at`和原审计保留，修订追加前后快照、原因、批次；人工改过的时间、离锚和再入锚跳过。预计、调序和既有计划不重置。

少量尚未办理样例经原事务过程补充人工预计和确认计划，仍检查船型、尺度、吃水、吨位、冲突。申请窗口是期望，延后安排保留原申请用于偏差核对；资源不足不强行安排，批次标记防止重跑偷偷补办。页面不随机改时间，也不随打开日期重置历史。这批数据仍是合成场景，最终答辩前按统一验收计划整理完整故事，不冒充实际洋山港实时船况。真实业务API未开放任意回填历史。

已有4C库只需显式重跑`04_procedures.sql`并更新API程序集，无加表/加列/新增授权。`usp_adjust_queue`原前四参数后新增**必需**的`@expected_snapshot`及可选`@home_port_code`。原调用者必须先读取完整队列快照并显式提交；不接受NULL、缺失、截短或超长快照。SQL入参保留足够长度后检查恰好64位十六进制，避免SQL参数绑定时静默截断。快照来自按顺位、停留ID排序的完整WAITING/ASSIGNED成员，`id:position:status`以`|`拼接，按UTF-16LE、无BOM计算SHA-256，与4B查询响应相同。

调度锁内先重验ADMIN/DISPATCHER、本港范围、当前有效停留及完整快照，再处理目标顺位。匹配快照的原位操作成功返回影响0条，不写调整或审计；旧快照即使目标看似已相同仍返回冲突。移动时先暂移至不冲突的正数区间，保留唯一索引，再一次保存全部受影响成员；每个实际移动成员均有调整明细和前后审计，实际事件和在场人数不变。提交后返回`queueEntryId`、原/新顺位、影响数及保存后的快照。

HTTP为`POST /api/anchorage-stays/{queueEntryId}/reorder`，输入`newPosition`、必填且最多500字的`reason`、`expectedSnapshot`。真实会话与CSRF沿用4C；冲突使用`QUEUE_SNAPSHOT_CHANGED`，读取最新队列并保留原因，不能自动重试写入。前端拖动和精确顺位表单共用此接口。`run_stage1.py`直接过程调用已全部改为显式快照，双连接回归使用同一份读取结果验证冲突；没有空快照兼容路径。

## 阶段5A：泊位资源与实际占用查询

已有第四阶段库只需重跑`09_permissions.sql`补齐资源/版本查询列权限，然后构建并重启API；不执行01、不重建或重新装载数据。`queries/berth-schedule.sql`、`berth-visits.sql`、`berth-visit.sql`构建时嵌入程序集，分别负责资源排期、完整分页到访、版本与事件详情。仍为21个基本关系、3个业务视图，没有增加持久化对象或业务过程。

排期按本港设施与指定24/48小时范围读取。实际占用由靠离泊事件和靠泊时引用的执行版本还原，未离泊保留至后续日期，不按计划结束释放，也不反向显示在靠泊以前。待安排为已批准且无计划或DRAFT，不要求先入锚；已取消计划不自动重新创建。三项API仅对四种登录角色开放，正式写接口按5B—5D分别验收。

## 2026-11-29 预约撤销与批准后变更

显式升级顺序：04 → 14 → 19 → 22 → 09 → 06，再构建/重启API。22提供关联影响与重编资格函数、撤销/重审事务及只读回执；14中的内部保存过程不授予应用角色。保留21个基本关系、3个业务视图，新增审计仍使用既有日志，不重装样本。撤销与变更分别处理有效队列、实际在场及旧计划资格；不能用清空事件或到点自动完成来整理展示数据。
