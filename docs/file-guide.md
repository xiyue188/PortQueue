# PortQueue 文件职责索引

本文档用于帮助课程设计成员在 VS Code 中快速定位文件。文件职责按当前阶段划分；新增文件必须归入已有层次，并在这里补充说明。

## 根目录

| 路径 | 职责 |
|---|---|
| `AGENTS.md` | 项目协作规则、技术基线、数据库约束和开发流程；它是后续实现的工作约束。 |
| `README.md` | 项目概览、目录导航、当前状态和最短启动路径。 |
| `PortQueue.sln` | .NET 解决方案入口，统一组织 API、应用层、基础设施和测试项目。 |
| `Directory.Build.props` | 统一 .NET 编译设置，包括 nullable、隐式 using 和警告处理策略。 |
| `global.json` | 锁定项目使用的 .NET SDK 主版本，避免不同机器产生不可比的构建结果。 |
| `.gitignore` | 排除构建产物、依赖缓存、本地配置、数据库文件和日志。 |
| `.gitattributes` | 统一文本文件换行和 SQL、Markdown 等文件的 Git 属性。 |
| `.editorconfig` | 统一缩进、编码、换行和尾随空格规则。 |
| `package.json` | pnpm 工作区级前端命令入口。 |
| `pnpm-workspace.yaml` | 声明前端工作区和构建依赖白名单。 |

## 数据库

`database/` 是 SQL Server 物理设计和部署脚本的唯一来源。部署顺序以 database/README.md 为准；14、19 须在 09 权限脚本之前执行；旧青岛场景库须先执行 15，再重跑更新后的 05，不能只按编号排序。

| 路径 | 职责 |
|---|---|
| `00_create_database.sql` | 创建或准备课程设计使用的数据库。 |
| `01_schema.sql` | 创建 21 个基本关系、主外键、候选键、值域约束和索引。 |
| `02_views.sql` | 创建 3 个面向队列、计划和事件查询的业务视图。 |
| `03_triggers.sql` | 承担字典类型与标识、事件分类、重复事件和审计只追加等必须靠数据库保护的约束。 |
| `04_procedures.sql` | 承担预约审核、队列调序、计划版本、计划确认、锚地事件、实际进港和靠离泊等事务写操作。 |
| `05_seed_reference.sql` | 写入可重复使用的基础字典、港口、锚地、泊位等参考数据；保留停用状态。 |
| `06_smoke_tests.sql` | 检查 21 表、3 视图、11 过程、8 表级触发器、约束可信状态和业务表索引。 |
| `07_business_smoke_test.sql` | 在事务中贯通一条核心业务链路，结束时回滚测试数据。 |
| `08_constraint_smoke_tests.sql` | 验证错误字典类型等关键非法输入会被拒绝。 |
| `09_permissions.sql` | 创建应用最小权限角色和无登录验证用户；不创建密码或本机登录。 |
| `10_seed_demo.sql` | 按需装载 PQ-DEMO 演示业务事实，重复执行不重置状态。 |
| `11_statistics.sql` | 提供等待、偏差、准点率和泊位观测利用率的口径查询。 |
| `12_refresh_sample_labels.sql` | 整理旧五条样例的展示名称、业务编号和旧审核文案，保留主外键及业务事实，追加审计快照。 |
| `13_seed_port_scenarios.sql` | 增加 48 条可重跑的合成场景；覆盖六类状态、排队、确认计划与已完成作业。 |
| `19_berth_operations.sql` | 泊位业务事务与原请求核对；部署在04之后、09之前，保留旧数据。 |
| `20_business_numbers.sql` | 将有原创建审计证明的旧UUID展示号整理为日期与完整主键编号，保留事实并追加审计，可重复执行。 |
| `queries/appointments.sql` | API 执行的参数化预约 SELECT；构建时嵌入后端程序集，不部署为新表、视图或过程。 |
| `queries/overview.sql` | 单条 SELECT 读取独立总览指标、六状态分布及分页实际事件，不跟随预约筛选，不新增持久化对象。 |
| `tests/database/run_stage1.py` | 创建随机独立测试库，执行业务、权限、回滚、并发和演示数据验收，默认结束后清理。 |
| `tests/database/check-sql.ps1` | 调用 SQL Server ScriptDom 做静态语法检查，不连接数据库。 |
| `bootstrap-localdb.ps1` | 本机环境引导：检查/创建/启动实例，数据库不存在时恢复，已有或安全挂接的数据库只读检查，资料、过程和编号升级必须显式执行。 |
| `README.md` | 说明 SQL Server 环境、执行顺序、验证方式和常见故障。 |

## 后端

后端按 API、应用契约、基础设施三层组织。当前完成健康接口、预约、独立总览、真实会话、锚地及泊位5A—5D办理；独立实际记录仍按阶段接入。

| 路径 | 职责 |
|---|---|
| `src/PortQueue.Api/Program.cs` | Web 应用启动组合根：注册控制器、异常处理、健康检查和基础设施。这里不写业务 SQL。 |
| `src/PortQueue.Api/Controllers/HealthController.cs` | 提供不依赖业务数据的服务存活检查接口。 |
| `src/PortQueue.Api/Controllers/AppointmentsController.cs` | 提供 `GET /api/appointments`，连接 HTTP 请求与查询接口。 |
| `src/PortQueue.Api/Appointments/AppointmentQueryRequest.cs` | 校验页码、页容量、状态和关键词，归一化输入。 |
| `src/PortQueue.Api/Errors/ApiExceptionHandler.cs` | 输出稳定的 503/500 错误，不回传 SQL 或堆栈。 |
| `src/PortQueue.Application/Appointments/` | 预约查询条件、结果类型与查询接口。 |
| `src/PortQueue.Infrastructure/Appointments/SqlAppointmentQueries.cs` | 绑定参数、执行唯一 SQL 源并映射预约分页结果。 |
| `src/PortQueue.Api/Controllers/OverviewController.cs` | 提供 `GET /api/overview?eventsPage=1`，校验动态页码，返回全港摘要、事件分页或统一错误响应。 |
| `src/PortQueue.Application/Overview/PortOverview.cs` | 总览指标、近期事件的返回契约及查询接口。 |
| `src/PortQueue.Infrastructure/Overview/SqlOverviewQueries.cs` | 执行嵌入的总览 SQL，映射计数与事件；管理超时与取消。 |
| `src/PortQueue.Api/Appointments.http` | 预约成功、筛选、分页和失败请求样例。 |
| `src/PortQueue.Api/appsettings*.json` | 非敏感配置模板；本地连接信息只能放在未提交的本地配置或用户机密中。 |
| `src/PortQueue.Api/Properties/launchSettings.json` | VS Code/`dotnet run` 的本地启动配置。 |
| `src/PortQueue.Application/Abstractions/` | 应用服务和查询契约，保持业务语义与 ASP.NET、Dapper 解耦。 |
| `src/PortQueue.Infrastructure/DependencyInjection.cs` | 注册 Dapper、SQL Server 和其他基础设施实现。 |
| `src/PortQueue.Infrastructure/Database/DatabaseOptions.cs` | 定义数据库连接配置节。 |
| `src/PortQueue.Infrastructure/Database/ISqlConnectionFactory.cs` | 为应用层提供可测试的连接创建抽象。 |
| `src/PortQueue.Infrastructure/Database/SqlConnectionFactory.cs` | 按配置创建 `Microsoft.Data.SqlClient.SqlConnection`；不负责建表和事务业务。 |
| `tests/PortQueue.Api.Tests/` | 接口和应用级自动化测试；每个新业务阶段至少补成功和失败场景。 |
| `tests/PortQueue.Api.Tests/Appointments/OverviewScenarioTests.cs` | 在独立数据库验证场景装载、重复执行无额外写入、审核完整性和最低读取权限下的总览结果。 |

## 前端

| 路径 | 职责 |
|---|---|
| `web/port-queue-web/src/main.ts` | Vue 应用入口，挂载根组件和全局样式。 |
| `web/port-queue-web/src/App.vue` | 工作区入口，挂载共用真实查询的预约工作台。 |
| `web/port-queue-web/src/views/AppointmentListView.vue` | 共用总览、预约、锚地和泊位的稳定外框；协调浏览器往返、同次到访定位及相关写入后的缓存失效。 |
| `web/port-queue-web/src/api/appointments.ts` | 预约 API 客户端和响应结构校验；不提供 Mock 兜底。 |
| `web/port-queue-web/src/composables/useAppointments.ts` | 区分正在请求与已经显示的条件，管理取消、超时、分页和迟到响应；加载保留旧表格，失败清除。 |
| `web/port-queue-web/src/composables/useAppointmentSelection.ts` | 独立保存所选详情，候选/表格直接选择，事件按主键读取；不修改清单查询，处理取消、失败与重试。 |
| `database/queries/appointment-detail.sql` | 按主键精确读取预约及船舶/审核信息，供详情独立选择使用；纯 SELECT，不新增数据库对象。 |
| `web/port-queue-web/src/composables/useOverview.ts` | 独立请求、30秒快照轮询及可见性生命周期；请求失败清除旧数值，保持动态页码与旧响应保护。 |
| `web/port-queue-web/src/types/appointment.ts` | 前端预约状态、查询和响应类型。 |
| `web/port-queue-web/src/components/PortOverview.vue` | 全港场景与六状态分布，明确进入对应完整清单；替代旧单船轮播。 |
| `web/port-queue-web/src/components/PortProcess.vue` | 居中业务路径与沿线小船；管理暂停/减少动画/可见性，不表示真实船位。 |
| `web/port-queue-web/src/components/SessionAccount.vue` | 真实账号入口与登录表单、错误反馈、原生模态焦点。 |
| `web/port-queue-web/src/composables/useSession.ts` | 同源 Cookie 会话和内存防伪造令牌，不保存密码。 |
| `web/port-queue-web/src/components/RecentPortEvents.vue` | 固定标题、真实事件分页、可暂停自动滚动及事件到预约的导航；管理可见性/聚焦/触摸和资源清理。 |
| `web/port-queue-web/tests/search-and-events.spec.ts` | 验收完整候选、加载更多、失败重试、事件轮播、历史分页、减少动画偏好及六种状态表达。 |
| `web/port-queue-web/src/components/AppointmentTable.vue` | 预约清单表格，支持鼠标及键盘选择、内部滚动。 |
| `web/port-queue-web/src/components/AppointmentRecords.vue` | 完整预约清单的结果容器；管理过滤、分页、局部加载、空/错状态，不自行请求数据。 |
| `web/port-queue-web/src/components/AppointmentSearch.vue` | 真实 API 候选下拉；防抖、取消、键盘、输入法、失焦及失败重试，与主清单查询解耦。 |
| `web/port-queue-web/src/components/AppointmentDetail.vue` | 选中预约的船舶、公司、完整申报、到访计划及审核事实，组织状态进度与审核入口。 |
| `web/port-queue-web/src/components/PortIcon.vue` | 集中维护统一描边 SVG 图标。 |
| `web/port-queue-web/src/utils/appointmentPresentation.ts` | 统一北京时间格式、状态中文名称与状态颜色。 |
| `web/port-queue-web/src/assets/` | 船舶示意素材及来源记录；图片本身嵌入来源元数据。 |
| `web/port-queue-web/src/styles.css` | 冰蓝玻璃设计变量、侧栏、工具区、主次分栏、表格和响应式规则。 |
| `web/port-queue-web/playwright.config.ts`、`tests/appointments.spec.ts` | 本机 Edge 浏览器验收，验证真实查询和异常恢复并保存截图。 |
| `web/port-queue-web/DESIGN.md`、`.impeccable/design.json` | 最终视觉规范与对应组件预览数据；供后续页面保持统一，不参与生产页面加载。 |
| `web/port-queue-web/vite.config.ts` | Vite 插件、端口和 `/api` 到 `http://localhost:5180` 的本地代理。 |
| `web/port-queue-web/package.json` | 前端依赖和类型检查、构建、开发命令。 |
| `pnpm-lock.yaml` | 在工作区根目录统一锁定前端依赖版本；不在 `web/port-queue-web` 再维护第二份 lockfile。 |

## 文档与配置

| 路径 | 职责 |
|---|---|
| `docs/implementation-roadmap.md` | 阶段目标、业务路径和实现顺序。 |
| `docs/acceptance-plan.md` | 中期与最终验收案例、证据和完成判定。 |
| `docs/stages/stage-2-delivery-guide.md` | 阶段 2 前后端与数据库变化、输入输出、联调过程，以及教师要求的结构/数据展示说明。 |
| `docs/stages/stage-2-ui-reference-redesign.md` | 用户参考图改版的范围、视觉约束和 U01—U08 验收条件。 |
| `docs/stages/stage-2-overview-and-scenarios.md` | 总览定位、场景数据、主图、简洁文案与真实账号状态的 R01—R08 验收条件。 |
| `docs/stages/stage-2-interaction-polish.md` | 候选搜索、页面缓存、稳定布局和视觉细化的 I01—I08 验收条件。 |
| `docs/stages/stage-3-appointment-workflow.md` | 阶段 3 的分批设计；3A、3B、3C 已分批实现，详细验收见各批次交付记录。 |
| `docs/business-flow.md` | 业务主线、页面职责、申请/计划/实际时间、状态、数据性质及下一批权限设计。 |
| `docs/design/reference/` | 用户提供的五张原始参考图和来源说明，作为后续界面的视觉依据。 |
| `docs/physical-design-and-operations.md` | 物理类型、约束分工和业务操作契约。 |
| `docs/decision-log.md` | 记录影响模型和技术路线的关键决策。 |
| `docs/reviews/` | 每个里程碑的构建、测试、SQL 检查和深度 review 结论。 |
| `config/` | 可提交的本地配置示例，不放密码、令牌和真实连接凭据。 |
| `.vscode/` | VS Code 的任务、推荐扩展和项目级编辑设置；MSSQL 的编辑器错误诊断已关闭，避免扩展对 SQL Server `THROW` 等合法语法产生误报，真实校验由 SQL Server 和 `tests/database/check-sql.ps1` 负责。 |

## 修改顺序

涉及数据库业务的改动按以下顺序进行：先更新 `database/` 和设计文档，再更新应用层契约与基础设施，最后接入控制器和前端。每一阶段只实现一个可演示用例，并把验收证据写入 `docs/reviews/`。

## 注释约定

- C# 文件用 XML 注释说明公开类型和接口的业务职责；复杂事务或状态判断旁边说明原因。
- Vue、TypeScript 和 CSS 文件在模块顶部说明模块边界；模板只保留对业务有帮助的注释。
- SQL 文件在文件头说明模块、执行顺序和约束分工；重要过程按“输入—前置条件—事务动作—结果”分段。
- JSON、项目文件和 lockfile 不添加会破坏格式的伪注释，配置含义统一写在 README、runbook 或文件名附近的文档中。
- 注释解释“为什么”和“边界”，不重复描述显而易见的语法；注释必须随代码变更同步更新。

## 阶段 3A 身份与账号文件

| 文件 | 职责 |
|---|---|
| `database/queries/account.sql` | 查询可信服务端所需的账号与角色启用信息。 |
| `database/queries/manage-account.sql` | 本机账号维护事务与不含凭据的审计。 |
| `src/PortQueue.Application/Accounts/Account.cs` | 内部账号模型及仓储接口，禁止直接作为 HTTP 响应。 |
| `src/PortQueue.Infrastructure/Accounts/SqlAccountStore.cs` | Dapper 参数化账号读取和维护，SQL 由 database/ 嵌入。 |
| `src/PortQueue.Api/Security/SessionSecurity.cs` | 标准 Cookie、密码验证、权限策略、身份复核与登录限速。 |
| `src/PortQueue.Api/Controllers/SessionController.cs` | 会话查询、登录退出、防伪造校验和公开响应。 |
| `src/PortQueue.Api/Commands/AccountCommand.cs` | 本机管理命令与隐藏密码输入，不启动第二个 Web 服务。 |
| `tests/PortQueue.Api.Tests/Security/SessionTests.cs` | 真实 SQL/API 认证、越权、防伪造、限速、失效和审计测试。 |
| `web/port-queue-web/tests/session.spec.ts` | 独立随机测试库、真实 API 和浏览器登录验收。 |
| `docs/stages/stage-3a-delivery-guide.md` | 本轮变化、账号创建命令、输入输出、文件职责和下一批。 |

## 阶段 3B 新增文件

| 文件 | 职责 |
|---|---|
| `src/PortQueue.Api/Security/DemoAccounts.cs` | 仅开发环境启用的真实专用账号声明及幂等初始化，公开初始密码按用户授权提供。 |
| `src/PortQueue.Application/Appointments/AppointmentDetail.cs` | 完整审核详情契约，与轻量列表字段分离。 |
| `src/PortQueue.Application/Appointments/IAppointmentReviews.cs` | 审核写操作和稳定业务异常契约。 |
| `src/PortQueue.Infrastructure/Appointments/SqlAppointmentReviews.cs` | 参数化执行既有事务过程，将已知数据库拒绝映射为业务错误，不自动重放写入。 |
| `src/PortQueue.Api/Controllers/AppointmentReviewController.cs` | 审核授权、防伪造和字段边界；审核人取自会话，返回事务已提交结果。 |
| `web/port-queue-web/src/components/AppointmentProgress.vue` | 船舶场景、真实状态及预约办理进度，不表示 AIS 航程。 |
| `web/port-queue-web/src/components/AppointmentReview.vue` | 批准/驳回确认、意见保留、防重复提交及结果不明时查询恢复。 |
| `tests/PortQueue.Api.Tests/Appointments/AppointmentReviewTests.cs` | 独立 SQL/API 验证完整详情、权限、并发、审核审计及强制审计失败回滚。 |
| `docs/stages/stage-3b-review-and-usability.md` | 本批设计、范围及 L/V/R/U/Q 验收矩阵。 |
| `docs/stages/stage-3b-delivery-guide.md` | 本批实际变化、账号表、演示路径、输入输出和后续边界。 |
| `docs/reviews/2026-11-09-stage3b-review.md` | 实际构建、SQL、HTTP、浏览器及独立审查结果。 |

## 阶段 3C 新增与调整文件

| 文件 | 职责 |
| --- | --- |
| `database/14_appointment_registration.sql` | CREATE/EDIT/SUBMIT 受控事务，校验角色、状态、引用和时间；创建幂等、版本冲突和审计一起提交。 |
| `database/queries/registration-options.sql` | 已启用船舶及港口的真实搜索候选，20 条分页。 |
| `src/PortQueue.Api/Controllers/AppointmentRegistrationController.cs` | 登记、编辑、提交 HTTP 边界，字段校验、会话、CSRF 及错误响应。 |
| `src/PortQueue.Application/Appointments/AppointmentRegistration.cs` | 登记业务数据、结果与持久化接口。 |
| `src/PortQueue.Infrastructure/Appointments/SqlAppointmentRegistration.cs` | 调用唯一登记过程，将 SQL 业务错误映射为中文错误。 |
| `src/PortQueue.Api/Controllers/RegistrationOptionsController.cs` | 登记所需的船舶和港口候选 HTTP 接口，不开放后续业务列表。 |
| `src/PortQueue.Application/Appointments/RegistrationOptions.cs` | 登记候选结果、分页和接口契约。 |
| `src/PortQueue.Infrastructure/Appointments/SqlRegistrationOptions.cs` | 参数化执行仓库 SQL，不拼接用户输入。 |
| `web/port-queue-web/src/components/AppointmentRegistration.vue` | 登记抽屉、草稿编辑及提交确认；处理未知写入结果。 |
| `web/port-queue-web/src/components/ReferenceSelect.vue` | 真实资料搜索、键盘选择、输入法、翻页与请求取消。 |
| `web/port-queue-web/src/styles/business.css`、`styles/registration.css` | 港口概览/流程图及登记表单各自的响应式样式。 |
| `tests/PortQueue.Api.Tests/Appointments/AppointmentRegistrationTests.cs` | 独立 SQL 库中的 API、事务、并发与最小权限验收。 |
| `web/port-queue-web/tests/midterm-overview.spec.ts`、`tests/session.spec.ts` | 真实导航、登记提交闭环、未知响应恢复与截图证据。 |

既有 `AppointmentListView.vue` 负责页面装配与刷新，`AppointmentDetail` 负责详情；`appointment-detail.sql` 增加编辑所需标识和审计版本；`overview.sql` 增加配置港口资料。没有复制表结构或引入新的状态管理框架。

## 中期定稿调整

| 文件 | 职责 |
|---|---|
| `database/15_yangshan_reference.sql` | 事务迁移已知合成设施到上海洋山主港；保留外部青岛港、历史业务引用，变更留审计，清空旧坐标。 |
| `tests/PortQueue.Api.Tests/Appointments/YangshanReferenceTests.cs` | 验证旧场景迁移、引用不变和重复执行无重复资料/审计。 |
| `docs/stages/midterm-finalization.md` | 本批范围、设计及 M01—M07 验收条件。 |
| `docs/stages/midterm-delivery-guide.md` | 实际改动、业务口径、演示步骤及未接入边界。 |
| `docs/runbook.md` | VS Code 两个长期终端的启停、端口定位及数据库恢复入口。 |

已删除三个通用查询页和其专用 SQL/API，不保留无用途的组件或查询层。历史阶段报告说明的是当时实现，当前开放范围以中期交付说明为准。

`web/port-queue-web/tests/dashboard-final.spec.ts` 验证全状态入口、指标说明、轮询生命周期、动画控制与居中截图；同目录 `session.spec.ts` 用独立测试库验证页面新增后另一看板自动更新。计划及验收条件见 `docs/stages/midterm-dashboard-final.md`，交付口径见 `docs/stages/midterm-dashboard-delivery.md`，最终测试与复核见 `docs/reviews/2026-11-10-dashboard-final-review.md`。

## 第五阶段5A文件入口

| 路径 | 职责 |
|---|---|
| `database/queries/berth-*.sql` | 排期、分页到访与单次到访的三个参数化读取，直接使用原计划/版本和事件事实。 |
| `src/PortQueue.Application/Berths/BerthQueries.cs` | 三项查询及返回模型；字符串ID、带时区时间。 |
| `src/PortQueue.Infrastructure/Berths/SqlBerthQueries.cs` | 按主港绑定参数，读取嵌入SQL快照。 |
| `src/PortQueue.Api/Controllers/BerthsController.cs` | 登录角色、时间范围、分页、关键词及ID校验。 |
| `web/port-queue-web/src/views/BerthView.vue` | 日期与到访查询、所选详情、版本时间线和跨页出口。 |
| `web/port-queue-web/src/components/BerthTimeline.vue` | 等比资源时间轴、相交版本分轨、实际占用及等价明细。 |
| `web/port-queue-web/src/composables/useBerths.ts` | 三份独立查询状态、成功条件缓存、取消旧响应及关联变更失效。 |
| `web/port-queue-web/src/api/berths.ts`、`types/berth.ts`、`utils/berthPresentation.ts` | API结构校验、前端类型、计划/候选文字与北京时间表达。 |
| `web/port-queue-web/src/styles/berth.css` | 模块专用冰蓝版式、短屏密度和窄屏布局。 |
| `tests/PortQueue.Api.Tests/Berths/BerthQueryTests.cs`、`web/port-queue-web/tests/berth-read.spec.ts` | 独立数据库/HTTP与真实浏览器任务验收。 |

## 第五阶段5B—5D文件入口

| 路径 | 职责 |
|---|---|
| `src/PortQueue.Application/Berths/BerthOperations.cs`、`Infrastructure/Berths/SqlBerthOperations.cs` | 写契约与参数化事务过程调用，错误映射。 |
| `src/PortQueue.Api/Controllers/BerthOperationsController.cs` | 草稿/调整/确认/取消与原请求核对的HTTP入口，真实权限和CSRF。 |
| `web/port-queue-web/src/components/BerthOperation.vue` | 按钮和拖动共用办理表单、旧新预览及未知结果核对。 |
| `web/port-queue-web/src/composables/useBerthDrag.ts`、`utils/berthPlanning.ts` | 条身/把手Pointer拖动、15分钟吸附、资格提示与当前区间窗口建议。 |
| `web/port-queue-web/src/api/berthOperations.ts` | 不自动重试的写接口与只读回执核对。 |
| `tests/PortQueue.Api.Tests/Berths/BerthOperationTests.cs`、`web/port-queue-web/tests/berth-operations.spec.ts` | 真实数据库事务/HTTP并发与浏览器完整任务验收；浏览器写测试每轮使用新建隔离样本库。 |

## 基础资料维护文件入口

| 路径 | 职责 |
|---|---|
| `database/25_reference_data.sql`、`26_facility_maintenance.sql`、`27_governance_maintenance.sql` | 固定八类资料的受控查询/事务、引用快照、设施能力、账号与船型、审计回执。可信认证过程使用账号审计版本撤销旧Cookie。 |
| `src/PortQueue.Application/ReferenceData/`、`Infrastructure/ReferenceData/` | 维护契约与Dapper参数调用，不接受用户表名或SQL。 |
| `src/PortQueue.Api/Controllers/ReferenceDataController.cs`、`ReferenceValidation.cs` | 管理员、CSRF、字段白名单及原始精度校验，密码只在可信边界散列。 |
| `web/port-queue-web/src/views/ReferenceDataView.vue`、`components/reference-data/` | 单管理入口、目录/档案、设施资源、账号角色、标准编辑和差异确认、可退出的未知结果核对。 |
| `web/port-queue-web/src/composables/useReferenceData.ts`、`api/referenceData.ts`、`types/referenceData.ts`、`utils/referenceDataSchema.ts` | 真实契约、各类字段定义、成功条件、取消和失效缓存；不承担最终业务约束。 |
| `docs/design/reference-data-prototype/`、`facility-prototype/`、`governance-prototype/` | 三批独立HTML设计原型；仅内存样本，与正式页面分别验收。 |
| `tests/PortQueue.Api.Tests/ReferenceData/`、`web/port-queue-web/tests/reference-data.spec.ts` | 真实SQL/HTTP与固定API浏览器回归；真实跨页任务与截图证据在本批忽略提交的artifacts中。 |
