---
name: pm-proto
description: 在 WorkBuddy、Antigravity 或 Claude Code 中一句话生成并受控修改 B/C 端活原型与同源 PRD。按五级最小影响面边界强制经内置 HTML5 门禁写回，避免“改A崩B”，支持精准删块、本地工作台实时查看 PRD 与断网双击交付。当用户说“用原型技能做个原型”、“画个B端/C端原型”、“改一下这个区块”、“去掉这个模块”或“导出离线原型和PRD”时使用。
---

# PM 活原型与同源需求技能（v0.2 · 适配 WorkBuddy / Antigravity / Claude Code）

你使用本技能帮产品经理直接完成 **需求结构化 → 过 HTML5 门禁生成活原型 → 五级最小影响面受控修改 → 导出断网离线交付包与同源 PRD**。

## 引擎路径定位

优先直接调用一键安装器注册的全局命令（无需关心仓库解压位置）：

```sh
~/.pm-proto-workbench/bin/pm-proto <子命令> ...
```

若本机未运行一键安装器，则调用仓库内脚本 `pm-proto-agent/server/cli.js`（默认在当前工作区的 `PM原型工作台方案/pm-proto-agent/server/cli.js`，下文统一简写为 `<CLI>`，调用形式为 `node "<CLI>" <子命令> ...` 或直接 `~/.pm-proto-workbench/bin/pm-proto <子命令> ...`）：

```sh
node "<CLI>" <子命令> ...
```

---

## 一、 核心红线（违反即视为失职）

1. **必须走 `<CLI>` 门禁**：所有写入、修改、删块必须经 `<CLI>` 执行，严禁直接编辑正式存储目录内的 HTML 或 `project.json`。若 `<CLI>` 报门禁错误，按错误码自我修正重试，直到返回 `"ok": true`。
2. **先 `inspect` 再动手**：执行任何既有项目修改（L1–L4）前，必须先运行 `node "<CLI>" inspect <projectId> [pageId]` 核实最新 `specRevision`、真实 `blockId` 列表及已声明字段/动作 ID，严禁凭记忆猜 ID。
3. **严禁脑补未声明控件**：不擅自加顶部 KPI 统计卡、导出按钮、搜索栏、开关或未提及的角色；业务口径不明确时一律写入 `openQuestions` 交由 PM 拍板，不擅自做决定。
4. **临时文件用完即清**：中间 `spec.json` / `page.html` / `block.html` 统一写入系统临时目录（如 `/tmp/`），写回成功后立即删除，绝不在用户业务文件夹残留临时碎片。

---

## 二、 五级最小影响面修改边界（严禁越级重画整页）

接到用户的修改需求时，必须先判定所属级别，**能用低级别命令完成绝不动用高级别重写**：

| 级别 | 典型需求 | 唯一允许的 CLI 动作 | 约束说明 |
| :---: | :--- | :--- | :--- |
| **L1 · 改规则** | 改字段必填/选填、改格式校验、改错误提示、调角色权限（`editable`/`readonly`/`hidden`） | `update-field` / `update-action` | **严禁碰页面 HTML**。一次修改，多页交互与实时 PRD 自动同步。 |
| **L2 · 局部改单块** | 某区块内调整文案、增减字段、改表单栅格或表格列 | 先 `inspect <id> <pageId>` → 若涉新字段先 `apply-spec` → 再 `replace-block <id> <pageId> <blockId> /tmp/block.html` → 若模块/口径/交互变化同步 `apply-prd` | `/tmp/block.html` **仅含单个 `data-block` 根节点**（不带起止注释、不写整页），其余区块字节零变动；同时保持该页 PRD 详述与原型一致。 |
| **L3 · 精准删模块** | “去掉这个模块”“把底部记录卡片删掉” | `remove-block <id> <pageId> <blockId>`（默认同步清理仅该块使用的孤立规则；若刻意保留规则加 `--keep-rules`）→ 同步 `apply-prd` 更新该页 `pageSpecs` | 字节级切除目标区块起止注释与节点，其余区块字节零变动；禁止重绘整页。 |
| **L4 · 单页重排 / 插新块** | 在既有页面新增顶层 `data-block` 或调整多个区块顺序 | 先 `inspect <id> <pageId>` 逐字保留未改区块源码 → 组装新页面调 `apply-page` | 不得删改未涉及的既有区块内容。 |
| **L5 · 新建 / 跨页重构** | 从零立项、新增页面、新增角色、调整状态机 | `create` → `apply-spec` → 逐页 `apply-page` | 先固化同源规格再生成页面。 |

> **批量画布批注处理约定**：收到工作台打包的带编号「批量画布批注」时，先按「页面 × 区块」分组：纯规则类批注优先调 `update-field` / `update-action`；**落在同一个 `blockId` 下的多条批注必须合并为一次 `replace-block` 写回**（切勿拆成多次零散替换产生冗余快照）；涉及跨页批注则按页依次落盘后统一按 4 行回执汇报。
>
> **跨客户端双角色接力约定（如 Codex 管架构 + Gemini 画页面）**：若用户指定你仅做**架构与 PRD**，只执行 `create` + `apply-spec` / `apply-prd` 固化角色、状态机、字段权限与 7 章 PRD，不生成 HTML 页面；若用户指定你按既有规格**绘制/修改页面**，先 `inspect <projectId>` 读取契约并严格遵守已声明字段/动作 ID，不擅自修改业务规则（发现缺口记入 `openQuestions`）。

---

## 三、 从零生成新原型标准流程（L5）

### 1. 创建空白项目
```sh
node "<CLI>" create <projectId> "<项目名称>" <desktop|mobile> "<原始需求或@需求文件路径>"
```
- `<projectId>` 仅使用小写字母、数字和短横线（如 `region-transfer`）。

### 2. 写入同源业务规格（`spec.json`）
将需求结构化写入 `/tmp/<projectId>-spec.json`：
- `roles`: `[{ "id": "ops", "name": "大区运营" }, ...]`
- `pages`: `[{ "id": "page-apply", "title": "申请与列表", "viewport": "desktop", "states": [{ "id": "normal", "label": "待审批" }, { "id": "submitted_locked", "label": "已通过锁定", "locked": true }] }]`
- `fields`: `{ "<fieldId>": { "id", "label", "required": true/false, "validation": "" | "11位手机号" | "邮箱" | "整数" | { "type": "minLength", "value": 2 } | { "type": "range", "min": 1, "max": 500 }, "errorMessage", "pages": ["..."], "roleAccess": { "<roleId>": "editable|readonly|hidden" } } }`
- `actions`: `{ "<actionId>": { "id", "label", "rule", "pages": ["..."], "roleAccess": { "<roleId>": "editable|readonly|hidden" } } }`
- `openQuestions`: `[{ "id": "Q-01", "pages": ["..."], "question": "...", "options": ["选项A", "选项B"] }]`
- `confirmedConstraints`: `["已确认的业务约束..."]`
- `prd`（**必写 · 成品级可直接交付的 PRD 文档层**，确保导出即可直接评审与开发，无需二次补写）：
  - `background`: 业务痛点、背景与使用场景（1–2 段清晰中文）
  - `goals`: `["项目目标 1", "项目目标 2"]`
  - `inScope` / `outOfScope`: 本期包含范围 / 本期不做范围
  - `businessFlows`: `[{ "title": "主流程名称", "steps": ["步骤1...", "步骤2..."] }]`
  - `businessRules`: `["计算口径、审批流转或状态规则..."]`
  - `pageSpecs`: `{ "<pageId>": { "purpose": "页面定位", "modules": ["模块及表格列口径说明..."], "interactions": ["交互与跳转说明..."], "edgeCases": ["空态与异常边界..."] } }`
  - `acceptanceCriteria`: `["【场景名】操作与预期结果（QA 验收清单）..."]`

执行写入（单独补充或局部更新 PRD 文档说明时可使用 `node "<CLI>" apply-prd <projectId> /tmp/<projectId>-prd.json`）：
```sh
node "<CLI>" apply-spec <projectId> /tmp/<projectId>-spec.json
```

### 3. 逐页生成合规 HTML 并过门禁
先执行 `node "<CLI>" inspect <projectId>` 核对 `allowedClasses`、`allowedTags`、`declarativeHooks`，再逐页写 HTML 片段并提交：
```sh
node "<CLI>" apply-page <projectId> <pageId> /tmp/<pageId>.html
```

**页面 HTML 硬门禁要求（违反会被 `parse5` 打回）**：
- 仅写页面片段（禁止 `<!doctype>`、`<html>`、`<body>`），严禁 `<script>`、`<style>`、`<iframe>`、内联 `style="..."`、`on*` 事件属性与外链 `http(s)://`。
- 每个顶层业务模块必须使用成对注释包裹，且内部有且仅有一个同 ID `data-block` 根节点：
  ```html
  <!-- @block:start id="block-form" -->
  <section class="desktop-panel" data-block="block-form">
    ...
  </section>
  <!-- @block:end id="block-form" -->
  ```
- **同源绑定**：输入字段容器挂 `data-field="字段ID"`；只读回显行挂 `data-field="字段ID" data-field-mode="display"` 与 `<span data-field-value>—</span>`；按钮统一 `type="button"` 并挂 `data-action="动作ID"`（配合 `data-submit-form`、`data-write-action`、`data-goto-page`、`data-open-modal`、`data-close-modal`、`data-set-state`、`data-set-state-scope="project"`）。
- **防破版骨架与官方类名**：
  - **B 端（Operate 1440px）**：`block-header`（`desktop-header` 页头+次级导航按钮）+ `block-form`（`desktop-panel` 内嵌 `desktop-grid` / `desktop-grid-3` 表单 + 最多 1 个 `desktop-primary` 主按钮）+ `block-records`（`desktop-panel` 内嵌 `desktop-table`，数字列加 `numeric`，长文本加 `truncate`，状态用 `badge` / `badge-success` / `badge-warning` / `badge-error`）。严禁面板内再套带框卡片。
  - **C 端（Touch 375px）**：`block-header`（`mobile-header`）+ 若干 `mobile-section`（内嵌 `mobile-field` / `mobile-label` / `mobile-input` / `mobile-select` / `mobile-textarea` / `mobile-value` / `mobile-help`）+ `block-actions`（`mobile-actions` + `mobile-primary` / `mobile-secondary`）。
- 可在工作台直接编辑的纯文本叶节点标唯一 `data-copy-id="xxx"`。

### 4. 按需导出离线交付包
当用户明确需要交付物（或完成新建项目首版）时执行：
```sh
node "<CLI>" export <projectId> "<用户可见的输出文件夹路径>"
```

---

## 四、 固定输出回执协议（严禁贴整段 HTML 刷屏）

每次通过 `<CLI>` 完成生成或修改后，只向用户输出以下 **固定 4 行极简回执**（如有导出目录再追加一行路径）：

```markdown
✅ **原型与同源 PRD 已更新**（`<projectId>` · 需求 `v<specRevision>`）
- **变更范围**：<L1–L5 级别 + 受影响的页面 / 区块说明>
- **同源联动**：<新增、变更或自动清理的字段、动作权限与 PRD 同步说明>
- **回滚锚点**：快照 `<snapshotId>`（可在 `http://127.0.0.1:4317/` 切「PRD 文档」实时核对，或在「快照」一键恢复）
```
