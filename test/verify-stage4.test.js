import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,rm,readFile,writeFile,readdir,rename,stat} from 'node:fs/promises';
import {createWorkbench} from '../server/index.js';
import {initializeExchangeSkill} from '../server/exchange.js';

const DEMO='demo-aftersales',FILL='page-apply-fill',REVIEW='page-apply-review';
async function setup(t,seedDemo=true){
  const root=await mkdtemp(path.join(os.tmpdir(),'pm-proto-m4-'));
  let app;
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true});});
  app=await createWorkbench({storeDir:path.join(root,'store'),exchangeDir:path.join(root,'exchange'),seedDemo,watchInterval:25});
  return {app,root};
}
async function request(app,method,url,body,status=200){
  const result=await app.dispatch(method,url,body);
  assert.equal(result.status,status,JSON.stringify(result.body));
  return result.body;
}
const get=(app,url)=>request(app,'GET',url);
const post=(app,url,body,status=200)=>request(app,'POST',url,body,status);
const patch=(app,url,body)=>request(app,'PATCH',url,body);
const p=id=>'/api/projects/'+id;
const tsk=id=>'/api/tasks/'+id;
const reply=(task,payload)=>({rawInput:JSON.stringify({taskId:task.taskId,baseVersion:task.baseVersion,payload})});
const block=(id,html)=>'<!-- @block:start id="'+id+'" -->\n'+html+'\n<!-- @block:end id="'+id+'" -->';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,timeout=2500){const start=Date.now();while(Date.now()-start<timeout){const value=await fn();if(value)return value;await delay(25);}throw new Error('等待事件超时');}
function makeDraft(){
  return {roles:[{id:'operator',name:'操作员'}],pages:[{id:'entry',title:'物料登记',viewport:'desktop',states:[{id:'normal',label:'待填写'}]}],
    fields:{qty:{id:'qty',label:'数量',required:true,validation:{type:'integer'},pages:['entry'],roleAccess:{operator:'editable'}}},
    actions:{save:{id:'save',label:'保存登记',pages:['entry'],roleAccess:{operator:'editable'},rule:'校验后演示保存'}},
    openQuestions:[{id:'Q-01',pages:['entry'],question:'数量下限？',options:['0','1']}]};
}
test('M4-01 首次初始化三区和独立交换区技能，预置双页不覆盖',async t=>{
  const {app}=await setup(t);
  const config=await get(app,'/api/config');
  assert.equal(config.exchangeDir,app.store.config.exchangeDir);
  assert.equal(config.skillModified,false);
  assert.ok((await stat(config.skillPath)).isFile());
  assert.match(await readFile(config.skillPath,'utf8'),/仅使用本目录内的 inbox\/、outbox\//);
  assert.deepEqual((await readdir(config.exchangeDir)).sort(),['.agents','inbox','outbox']);
  const projects=await get(app,'/api/projects');assert.equal(projects.length,1);
  const view=await get(app,p(DEMO));
  assert.equal(view.project.pages.length,2);assert.equal(Object.keys(view.pages).length,2);
  assert.ok(view.blocks[FILL].includes('block-contact'));
  assert.match(view.pageHashes[FILL],/^sha256:/);
  const seeded=await post(app,'/api/projects/seed',{});
  assert.equal(seeded.created,false);
  assert.deepEqual((await get(app,p(DEMO))).project,view.project);
});
test('M4-02 规则面板更新字段及动作，跨页 PRD 同源，旧手动编辑版本拒绝',async t=>{
  const {app}=await setup(t);
  const events=[];app.subscribe(event=>events.push(event));
  const a=await patch(app,p(DEMO)+'/fields/contact_phone',{expectedSpecRevision:0,patch:{required:true}});
  assert.equal(a.project.specRevision,1);
  const b=await patch(app,p(DEMO)+'/actions/submit_apply',{expectedSpecRevision:1,patch:{roleAccess:{auditor:'hidden'}}});
  assert.equal(b.project.specRevision,2);
  const view=await get(app,p(DEMO));
  assert.equal(view.project.fields.contact_phone.required,true);
  assert.equal(view.project.actions.submit_apply.roleAccess.auditor,'hidden');
  assert.equal(view.project.actions.submit_apply.roleAccess.patient,'editable');
  const prd=await app.dispatch('GET',p(DEMO)+'/export?format=prd');
  assert.equal(prd.status,200);assert.match(prd.body.toString(),/联系电话 \| 是/);
  assert.match(prd.body.toString(),/确认提交.*隐藏/);
  const html=await app.dispatch('GET',p(DEMO)+'/export?format=html');
  assert.match(html.body.toString(),/data-page-tpl="page-apply-review"/);
  const zip=await app.dispatch('GET',p(DEMO)+'/export?format=zip');
  assert.equal(zip.body.readUInt32LE(0),0x04034b50);
  const old=await app.dispatch('PATCH',p(DEMO)+'/fields/contact_phone',{expectedSpecRevision:0,patch:{required:false}});
  assert.equal(old.status,409);
  assert.equal((await get(app,p(DEMO))).project.fields.contact_phone.required,true);
  assert.equal(events.filter(e=>e.kind==='rules-updated').length,2);
});
test('M4-03 精确文案编辑及快照恢复，快照对与旧页面指纹核验',async t=>{
  const {app}=await setup(t);
  const before=await get(app,p(DEMO));
  const changed=await patch(app,p(DEMO)+'/copy',{pageId:FILL,copyId:'phone-hint',text:'请核对电话 & 联系方式',expectedPageHash:before.pageHashes[FILL]});
  assert.ok(changed.pages[FILL].includes('请核对电话 &amp; 联系方式'));
  assert.equal(changed.pages[REVIEW],before.pages[REVIEW]);
  const stale=await app.dispatch('PATCH',p(DEMO)+'/copy',{pageId:FILL,copyId:'phone-hint',text:'旧内容',expectedPageHash:before.pageHashes[FILL]});
  assert.equal(stale.status,409);
  await patch(app,p(DEMO)+'/fields/contact_phone',{expectedSpecRevision:0,patch:{required:true}});
  const snaps=await get(app,p(DEMO)+'/snapshots');assert.equal(snaps.length,2);
  const rejected=await app.dispatch('POST',p(DEMO)+'/snapshots/'+changed.snapshotId+'/restore',{confirm:false});
  assert.equal(rejected.status,400);
  await post(app,p(DEMO)+'/snapshots/'+changed.snapshotId+'/restore',{confirm:true});
  const restored=await get(app,p(DEMO));
  assert.deepEqual(restored.project,before.project);assert.deepEqual(restored.pages,before.pages);
  assert.equal((await get(app,p(DEMO)+'/snapshots')).length,3);
});
test('M4-04 冷启动：界面接口新建、起草、盲审、确认、生成页面、导出',async t=>{
  const {app}=await setup(t,false);
  const created=await post(app,'/api/projects',{title:'物料登记',viewport:'desktop',rawRequirement:'登记数量并核对'},201);
  const id=created.project.id;
  const init=await post(app,'/api/tasks',{projectId:id,taskType:'init-draft'},201);
  assert.match((await get(app,tsk(init.taskId)+'/clipboard')).text,/roleAccess/);
  const initial=await post(app,tsk(init.taskId)+'/result',reply(init,makeDraft()));
  assert.ok(initial.draftSpec);
  assert.equal((await get(app,p(id))).project.pages.length,0);
  const blind=await post(app,'/api/tasks',{projectId:id,taskType:'blind-review',options:{draftTaskId:init.taskId}},201);
  assert.deepEqual(Object.keys(blind.input),['rawRequirement','confirmedConstraints','draftSpec']);
  await post(app,tsk(blind.taskId)+'/result',reply(blind,{issues:[{id:'BR-01',severity:'high',pages:['entry'],question:'数量下限？',suggestedRule:'至少一件'}]}));
  await post(app,tsk(init.taskId)+'/approve',{draftSpec:makeDraft(),confirmedConstraints:[]});
  const adopted=await post(app,tsk(blind.taskId)+'/issues/BR-01/adopt',{confirmedConstraint:'数量至少一件',expectedSpecRevision:1});
  assert.equal(adopted.specRevision,2);
  const task=await post(app,'/api/tasks',{projectId:id,taskType:'create-page',options:{pageId:'entry'}},201);
  const html=block('form-main','<section class="desktop-panel" data-block="form-main"><div data-field="qty" class="desktop-field"><label>数量</label><input type="number" class="desktop-input"></div><button class="desktop-primary" type="button" data-action="save" data-submit-form>保存</button></section>');
  const applied=await post(app,tsk(task.taskId)+'/result',reply(task,{pageId:'entry',html}));
  assert.equal(applied.ok,true);assert.equal((await get(app,p(id))).pages.entry,html);
  const zip=await app.dispatch('GET',p(id)+'/export?format=zip');assert.equal(zip.status,200);
  const prd=await app.dispatch('GET',p(id)+'/export?format=prd');assert.match(prd.body.toString(),/数量至少一件/);
});
test('M4-05 监听 outbox 稳定文件、通知画布，双入口重复只写一次',async t=>{
  const {app}=await setup(t);app.startWatcher();
  const events=[];app.subscribe(e=>events.push(e));
  const task=await post(app,'/api/tasks',{projectId:DEMO,taskType:'replace-block',options:{pageId:FILL,blockId:'block-contact',instruction:'修改说明'}},201);
  const published=await post(app,tsk(task.taskId)+'/publish',{});
  assert.deepEqual(JSON.parse(await readFile(published.filePath,'utf8')),task);
  const html=task.readOnlyContext.currentBlockHtml.replace('请填写便于售后人员联系您的号码。','请核对联系信息。');
  const response=reply(task,{pageId:FILL,blockId:'block-contact',html});
  const dir=app.store.config.outboxDir,filename=task.taskId+'.result.json';
  await writeFile(path.join(dir,task.taskId+'.tmp'),response.rawInput);
  await delay(80);assert.equal((await get(app,tsk(task.taskId))).status,'pending');
  await rename(path.join(dir,task.taskId+'.tmp'),path.join(dir,filename));
  await waitFor(()=>events.find(e=>e.source==='outbox'&&e.taskId===task.taskId&&e.ok));
  assert.equal((await get(app,tsk(task.taskId))).status,'applied');
  const repeated=await post(app,tsk(task.taskId)+'/result',response);
  assert.equal(repeated.alreadyApplied,true);
  assert.equal((await get(app,p(DEMO)+'/snapshots')).length,1);
  assert.ok((await get(app,p(DEMO))).pages[FILL].includes('请核对联系信息。'));
});
test('M4-06 失败反馈、同一任务失败次数、保留版本与登记偏差',async t=>{
  const {app}=await setup(t);
  const baseline=await get(app,p(DEMO));
  const task=await post(app,'/api/tasks',{projectId:DEMO,taskType:'replace-block',options:{pageId:FILL,blockId:'block-contact',instruction:'调整说明'}},201);
  const wrong=reply(task,{pageId:FILL,blockId:'block-contact',html:'<section data-block="block-contact"><style></style></section>'});
  await post(app,tsk(task.taskId)+'/result',wrong,422);
  await post(app,tsk(task.taskId)+'/result',wrong,422);
  const record=await get(app,tsk(task.taskId));
  assert.equal(record.failureCount,2);assert.equal(record.status,'rejected');
  assert.deepEqual((await get(app,p(DEMO))).pages,baseline.pages);
  assert.equal((await get(app,p(DEMO)+'/snapshots')).length,0);
  await post(app,p(DEMO)+'/deviations',{note:'说明文案待确认',pageId:FILL,expectedSpecRevision:0});
  const prd=await app.dispatch('GET',p(DEMO)+'/export?format=prd');assert.match(prd.body.toString(),/偏差：说明文案待确认/);
  assert.deepEqual((await get(app,p(DEMO))).pages,baseline.pages);
});
test('M4-07 现有自定义交换技能不覆盖，旧版未过门禁页面不注入画布',async t=>{
  const {app}=await setup(t);
  const original=await readFile(app.skill.path,'utf8');
  await writeFile(app.skill.path,original+'\n用户备注\n');
  const skill=await initializeExchangeSkill(app.store.config);
  assert.equal(skill.modified,true);assert.match(await readFile(app.skill.path,'utf8'),/用户备注/);
  await app.store.writePage(DEMO,FILL,'<p>旧版未标记内容</p>');
  const view=await get(app,p(DEMO));
  assert.ok(view.pageErrors[FILL]);assert.equal(Object.hasOwn(view.pages,FILL),false);
  const output=await app.dispatch('GET',p(DEMO)+'/export?format=zip');assert.equal(output.status,422);
});
