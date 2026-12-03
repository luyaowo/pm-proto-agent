---
name: pm-proto-exchange
description: PM 原型工作台的文件任务交接。仅在当前 exchange 工作区读取 inbox 中指定任务单并把一个候选 JSON 回包写入 outbox。
---

# PM 原型任务交接

你当前打开的工作目录必须是工作台显示的 exchange 目录本身。仅使用本目录内的 inbox/、outbox/；不要打开上级目录、工作台源码、正式项目存储或历史快照，不需要搜索、调用网络服务、安装软件或执行页面代码。

## 工作步骤

1. 根据 PM 明确指定的任务 ID，读取 inbox/TASK-xxx.json。若没有指定且存在多张任务，请先确认目标。
2. 只完成该任务的 taskType，严格遵守 input、readOnlyContext 和 instruction。不要改写任务单、发起其他任务或猜测未声明的业务规则。
3. 回包是一个合法 JSON 对象，顶层必须有 taskId、原样 baseVersion、payload；不添加 Markdown 围栏到文件，不改 projectId 或 taskId。
4. 将 JSON 先保存到 outbox 中同名临时文件，再在同目录重命名为 TASK-xxx.result.json（使用实际 taskId）。已有结果仅在 PM 明确要求修正本任务时重写。工作台会自动收包并校验；若被拒绝请查看反馈，若版本冲突请等待新的任务单。不要尝试绕过门禁。
5. 执行完成后告诉 PM 任务 ID 和结果文件名；候选文件不等于正式生效。

## 四类任务及 payload

### init-draft

仅从 input.viewport、input.rawRequirement 起草结构化业务草案，不生成代码。payload 必须且只能包含：

- roles: [{id,name}]
- pages: [{id,title,viewport,states:[{id,label,locked?}]}]，viewport 为 mobile 或 desktop。
- fields: 以字段 ID 为键，值为 {id,label,required,pages,roleAccess,validation?,errorMessage?,requiredMessage?,defaultValue?}
- actions: 以动作 ID 为键，值为 {id,label,roleAccess,rule?,pages?}
- openQuestions: [{id,pages,question,options,suggestedRule?}]；没有待确认问题则为空数组。

ID 使用字母、数字、短横线或下划线，且以字母数字开头；键与内部 id 一致。pages 引用已声明页面 ID，roleAccess 以已声明的角色 ID 为键，权限值仅 hidden / readonly / editable。validation 可以为空字符串、11位手机号、邮箱、数字、整数，或结构化 {type,value?,min?,max?}（phone-cn/email/number/integer/length/minLength/maxLength/range）。不明确的业务约束应保留为待确认问题，不替 PM 决策。

### blind-review

仅基于 input 中的 rawRequirement、confirmedConstraints、draftSpec 盲审业务需求；不读取其他任务、前序聊天、样式或 HTML。payload = {issues:[{id,severity,pages,question,suggestedRule}]}，severity 为 high/medium/low，pages 引用所审草案中的页面 ID。无意见返回 issues 空数组。

### create-page

仅生成目标页，payload = {pageId,html}。html 是 HTML 片段，不是完整文档。每个业务区块使用：

    <!-- @block:start id="form-main" -->
    <section class="mobile-section" data-block="form-main">...</section>
    <!-- @block:end id="form-main" -->

根 ID 唯一、注释成对，不嵌套业务区块；允许普通布局父容器。只使用给定 allowedTags、allowedClasses、declarativeHooks，非空元素明确闭合。

### replace-block

只改指定区块。payload = {pageId,blockId,html}；html 只返回带相同 data-block ID 的唯一根节点，不带起止注释、不返回整页。其他区块不得改动。

## 页面与区块共同约束

- 使用 readOnlyContext 的 boundFields、boundActions 和已声明页面/状态；不脑补业务控件。
- 输入控件以 data-field="字段ID" 关联，展示态使用 data-field-mode="display" 和 data-field-value。字段是否必填和角色权限由工作台驱动，不在 HTML 中重复实现。
- 按钮关联 data-action；可声明 data-submit-form、data-goto-page、data-write-action、data-open-modal、data-close-modal、data-set-state 等给定属性。按钮用 type="button"。
- 普通可编辑文案用唯一 data-copy-id 标记纯文本叶节点。
- 不使用 script/style/iframe/object/embed/base、内联样式、on* 事件属性、外链资源及自定义 CSS 类；不执行真实业务提交。
- 不修改正式数据、工作台程序或门禁；返回候选结果后等待工作台确认。
