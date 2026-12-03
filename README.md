# PM 活原型与同源需求工作台 v0.1

依据上一层目录中的两份定稿方案。本仓库当前完成 **M1（工程底座）、M2（通用同源运行时与离线双导出）、M3（四类 AI 任务协议、HTML5 门禁与幂等入库）、M4（三栏可视化工作台、独立交换区与本地服务）**。售后双页仅为预置测试场景，工作台不限制业务领域。

## 环境与运行

团队运行基线为 Node.js **24 LTS**（最低兼容声明为 Node.js 22）。运行时使用 Node.js 内置模块及随仓内置的 parse5 HTML5 单文件解析器；无需联网或安装 npm 依赖。

## 启动工作台

```sh
npm start
```

浏览器打开 **http://127.0.0.1:4317/**（保持运行终端开启）。默认只监听本机回环地址，不发布到公网。首次启动自动初始化正式库、独立交换区、交换区技能和只读售后种子的正式副本；不覆盖已有项目。可设置 PROTO_PORT 更换端口。

其他命令：

```sh
node --version
npm test
npm run init
npm run demo
npm run projects
npm run export -- demo-aftersales ./delivery-demo
```

- `npm test`：在独立临时目录执行 M1 + M2 + M3 + M4 自动化验收，不影响真实项目。
- `npm run init`：初始化正式存储区与交换区的 inbox/outbox。
- `npm run demo`：从只读种子复制售后双页项目；重复执行不会覆盖已修改的项目。
- `npm run projects`：列出正式库项目及当前草案版本。
- `npm run export -- <projectId> <新目录>`：导出独立 `index.html`、`PRD.md` 和包含两者的 ZIP；为防覆盖旧交付件，目标目录必须尚不存在。

## 三区位置

| 区域 | 默认位置 | 用途 |
| --- | --- | --- |
| 工作台程序 | 本目录 `pm-proto-agent/` | 源码、测试、初始种子 |
| 正式项目存储 | `~/.pm-proto-workbench/store/` | 每个项目的 project.json、pages、.history |
| 独立任务交换 | `~/.pm-proto-workbench/exchange/` | inbox、outbox；后续由外部客户端使用 |

可通过环境变量 `PROTO_STORE_DIR`、`PROTO_EXCHANGE_DIR` 分别指定外置位置。两者及程序目录不得互相包含或重合。后续外部客户端只应打开 exchange 目录，不应打开其父目录。目录隔离是工作区约定，并不等同于操作系统级权限沙箱。

例如，使用临时独立存储执行种子初始化：

```sh
DEMO_ROOT="$(mktemp -d)"
PROTO_STORE_DIR="$DEMO_ROOT/store" PROTO_EXCHANGE_DIR="$DEMO_ROOT/exchange" npm run demo
```

M4 已接通手动发布 inbox、通用剪贴板回包、outbox 自动监听及 SSE 画布刷新；exchange 工作区技能随服务启动自动生成。工作台不直接调用大模型 API。

## 源码分工

| 文件 | 责任 |
| --- | --- |
| server/index.js | 单端口本地 HTTP API、静态资源、SSE、启动与关闭 |
| server/exchange.js | 初始化独立交换技能、稳定文件扫描与自动入库 |
| server/config.js | 解析本机路径、三区重叠校验、初始化目录 |
| server/project-schema.js | 项目、页面、字段和动作数据契约及引用检查 |
| server/project-store.js | 创建、加载、列表、规则修改、页面写入、精确文案编辑及快照恢复 |
| server/state-files.js | 文件对读写、候选暂存及普通写入失败回退 |
| server/snapshot-store.js | 完整项目快照及哈希校验；恢复前备份当前版本 |
| server/copy-edit.js | data-copy-id 纯文本局部回写与 HTML 文本转义 |
| server/cli.js | 本地初始化、种子导入、项目列表及交付导出入口 |
| server/exporter.js | 从同一项目状态生成单文档离线 HTML、PRD 与 ZIP |
| server/zip.js | 无依赖 ZIP32 打包（store 格式、UTF-8、CRC32） |
| server/task-contract.js | 四类任务回复提取、业务结构契约、稳定 SHA-256 指纹 |
| server/task-broker.js | 任务打包、持久化台账、双通道共用入库、版本冲突、草案与盲审 PM 确认 |
| server/payload-guard.js | HTML5 DOM 白名单、源码与真实节点归属核验、区块边界拼接 |
| server/vendor/parse5-bundle.js | 离线内置 parse5 7.3.0 与 entities 6.0.1（许可证随仓） |
| public/index.html / app.css / app.js | 本地 PM 三栏工作台：项目、画布、规则、任务、快照 |
| public/preview.html / preview.css / preview.js | 隔离 iframe 与声明式运行时桥接 |
| templates/exchange-skill.md | 交换区技能只读初始化模板 |
| templates/tokens.css | 官方 B/C 端色板、布局、表单、表格与安全区规范 |
| templates/proto-runtime.js | 同源字段、角色、状态与声明式交互运行时 |
| templates/offline-shell.html | 单文档原型查看器，内存切页与角色／状态选择 |
| seeds/demo-aftersales/ | 体外售后申请填写、信息核对双页初始模板 |
| test/verify-stage1.test.js | 第一阶段隔离测试与回归验收 |
| test/verify-stage2.test.js | 第二阶段样式、规则、双导出、快照恢复和冷启动回归 |
| test/verify-stage3.test.js | 四类任务、双通道幂等、结构门禁、旧任务冲突及提交恢复测试 |
| test/verify-stage4.test.js | M4 HTTP 路由逻辑、初始化、同源写回、冷启动、自动监听与事件通知验收 |
| test/verify-v01.test.js | M5 聚合八项硬指标全链路验收、CLI 导出门禁回归与无 node_modules 副本验证 |

种子中的联系电话初始为非必填，财务核查角色初始可提交，以便后续验收“一次修改、跨页同源更新”。两页已使用相同的字段 ID，核对页采用 `data-field-mode="display"`，按钮关联 `data-action`；样式及交互现由 M2 的通用运行时实现。已存在的正式项目不会因种子升级而被覆盖。

## 存储层约定

- `ProjectStore.open({ storeDir, exchangeDir })`：初始化并打开当前存储实例。
- `createProject({ id, title, viewport, rawRequirement })` / `seedDemo()`：新建空项目或复制种子。
- `getProject(id)` 返回 `{ project, pages }`，允许项目在已声明页面尚未生成 HTML 时保持草案形态。
- `updateField(id, fieldId, patch)` / `updateAction(id, actionId, patch)`：修改同源规则；角色权限按角色键合并，其他角色不被覆盖。
- `editCopy(id, pageId, copyId, text)`：只修改唯一 `data-copy-id` 纯文本叶节点的内部文本，其余源文件字节不变；目标重复、缺失或带子元素时拒绝。
- `mutateProject(id, reason, mutator)`：在同一事务中修改候选 project.json 与 HTML 源码集合；通过数据校验后才创建变更前快照并提交，未发生变更则不新增快照。
- `listSnapshots(id)` / `createSnapshot(id, reason)` / `restoreSnapshot(id, snapshotId)`：管理成对快照；对目标快照校验完整性，恢复时先保留当前版，再恢复全部页面及需求规则。

业务元数据发生变化时存储层增加 `specRevision`；纯 HTML 文案编辑不增加草案版本。恢复快照会将项目内容及其版本号按快照恢复，M3 通过独立恢复世代使恢复前的待处理任务失效，不改变快照中的 project.json 与 PRD。

HTML 页面写入接口是可信本地存储接口，不是外部 AI 回包校验入口。外部 AI 回包必须经过 M3 的 TaskBroker 与 HTML5 门禁；第一阶段的本地文案编辑仅适用于符合约定的纯文本叶节点。成对写入在单一存储实例中串行处理，并在普通 I/O 异常时回退；M3 的提交意图可恢复两种已知任务回执中断窗口，但暂未实现跨进程写锁或文件对切换中途的整套事务日志恢复。

## 运行时与页面契约（M2）

工作台后续可直接复用 `ProtoRuntime.createRuntime({ root, project, templates, ... })`。
运行时支持 `setPage`、`setRole`、`setState`、`updateProject`、`getState`，提供 `onChange`、`onMessage`、`onAction`、`onOverflow` 回调。

| 声明式标记 | 功能 |
| --- | --- |
| `data-field="字段ID"` | 绑定同源字段，推荐字段行容器内包含 label 和 input/select/textarea |
| `data-field-mode="display"` | 核对展示态；`data-field-value` 展示共享草稿 |
| `data-field-label` 或官方 label 类 | 从规则同步字段名称，红星／必填核验标签由运行时生成 |
| `data-action="动作ID"` | 关联动作权限及名称 |
| `data-action-label` | 自定义按钮内的文字节点，用于保留按钮图标结构 |
| `data-submit-form` | 先校验当前可编辑字段；必须同时绑定声明的动作 |
| `data-write-action` | 写操作，锁定态禁止执行；必须绑定声明的动作 |
| `data-goto-page="页面ID"` | 同一文档内页面导航，保留内存试填 |
| `data-open-modal="弹窗ID"` / `data-close-modal="弹窗ID"` | 声明式打开／关闭当前页 dialog 或 data-modal 容器 |
| `data-set-state="状态ID"` | 动作成功后切换状态，必须绑定声明动作；默认当前页 |
| `data-set-state-scope="project"` | 将状态应用到所有声明了同名状态的页面 |
| `data-show-states` / `data-hide-states` | 逗号或空格分隔的页面状态显隐 |

页面状态 `locked: true` 或 `submitted_locked` 优先于角色权限。未明确授予的字段／动作权限默认隐藏；锁定状态仍保留隐藏权限并阻断写操作。核对页的必填展示态对拥有编辑权限的角色使用共享草稿校验；只读或隐藏字段不拦截提交。原型只进行 **内存态演示**，无真实业务提交。

格式校验支持 `phone-cn`（兼容“手机号”“11位手机号”）、`email`（邮箱）、`number`（数字）、`integer`（整数），以及结构化 `{type:"length"|"minLength"|"maxLength",value:n}`、`{type:"range",min:n,max:n}`。自由文本规则不被当作可执行代码；未配置的格式会给出明确提示。空值由 required 规则判定。默认不支持上传真实附件，原型中不要填写敏感或真实患者数据。

## M2 验收记录

- Node.js v24.12.0，`npm test`：M1 8 项 + M2 9 项，17 项全部通过。
- 生成并验证 `../M2-验收演示/` 中的 index.html、PRD.md、demo-aftersales.zip（使用独立临时项目库，联系电话必填、财务核查提交隐藏，需求版本 1；不修改正式库或种子默认规则）。
- Chrome 以 file:// 加载离线文件，模拟 Offline，16 个售后交互检查通过；含红星、44px/16px 规范、异常提示、跨页回显、回填、角色、状态及溢出检测。
- 独立的 B 端物料登记运行时 8 个浏览器检查通过：桌面表格、弹窗、通用整数校验、跨页数据、只读动作、自定义状态、动态规则更新。
- 重新加载文件时无控制台报错；网络记录仅有本地 file:// 文档，无外部请求；ZIP 通过系统 unzip 完整性检查。
- 此处为 M2 历史验收记录。M5 仍需按计划进行 Safari / Chrome 真实断网双击全链路验收。

## AI 任务协议与门禁（M3）

TaskBroker 以本地正式库中 `.tasks/TASK-xxx.json` 为唯一可信任务台账；交换区只包含发出的任务包及客户端回包，不包含正式项目或门禁源码。

| 类型 | 版本锚点 | 回包处理 |
| --- | --- | --- |
| init-draft | specRevision | 暂存结构化草案；PM 明确 approveDraft 才立项 |
| blind-review | draftRevision（另在私有台账保留正式版本与草案指纹） | 严格仅发原始需求、确认约束、待审草案；暂存逐条意见，过期标注 staleWarning |
| create-page | pageId、pageExists=false、pageRulesHash | 页面尚不存在且绑定规则一致，真实 HTML5 校验通过后写回 |
| replace-block | pageId、blockId、blockHash、pageRulesHash | 目标区块、关联规则与恢复世代均未变化，且非目标 DOM 结构不变，才局部写回 |

每个回包必须带原样 `taskId`、`baseVersion`、`payload`。可接受完整 JSON、Markdown 围栏和带普通说明文字的唯一回包；多份不同回包、缺项、越界属性或错误目标直接给出明确错误。

任务状态：pending → applied / rejected / conflict。rejected 可修正回包并重投同一任务；conflict 需要查看差异后重新发任务。applied 永久幂等忽略重复回包（包括服务重启），不会产生第二次变更或快照。草案／盲审的 applied 仅表示暂存成功，未修改正式需求。正式页面任务提交前保存固定快照 ID 与提交意图，可在写回完成但回执未落盘，或快照已生成但正式写回尚未开始时安全恢复。

### M4 接入接口

```js
import { ProjectStore } from './server/project-store.js';
import { TaskBroker } from './server/task-broker.js';
const store = await ProjectStore.open();
const broker = await TaskBroker.open(store);
// 创建任务单（替换区块示例）
const task = await broker.createTask('demo-aftersales', 'replace-block', {
  pageId: 'page-apply-fill',
  blockId: 'block-contact',
  instruction: '调整联系电话下方的说明'
});
// 任选一种发出任务的方式
const clipboardText = await broker.getClipboardTask(task.taskId);
await broker.publishTask(task.taskId); // 写入 inbox/TASK-xxx.json
// 两种提交入口走同一处理器
// await broker.applyClipboard(task.taskId, rawResponseText);
// await broker.applyResultFile(task.taskId + '.result.json');
```

- `getTask(taskId)`、`listTasks(projectId)`：本地 PM 查询台账、状态及冲突差异；不要将私有台账整个发给客户端。
- `createTask(projectId,'init-draft')`：要求空项目已有原始需求。
- `approveDraft(taskId,{draftSpec?,confirmedConstraints?})`：明确确认全部草案或经过 PM 编辑的完整草案。
- `createTask(projectId,'blind-review',{draftTaskId?})`：默认审阅最新有效草案或正式需求；可指定待审草案。
- `adoptReviewIssue(taskId,issueId,{confirmedConstraint,expectedSpecRevision,patch?,allowStale?})`：逐条人工采纳并补全结构化规则；patch 仅支持完整业务集合 roles/pages/fields/actions/openQuestions 的显式替换，过期需人工确认；未立项不得直接采纳。
- `dismissReviewIssue(taskId,issueId)`：忽略待确认意见，不修改正式需求。
- `createTask(projectId,'create-page',{pageId,instruction?})`：页面应已声明、尚未生成。

### HTML 双门禁

候选源码使用官方 tokens.css 类名、白名单 HTML 标签/属性及声明式交互约定。每个业务区块须有成对注释 `<!-- @block:start id="..." -->`、`<!-- @block:end id="..." -->` 和唯一对应的 `data-block` 根节点。允许布局父容器与浏览器标准隐式 tbody/colgroup；拒绝缺少明确闭合、节点逃逸、无标记业务内容、嵌套／重复区块、未授权 URL、事件属性、内联样式、未声明字段动作和未知官方类名。本阶段不自动清理候选源码，违规明确退回，避免悄悄改变视觉或业务语义。HTML 采用 parse5 真实 DOM 解析，最终写回原始字符串切片而非整页重新序列化。

旧版可信本地页面如果未按区块注释或官方类名约定编写，需先整理为合规源码才能发起局部改块任务。程序仅模拟原型，不是用于真实业务系统的权限沙箱。

### M3 验收记录

- Node.js v24.12.0，M1 8 项 + M2 9 项 + M3 20 项 = 37 项全部通过。
- parse5 7.3.0 / entities 6.0.1 随仓单文件 ESM；在不含 node_modules 和 .vendor-build 的独立程序副本中实测通过全部 37 项测试；本地构建依赖只用于维护 vendor。
- 从零新建通用 B 端项目，走通起草、盲审暂存、PM 明确确认、页面生成和离线导出。
- 验证关联规则、目标区块、已生成页面、旧草案及恢复世代的冲突检查；无关区块/页面变更可继续局部合并。
- 验证双入口并发和重启幂等、固定快照复用、两种提交回执中断恢复路径。
- 拒绝违规标签、外链、事件属性、DOM 隐式闭合与表格节点不合法重组，拒绝时正式库及快照数量不变。

M3 为上述历史验收记录。M4 已接通这些能力。

## M4 日常操作

1. **创建需求**：导航栏「新建」录入项目名称、默认视口和原始需求。点左侧「需求起草」生成任务。
2. **客户端交接**：在右侧 AI 任务点「复制任务」，粘贴到任意文本 AI 客户端，返回后粘贴完整回包并点「校验并提交」。也可点「写入收发箱」：在外部客户端只打开工作台显示的 exchange 文件夹，根据内置技能返回 outbox 中的 result.json，工作台自动收包。
3. **确认草案**：勾选角色、页面、字段、动作与待确认问题，补充已确认约束，点「确认选中草案」。盲审可跳过；已返回的盲审意见可以逐条确认和选择同步字段/动作规则，或忽略。
4. **生成页面**：左侧选择待生成页，点「生成页面任务」，按照同样交接方式回包。门禁通过后画布自动刷新。
5. **评审与局部修改**：画布「编辑」模式点选区块或可编辑文案，右侧可直接保存纯文本或创建局部修改任务。字段必填与当前角色权限在规则检查器里修改，自动保存并同步各页及 PRD。切换「预览」可试填、切页、切换角色与状态，试填仅在画布内存中保留。
6. **版本与交付**：快照页可手动备份、恢复指定版本；恢复前保存当前版。相同修改要求连续失败时可保留现版、查看快照或登记偏差，绝不自动回滚。顶部 PRD / 导出交付包直接下载同源需求文档与单文档离线 ZIP。

## M4 验收记录

- Node.js v24.12.0：M1 8 项 + M2 9 项 + M3 20 项 + M4 7 项 = **44 项全部通过**。集成测试使用独立临时库，覆盖冷启动全流程、规则／文案变更、快照恢复、重复收包、监听与事件分发；不写入用户正式库。
- 用户本机已启动实际 HTTP 服务，Chrome 真实浏览器访问 http://127.0.0.1:4317/ 并连接 SSE。
- 浏览器验证实际 375 × 812 隔离画布、自适应缩放、填写→核对→返回保留测试值、页面导航同步、编辑模式选中区块和精确文案、财务核查角色只读展示与同源权限面板。
- 当前方案不自动调用任何外部 AI。Antigravity/WorkBuddy 真机交接、完整实际断网双击与最终验收留在 M5；M4 的写入操作已使用隔离测试库完整验证。
- 本地运行需保持终端开启。同一存储区仅启动一个服务实例；如使用不同端口同时运行，需分别配置独立 PROTO_STORE_DIR、PROTO_EXCHANGE_DIR。

## M5 验收记录（自动化收口）

- 新增 `test/verify-v01.test.js`（10 项），联合 M1–M4 共 **54 项自动化测试全部通过**；在不包含 `node_modules` 与 `.vendor-build` 的独立干净副本中同步通过全部 **54 项测试**。
- 修复 2 处走查缺陷：① `server/cli.js` 执行 `npm run export` 时补齐 `analyzePage` HTML5 门禁校验，与 HTTP 导出一致；② `public/app.js` 切换项目时重置 `frameProject = null`，避免经由空项目切回原项目时画布状态不同步。
- 已使用隔离测试库导出最新样例至 `../M5-验收交付样例/`（联系电话必填、财务核查隐藏提交，通过 `unzip -t` 与零外链/零存储 API 扫描），详细逐项结论见 `../05-PM原型工作台-v0.1最终验收记录.md`。
- 待用户本机真机复核项：实际断网且关闭服务下的 Chrome/Safari 双击 `file://` 交互验证；Antigravity 仅打开 `exchange` 目录的真机文件交接闭环；P1（同事 WorkBuddy 真机验证与真实试点效率对照）；P2（Claude Code 网页直连）。

## 开发进度

- [x] M1：三区隔离骨架、外置项目库、成对快照、精确文案编辑、售后双页种子
- [x] M2：官方样式、同源交互运行时、离线 ZIP / PRD 双导出
- [x] M3：四类任务协议、内置 HTML5 门禁、版本冲突及幂等入库
- [x] M4：本地服务、三栏可视化工作台与 exchange 技能
- [x] M5（自动化收口与缺陷修复）：54/54 回归通过、无依赖副本验证与交付样例导出（真机断网双击与客户端实测待用户本机确认）
