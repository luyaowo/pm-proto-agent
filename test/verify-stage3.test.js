import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp, rm, writeFile, readFile, readdir, rename} from 'node:fs/promises';
import {ProjectStore} from '../server/project-store.js';
import {TaskBroker, formatClipboardTask} from '../server/task-broker.js';
import {extractTaskResult, pageRulesHash, digest} from '../server/task-contract.js';
import {analyzePage, replaceBlock, ALLOWED_CLASSES} from '../server/payload-guard.js';
import {parseFragment} from '../server/vendor/parse5-bundle.js';
import {buildDelivery, buildPrd} from '../server/exporter.js';

const DEMO = 'demo-aftersales', FILL = 'page-apply-fill', REVIEW = 'page-apply-review', BLOCK = 'block-contact';
const OLD_HINT = '请填写便于售后人员联系您的号码。';
async function isolated(t, seed = true) {
  const root = await mkdtemp(path.join(os.tmpdir(),'pm-proto-m3-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const opts = {storeDir:path.join(root,'store'),exchangeDir:path.join(root,'exchange')};
  const store = await ProjectStore.open(opts);
  if (seed) await store.seedDemo();
  return {root, opts, store, broker:await TaskBroker.open(store)};
}
const envelope = (task,payload) => ({taskId:task.taskId,baseVersion:task.baseVersion,payload});
const pagePayload = (task,html) => ({pageId:task.baseVersion.pageId,...(task.baseVersion.blockId ? {blockId:task.baseVersion.blockId}:{}),html});
const taskForBlock = (broker,blockId = BLOCK) => broker.createTask(DEMO,'replace-block',{pageId:FILL,blockId,instruction:'修改指定区块中的说明文案'});
const updatedBlock = (task, text = '请核对联系电话。') => task.readOnlyContext.currentBlockHtml.replace(OLD_HINT,text);
const wrapped = (id,inner) => '<!-- @block:start id="'+id+'" -->\n'+inner+'\n<!-- @block:end id="'+id+'" -->';
function draftSpec() {
  return {
    roles:[{id:'clerk',name:'登记员'},{id:'viewer',name:'查看员'}],
    pages:[
      {id:'entry',title:'物料登记',viewport:'desktop',states:[{id:'normal',label:'待填写'},{id:'locked',label:'已确认',locked:true}]},
      {id:'review',title:'信息核对',viewport:'desktop',states:[{id:'normal',label:'待确认'}]}
    ],
    fields:{
      amount:{id:'amount',label:'数量',required:true,validation:{type:'integer'},errorMessage:'请输入整数',pages:['entry','review'],roleAccess:{clerk:'editable',viewer:'readonly'}},
      remark:{id:'remark',label:'备注',required:false,pages:['review'],roleAccess:{clerk:'editable',viewer:'readonly'}}
    },
    actions:{
      next:{id:'next',label:'下一步',pages:['entry'],roleAccess:{clerk:'editable',viewer:'hidden'},rule:'校验当前可编辑字段'},
      confirm:{id:'confirm',label:'确认登记',pages:['review'],roleAccess:{clerk:'editable',viewer:'readonly'},rule:'确认登记内容'}
    },
    openQuestions:[{id:'Q-01',pages:['entry'],question:'数量是否允许为零？',options:['允许','不允许']}]
  };
}
function pageMarkup() {
  return wrapped('form-main','<section class="desktop-panel" data-block="form-main"><div class="desktop-field" data-field="amount"><label>数量</label><input class="desktop-input" type="number"></div><button class="desktop-primary" data-action="next" data-submit-form data-goto-page="review" type="button">下一步</button></section>');
}
async function stageDraft(store,broker,id = 'inventory') {
  await store.createProject({id,title:'物料登记',viewport:'desktop',rawRequirement:'登记物料数量并核对'});
  const task=await broker.createTask(id,'init-draft');
  const result=await broker.applyTaskResult(task.taskId,envelope(task,draftSpec()));
  assert.equal(result.ok,true);
  return {task,result};
}
const issuePayload = {issues:[{id:'BR-01',severity:'high',pages:['entry'],question:'是否明确允许零数量？',suggestedRule:'明确数量下限'}]};

test('M3-01 随仓 parse5 是真实 HTML5 树构建器，且种子通过门禁',async t=>{
  const {store}=await isolated(t);
  const state=await store.getProject(DEMO);
  assert.equal(parseFragment('<table><tr><td>表格</td></tr></table>').childNodes[0].childNodes[0].tagName,'tbody');
  const {blocks}=analyzePage(state.pages[FILL],state.project,FILL);
  assert.deepEqual([...blocks.keys()],['block-heading','block-contact','block-fault','block-submit']);
  assert.ok(ALLOWED_CLASSES.includes('mobile-section'));
  assert.doesNotThrow(()=>analyzePage(state.pages[REVIEW],state.project,REVIEW));
});

test('M3-02 剪贴板强容错提取围栏、寒暄、换行与普通 JSON；多回包拒绝',()=>{
  const value={taskId:'TASK-test',baseVersion:{specRevision:0},payload:{note:'包含 { 大括号 } 与 " 引号'}};
  assert.deepEqual(extractTaskResult(JSON.stringify(value)),value);
  assert.deepEqual(extractTaskResult('你好，结果如下：\n\x60\x60\x60json\n'+JSON.stringify(value,null,2)+'\n\x60\x60\x60\n希望有帮助。'),value);
  assert.deepEqual(extractTaskResult('说明 {普通文字}。\n'+JSON.stringify(value)+'\n结束'),value);
  assert.throws(()=>extractTaskResult(JSON.stringify(value)+'\n'+JSON.stringify({...value,payload:{note:'另一回包'}})),{code:'AMBIGUOUS_RESULT'});
  assert.throws(()=>extractTaskResult('不完整的 JSON'),{code:'INVALID_JSON'});
  assert.throws(()=>extractTaskResult('x'.repeat(2*1024*1024+1)),{code:'RESULT_TOO_LARGE'});
});

test('M3-03 空白项目初稿暂存、明确拍板后才正式生效；支持重复确认',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task,result}=await stageDraft(store,broker);
  assert.deepEqual(task.baseVersion,{specRevision:0});
  assert.deepEqual(Object.keys(task.input),['viewport','rawRequirement']);
  assert.equal(result.snapshotId,null);
  assert.equal(result.draftRevision,1);
  const before=await store.getProject('inventory');
  assert.equal(before.project.specRevision,0);
  assert.equal(before.project.pages.length,0);
  assert.equal((await store.listSnapshots('inventory')).length,0);
  const repeated=await broker.applyTaskResult(task.taskId,'不必重新解析重复回包');
  assert.equal(repeated.alreadyApplied,true);
  const approval=await broker.approveDraft(task.taskId);
  assert.ok(approval.snapshotId);
  assert.equal(approval.specRevision,1);
  assert.equal((await store.getProject('inventory')).project.pages.length,2);
  assert.equal((await broker.approveDraft(task.taskId)).alreadyApproved,true);
  assert.equal((await store.listSnapshots('inventory')).length,1);
});

test('M3-04 初稿过期拒绝、缺项和越界属性清晰反馈、修正后可重投',async t=>{
  const {store,broker}=await isolated(t,false);
  await store.createProject({id:'empty',title:'空项目',rawRequirement:'登记信息'});
  const stale=await broker.createTask('empty','init-draft');
  await store.updateProject('empty',{rawRequirement:'已更改的原始需求'});
  const conflict=await broker.applyTaskResult(stale.taskId,envelope(stale,draftSpec()));
  assert.equal(conflict.status,409);
  assert.equal(conflict.code,'STALE_SPEC_REVISION');
  const fresh=await broker.createTask('empty','init-draft');
  const missing=await broker.applyTaskResult(fresh.taskId,{taskId:fresh.taskId,payload:draftSpec()});
  assert.equal(missing.code,'MISSING_PROPERTY');
  assert.equal(missing.taskStatus,'rejected');
  const invalid=await broker.applyTaskResult(fresh.taskId,envelope(fresh,{...draftSpec(),html:'不属于业务草案'}));
  assert.equal(invalid.code,'UNEXPECTED_PROPERTY');
  const ok=await broker.applyTaskResult(fresh.taskId,envelope(fresh,draftSpec()));
  assert.equal(ok.ok,true);
  assert.equal((await store.listSnapshots('empty')).length,1,'只有手动需求修改生成快照');
});

test('M3-05 盲审只含三项业务输入，当前意见暂存；PM 逐条补规则采纳',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);
  const task=await broker.createTask('inventory','blind-review');
  assert.deepEqual(Object.keys(task.input),['rawRequirement','confirmedConstraints','draftSpec']);
  assert.equal(task.baseVersion.draftRevision,1);
  assert.ok(!Object.hasOwn(task,'readOnlyContext'));
  assert.doesNotMatch(formatClipboardTask(task),/allowedClasses|currentBlockHtml|declarativeHooks/);
  const result=await broker.applyTaskResult(task.taskId,envelope(task,issuePayload));
  assert.equal(result.issues[0].staleWarning,false);
  assert.equal(result.issues[0].status,'pending');
  assert.equal((await store.getProject('inventory')).project.pages.length,0);
  await assert.rejects(broker.adoptReviewIssue(task.taskId,'BR-01',{confirmedConstraint:'不允许零数量',expectedSpecRevision:0}),{code:'DRAFT_NOT_CONFIRMED'});
  await broker.approveDraft(init.taskId);
  const state=await store.getProject('inventory');
  const revised=structuredClone(state.project.fields);
  revised.amount.validation={type:'range',min:1};
  const adopted=await broker.adoptReviewIssue(task.taskId,'BR-01',{
    confirmedConstraint:'数量至少为1',expectedSpecRevision:1,patch:{fields:revised}
  });
  assert.equal(adopted.ok,true);
  assert.equal(adopted.specRevision,2);
  const after=await store.getProject('inventory');
  assert.deepEqual(after.project.fields.amount.validation,{type:'range',min:1});
  assert.ok(after.project.confirmedConstraints.includes('数量至少为1'));
  assert.equal((await broker.adoptReviewIssue(task.taskId,'BR-01',{})).alreadyAdopted,true);
  assert.equal((await store.listSnapshots('inventory')).length,2);
});

test('M3-06 盲审回包过期标记 staleWarning，只有人工重新确认才能采纳',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);
  const task=await broker.createTask('inventory','blind-review');
  await broker.approveDraft(init.taskId);
  await store.updateField('inventory','amount',{required:false});
  const result=await broker.applyTaskResult(task.taskId,envelope(task,issuePayload));
  assert.equal(result.issues[0].staleWarning,true);
  assert.equal((await store.getProject('inventory')).project.confirmedConstraints.length,0);
  await assert.rejects(broker.adoptReviewIssue(task.taskId,'BR-01',{confirmedConstraint:'明确数量限制',expectedSpecRevision:2}),{code:'STALE_REVIEW_REQUIRES_CONFIRMATION'});
  const adopted=await broker.adoptReviewIssue(task.taskId,'BR-01',{confirmedConstraint:'明确数量限制',expectedSpecRevision:2,allowStale:true});
  assert.equal(adopted.ok,true);
});

test('M3-07 从空项目经起草确认、create-page 合法生效、离线导出',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);
  await broker.approveDraft(init.taskId);
  const task=await broker.createTask('inventory','create-page',{pageId:'entry'});
  assert.equal(task.baseVersion.pageExists,false);
  assert.match(task.baseVersion.pageRulesHash,/^sha256:/);
  assert.ok(task.readOnlyContext.allowedClasses.includes('desktop-panel'));
  assert.deepEqual(Object.keys(task.readOnlyContext.boundFields),['amount']);
  assert.ok(!Object.hasOwn(task.readOnlyContext,'currentBlockHtml'));
  const r=await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,pageMarkup())));
  assert.equal(r.ok,true);assert.equal(r.changed,true);
  assert.equal((await store.getProject('inventory')).project.specRevision,1);
  const output=await buildDelivery(await store.getProject('inventory'));
  assert.match(output.html,/data-page-tpl="entry"/);assert.match(output.prd,/物料登记/);
  assert.ok(output.zip.length>0);
  assert.equal((await store.listSnapshots('inventory')).length,2);
});

test('M3-08 create-page 基准规则变化或同名页面先生成，均冲突不覆盖',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);await broker.approveDraft(init.taskId);
  const stale=await broker.createTask('inventory','create-page',{pageId:'entry'});
  await store.updateField('inventory','amount',{required:false});
  const r=await broker.applyTaskResult(stale.taskId,envelope(stale,pagePayload(stale,pageMarkup())));
  assert.equal(r.code,'PAGE_OR_RULES_CHANGED');assert.equal(r.status,409);
  assert.deepEqual((await store.getProject('inventory')).pages,{});
  const first=await broker.createTask('inventory','create-page',{pageId:'entry'});
  const second=await broker.createTask('inventory','create-page',{pageId:'entry'});
  assert.equal((await broker.applyTaskResult(first.taskId,envelope(first,pagePayload(first,pageMarkup())))).ok,true);
  const collision=await broker.applyTaskResult(second.taskId,envelope(second,pagePayload(second,pageMarkup())));
  assert.equal(collision.code,'PAGE_OR_RULES_CHANGED');
  assert.equal(collision.details.current.pageExists,true);
});

test('M3-09 replace-block 精确源码切片，其他区块和页面字节不变',async t=>{
  const {store,broker}=await isolated(t);
  const before=await store.getProject(DEMO);
  const task=await taskForBlock(broker);
  const candidate=updatedBlock(task);
  const result=await broker.applyClipboard(task.taskId,'结果：\n\x60\x60\x60json\n'+JSON.stringify(envelope(task,pagePayload(task,candidate)))+'\n\x60\x60\x60');
  assert.equal(result.ok,true);
  const after=await store.getProject(DEMO);
  assert.equal(after.pages[FILL],before.pages[FILL].replace(OLD_HINT,'请核对联系电话。'));
  assert.equal(after.pages[REVIEW],before.pages[REVIEW]);
  assert.deepEqual(after.project,before.project);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
});

test('M3-10 HTML 门禁拒绝禁用标签、外部资源、事件属性和无声明引用，正式文件零污染',async t=>{
  const {store,broker}=await isolated(t);
  const before=await store.getProject(DEMO);
  const task=await taskForBlock(broker);
  const candidate = inner => '<section class="mobile-section" data-block="block-contact">'+inner+'</section>';
  const invalid=[
    [candidate('<script></script>'),'HTML_FORBIDDEN_TAG'],
    [candidate('<style></style>'),'HTML_FORBIDDEN_TAG'],
    [candidate('<iframe></iframe>'),'HTML_FORBIDDEN_TAG'],
    [candidate('<img src="https://example.com/image.png" alt="示例">'),'HTML_EXTERNAL_URL'],
    [candidate('<p onclick="">普通文案</p>'),'HTML_FORBIDDEN_ATTR'],
    [candidate('<p style="color:red">普通文案</p>'),'HTML_FORBIDDEN_ATTR'],
    [candidate('<div data-field="unknown">未知字段</div>'),'HTML_UNKNOWN_FIELD'],
    [candidate('<button data-action="unknown" type="button">未知动作</button>'),'HTML_UNKNOWN_ACTION'],
    [candidate('<div class="unknown-class">自定义类</div>'),'HTML_UNKNOWN_CLASS']
  ];
  for (const [html,code] of invalid) {
    const r=await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,html)));
    assert.equal(r.code,code,r.message);assert.equal(r.taskStatus,'rejected');
    assert.deepEqual(await store.getProject(DEMO),before);
    assert.equal((await store.listSnapshots(DEMO)).length,0);
  }
  assert.equal((await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,updatedBlock(task))))).ok,true);
});

test('M3-11 真实 DOM 检测表格重组、p 隐式闭合、重复区块；合法隐式 tbody 保留',async t=>{
  const {store,broker}=await isolated(t);
  const before=await store.getProject(DEMO);
  const task=await taskForBlock(broker);
  const failures=[
    '<section data-block="block-contact"><table><div>非法表格子节点</div><tr><td>数据</td></tr></table></section>',
    '<p data-block="block-contact">说明<div>子元素</div></p>',
    '<section data-block="block-contact"><div data-block="extra">额外块</div></section>',
    '<section data-block="block-contact">一</section><section data-block="another">二</section>'
  ];
  for(const html of failures){
    const result=await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,html)));
    assert.equal(result.ok,false,result.message);
    assert.deepEqual(await store.getProject(DEMO),before);
  }
  const legitimate='<section class="mobile-section" data-block="block-contact"><table><tr><td>合法表格</td></tr></table></section>';
  assert.equal((await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,legitimate)))).ok,true);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
});

test('M3-12 双指纹：关联规则或目标块改变则冲突，其他区块改动允许合并',async t=>{
  const {store,broker}=await isolated(t);
  const stale=await taskForBlock(broker);
  await store.updateField(DEMO,'contact_phone',{required:true});
  const r=await broker.applyTaskResult(stale.taskId,envelope(stale,pagePayload(stale,updatedBlock(stale))));
  assert.equal(r.code,'BLOCK_OR_RULES_CONFLICT');
  assert.equal(r.details.changed.block,false);assert.equal(r.details.changed.rules,true);
  assert.equal(r.details.rulesBefore.boundFields.contact_phone.required,false);
  assert.equal(r.details.rulesAfter.boundFields.contact_phone.required,true);
  const blockStale=await taskForBlock(broker);
  await store.editCopy(DEMO,FILL,'phone-hint','PM 手动调整。');
  const b=await broker.applyTaskResult(blockStale.taskId,envelope(blockStale,pagePayload(blockStale,updatedBlock(blockStale))));
  assert.equal(b.code,'BLOCK_OR_RULES_CONFLICT');assert.equal(b.details.changed.block,true);
  assert.equal(b.details.changed.rules,false);
  const fresh=await taskForBlock(broker);
  await store.editCopy(DEMO,FILL,'fill-intro','其他区块修改。');
  const ok=await broker.applyTaskResult(fresh.taskId,envelope(fresh,pagePayload(fresh,fresh.readOnlyContext.currentBlockHtml.replace('PM 手动调整。','AI 新文案。'))));
  assert.equal(ok.ok,true);
  const html=await store.getPage(DEMO,FILL);
  assert.ok(html.includes('其他区块修改。'));assert.ok(html.includes('AI 新文案。'));
});

test('M3-13 剪贴板/outbox 同时投递只写一次；重启后仍幂等',async t=>{
  const {store,broker,opts}=await isolated(t);
  const task=await taskForBlock(broker);
  const pub=await broker.publishTask(task.taskId);
  const pubAgain=await broker.publishTask(task.taskId);
  assert.equal(pub.filePath,pubAgain.filePath);
  assert.deepEqual(JSON.parse(await readFile(pub.filePath,'utf8')),task);
  const raw=JSON.stringify(envelope(task,pagePayload(task,updatedBlock(task))));
  const filename=task.taskId+'.result.json';
  await writeFile(path.join(store.config.outboxDir,filename),raw);
  const outcomes=await Promise.all([broker.applyClipboard(task.taskId,raw),broker.applyResultFile(filename)]);
  assert.ok(outcomes.every(r=>r.ok));
  assert.equal(outcomes.filter(r=>r.alreadyApplied).length,1);
  assert.equal(outcomes[0].snapshotId,outcomes[1].snapshotId);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
  const reopened=await TaskBroker.open(await ProjectStore.open(opts));
  const repeated=await reopened.applyResultFile(filename);
  assert.equal(repeated.alreadyApplied,true);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
  assert.deepEqual(await readdir(store.config.exchangeDir),['inbox','outbox']);
  assert.equal((await reopened.applyResultFile('../other')).code,'INVALID_RESULT_FILENAME');
});

test('M3-14 恢复快照保留精确业务版本，但旧待处理任务失效',async t=>{
  const {store,broker}=await isolated(t);
  const before=await store.getProject(DEMO);
  const task=await taskForBlock(broker);
  const change=await store.updateField(DEMO,'contact_phone',{required:true});
  await store.restoreSnapshot(DEMO,change.snapshotId);
  assert.deepEqual(await store.getProject(DEMO),before);
  const result=await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,updatedBlock(task))));
  assert.equal(result.code,'BLOCK_OR_RULES_CONFLICT');
  assert.equal(result.details.restored,true);
  assert.equal(result.details.current.blockHash,task.baseVersion.blockHash);
  assert.equal(result.details.current.pageRulesHash,task.baseVersion.pageRulesHash);
  assert.equal(buildPrd(await store.getProject(DEMO)),buildPrd(before));
});

test('M3-15 分级规则指纹稳定：无关页面规则不影响目标页',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);await broker.approveDraft(init.taskId);
  const task=await broker.createTask('inventory','create-page',{pageId:'entry'});
  await store.updateField('inventory','remark',{required:true}); // 仅 review 页关联
  assert.equal(pageRulesHash((await store.getProject('inventory')).project,'entry'),task.baseVersion.pageRulesHash);
  const r=await broker.applyTaskResult(task.taskId,envelope(task,pagePayload(task,pageMarkup())));
  assert.equal(r.ok,true);
});

test('M3-16 回包任务编号、版本和目标不匹配均拒绝；没有快照',async t=>{
  const {store,broker}=await isolated(t);
  const task=await taskForBlock(broker);
  const base=envelope(task,pagePayload(task,updatedBlock(task)));
  for (const [reply,code] of [
    [{...base,taskId:'TASK-other'},'TASK_ID_MISMATCH'],
    [{...base,baseVersion:{...base.baseVersion,blockHash:'sha256:other'}},'BASE_VERSION_MISMATCH'],
    [{...base,payload:{...base.payload,blockId:'block-fault'}},'TARGET_MISMATCH']
  ]) {
    const r=await broker.applyTaskResult(task.taskId,reply);assert.equal(r.code,code);
  }
  assert.equal((await store.listSnapshots(DEMO)).length,0);
});

test('M3-17 提交意图恢复：正式写回已完成但回执未更新时，不产生第二次变更或快照',async t=>{
  const {store,broker,opts}=await isolated(t);
  const before=await store.getProject(DEMO),task=await taskForBlock(broker);
  const payload=pagePayload(task,updatedBlock(task));
  const r=await broker.applyTaskResult(task.taskId,envelope(task,payload));
  const after=await store.getProject(DEMO);
  // 模拟进程在正式写回后、完成态台账落盘前中断（仅独立测试库）。
  const record=await broker.getTask(task.taskId);
  record.status='pending';delete record.appliedAt;
  record.commitIntent={beforeHash:digest(before),afterHash:digest(after),restoreEpoch:'initial',snapshotId:r.snapshotId,resultDigest:digest(payload)};
  await writeFile(path.join(store.config.storeDir,'.tasks',task.taskId+'.json'),JSON.stringify(record));
  const reopened=await TaskBroker.open(await ProjectStore.open(opts));
  const recovered=await reopened.applyTaskResult(task.taskId,envelope(task,payload));
  assert.equal(recovered.alreadyApplied,true);
  assert.equal(recovered.snapshotId,r.snapshotId);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
  assert.deepEqual(await store.getProject(DEMO),after);
});

test('M3-18 正式提交尚未完成但固定快照已产生时，重试复用快照',async t=>{
  const {store,broker}=await isolated(t);
  const before=await store.getProject(DEMO),task=await taskForBlock(broker);
  const payload=pagePayload(task,updatedBlock(task));
  const after=structuredClone(before);
  after.pages[FILL]=replaceBlock(before.pages[FILL],payload.html,before.project,FILL,BLOCK);
  const snapshotId='snap-'+task.taskId;
  await store.snapshots.create(DEMO,before,'模拟待恢复任务',snapshotId);
  const record=await broker.getTask(task.taskId);
  record.commitIntent={beforeHash:digest(before),afterHash:digest(after),snapshotId,restoreEpoch:'initial',resultDigest:digest(payload)};
  await writeFile(path.join(store.config.storeDir,'.tasks',task.taskId+'.json'),JSON.stringify(record));
  const applied=await broker.applyTaskResult(task.taskId,envelope(task,payload));
  assert.equal(applied.ok,true);assert.equal(applied.snapshotId,snapshotId);
  assert.equal((await store.listSnapshots(DEMO)).length,1);
  assert.deepEqual(await store.getProject(DEMO),after);
});

test('M3-19 同一正式版本的第二份初稿令第一份盲审标记过期',async t=>{
  const {store,broker}=await isolated(t,false);
  const {task:init}=await stageDraft(store,broker);
  const blind=await broker.createTask('inventory','blind-review');
  const next=await broker.createTask('inventory','init-draft');
  const spec=draftSpec();spec.fields.amount.required=false;
  const r=await broker.applyTaskResult(next.taskId,envelope(next,spec));
  assert.equal(r.draftRevision,2);
  assert.equal((await broker.applyTaskResult(blind.taskId,envelope(blind,issuePayload))).issues[0].staleWarning,true);
  // 第二份初稿暂存时未覆盖正式需求。
  assert.equal((await store.getProject('inventory')).project.specRevision,0);
  assert.equal((await broker.approveDraft(init.taskId)).ok,true);
});

test('M3-20 布局父容器与多个区块兄弟保持不变，任务说明含完整客户端约定',async t=>{
  const {store,broker}=await isolated(t);
  const state=await store.getProject(DEMO);
  const html='<main>'+state.pages[FILL]+'</main>';
  const analysis=analyzePage(html,state.project,FILL);
  const target=analysis.blocks.get(BLOCK);
  assert.equal(target.parent.tagName,'main');
  const result=replaceBlock(html,target.source.replace(OLD_HINT,'新提醒'),state.project,FILL,BLOCK);
  assert.equal(result,html.replace(OLD_HINT,'新提醒'));
  const packet=await taskForBlock(broker);
  assert.ok(packet.readOnlyContext.allowedTags.includes('table'));
  assert.match(formatClipboardTask(packet),/仅修改指定区块/);
});
