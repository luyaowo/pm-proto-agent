import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from './project-store.js';
import { TaskBroker } from './task-broker.js';
import { TaskError, fail, digest, MAX_RESULT_BYTES } from './task-contract.js';
import { assertId } from './project-schema.js';
import { analyzePage, removeBlockAndPrune } from './payload-guard.js';
import { replaceCopyText } from './copy-edit.js';
import { buildDelivery, buildPrd, buildOfflineHtml } from './exporter.js';
import { initializeExchangeSkill,watchOutbox } from './exchange.js';

const API_MAX=MAX_RESULT_BYTES*2;
const own=(obj,key)=>Object.hasOwn(obj,key);
const json=(body,status=200)=>({status,body,headers:{'Content-Type':'application/json; charset=utf-8'}});
const errors=error=>json({ok:false,code:error instanceof TaskError?error.code:'REQUEST_FAILED',message:error.message,
  ...(error.details===undefined?{}:{details:error.details})},error instanceof TaskError?error.status:(error.code==='ENOENT'?404:400));
const requireObject=(body)=>{if(!body||typeof body!=='object'||Array.isArray(body))fail('INVALID_BODY','需要 JSON 对象',400);return body;};
const text=(value,label,max=1000000)=>{if(typeof value!=='string'||value.length>max)fail('INVALID_INPUT',label+' 格式或长度不合法',400);return value;};
const ensureVersion=(project,expected)=>{if(!Number.isSafeInteger(expected)||expected!==project.specRevision)fail('STALE_SPEC_REVISION','需求版本已变化，请刷新后重新编辑',409,{current:project.specRevision});};
const allowedField=new Set(['label','required','validation','errorMessage','requiredMessage','roleAccess']);
const allowedAction=new Set(['label','rule','roleAccess']);
const staticFiles={
  '/':['public/index.html','text/html; charset=utf-8'],
  '/app.css':['public/app.css','text/css; charset=utf-8'],
  '/app.js':['public/app.js','text/javascript; charset=utf-8'],
  '/preview.html':['public/preview.html','text/html; charset=utf-8'],
  '/preview.css':['public/preview.css','text/css; charset=utf-8'],
  '/preview.js':['public/preview.js','text/javascript; charset=utf-8'],
  '/tokens.css':['templates/tokens.css','text/css; charset=utf-8'],
  '/proto-runtime.js':['templates/proto-runtime.js','text/javascript; charset=utf-8']
};
const APP_CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const FRAME_CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'";

async function viewProject(store,id) {
  const state=await store.getProject(id), pages={}, blocks={}, pageHashes={}, pageErrors={};
  for (const [pageId,html] of Object.entries(state.pages)) {
    try{
      const result=analyzePage(html,state.project,pageId);
      pages[pageId]=html;pageHashes[pageId]=digest(html);blocks[pageId]=[...result.blocks.keys()];
    }catch(e){pageErrors[pageId]={code:e.code||'HTML_REJECTED',message:e.message};}
  }
  return {project:state.project,pages,blocks,pageHashes,pageErrors};
}
async function exportState(store,id){
  const state=await store.getProject(id);
  for(const [pageId,html] of Object.entries(state.pages))analyzePage(html,state.project,pageId);
  return state;
}

export async function createWorkbench(options={}) {
  const store=await ProjectStore.open(options);
  const broker=await TaskBroker.open(store);
  const skill=await initializeExchangeSkill(store.config);
  if(options.seedDemo!==false)await store.seedDemo();
  const listeners=new Set();
  const sse=new Set();
  let seq=0,watcher=null,heartbeat=null;
  function emit(event){
    const data={id:++seq,...event,at:new Date().toISOString()};
    for(const listener of listeners){try{listener(data);}catch{}}
    for(const res of sse) {
      try{res.write('id: '+data.id+'\nevent: change\ndata: '+JSON.stringify(data)+'\n\n');}catch{sse.delete(res);}
    }
  }
  const changed=(projectId,kind,extra={})=>emit({projectId,kind,...extra});
  async function currentTask(taskId){return broker.getTask(taskId);}
  function startWatcher(){
    if(watcher)return watcher;
    watcher=watchOutbox(broker,{
      interval:options.watchInterval??400,
      onResult:({projectId,taskId,filename,result})=>changed(projectId,'task-result',{taskId,source:'outbox',filename,ok:result.ok,message:result.message||'',code:result.code||null}),
      onError:e=>emit({kind:'exchange-error',message:e.message})
    });
    return watcher;
  }
  async function dispatch(method,requestPath,body) {
    try {
      const url=new URL(requestPath,'http://127.0.0.1');
      const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if(method==='GET'&&url.pathname==='/api/config')return json({exchangeDir:store.config.exchangeDir,storeDir:store.config.storeDir,skillPath:skill.path,skillModified:skill.modified,version:'0.1.0'});
      if(parts[0]!=='api')return json({ok:false,message:'未找到接口'},404);
      if(parts[1]==='projects'){
        if(parts.length===2&&method==='GET')return json(await store.listProjects());
        if(parts.length===2&&method==='POST'){
          requireObject(body);
          const title=text(body.title,'项目名称',160).trim();
          const id=body.id||('project-'+randomUUID().slice(0,8));
          const result=await store.createProject({id,title,viewport:body.viewport,rawRequirement:text(body.rawRequirement??'','原始需求')});
          changed(id,'project-created');return json(result,201);
        }
        if(parts[2]==='seed'&&parts.length===3&&method==='POST'){
          const result=await store.seedDemo();changed(result.project.id,'project-created');return json(result);
        }
        const id=parts[2];assertId(id,'项目 ID');
        if(parts.length===3&&method==='GET')return json(await viewProject(store,id));
        if(parts[3]==='tasks'&&parts.length===4&&method==='GET')return json(await broker.listTasks(id));
        if(parts[3]==='snapshots'){
          if(parts.length===4&&method==='GET')return json(await store.listSnapshots(id));
          if(parts.length===4&&method==='POST'){
            const result=await store.createSnapshot(id,text(requireObject(body).reason??'手动备份','快照说明',200));
            changed(id,'snapshot-created');return json(result,201);
          }
          if(parts.length===6&&parts[5]==='restore'&&method==='POST'){
            requireObject(body);
            if(body.confirm!==true)fail('CONFIRM_REQUIRED','请明确确认恢复快照',400);
            const result=await store.restoreSnapshot(id,parts[4]);
            changed(id,'restored',{snapshotId:result.snapshotId});return json(result);
          }
        }
        if(parts[3]==='requirement'&&parts.length===4&&method==='PATCH'){
          requireObject(body);const raw=text(body.rawRequirement,'需求背景');
          let constraints;
          if(own(body,'confirmedConstraints')){
            if(!Array.isArray(body.confirmedConstraints)||body.confirmedConstraints.length>200)fail('INVALID_CONSTRAINTS','已确认约束必须是数组',400);
            constraints=body.confirmedConstraints.map(item=>text(item,'业务约束',1000).trim()).filter(Boolean);
          }
          const result=await store.mutateProject(id,'编辑需求背景与约束',({project})=>{
            ensureVersion(project,body.expectedSpecRevision);
            project.rawRequirement=raw;
            if(constraints!==undefined)project.confirmedConstraints=constraints;
          });
          changed(id,'project-updated');return json(result);
        }
        if((parts[3]==='fields'||parts[3]==='actions')&&parts.length===5&&method==='PATCH'){
          requireObject(body);const patch=requireObject(body.patch);
          const kind=parts[3],ruleId=assertId(parts[4],'规则 ID'),allowed=kind==='fields'?allowedField:allowedAction;
          if(!Object.keys(patch).length||Object.keys(patch).some(key=>!allowed.has(key)))fail('INVALID_RULE_PATCH','只允许修改已声明的规则属性',400);
          if(own(patch,'required')&&typeof patch.required!=='boolean')fail('INVALID_RULE_PATCH','required 必须为布尔值',400);
          for(const key of ['label','rule','errorMessage','requiredMessage'])if(own(patch,key))text(patch[key],key,10000);
          if(own(patch,'validation')&&typeof patch.validation!=='string'){
            const validation=requireObject(patch.validation);
            if(!['phone-cn','email','number','integer','length','minLength','maxLength','range'].includes(validation.type)||
              Object.keys(validation).some(key=>!['type','value','min','max'].includes(key)))fail('INVALID_VALIDATION','不支持的格式校验类型',400);
            for(const k of ['value','min','max'])if(own(validation,k)&&!Number.isFinite(validation[k]))fail('INVALID_VALIDATION','校验参数必须为数字',400);
          }
          const result=await store.mutateProject(id,'规则修改：'+ruleId,({project})=>{
            ensureVersion(project,body.expectedSpecRevision);
            if(!own(project[kind],ruleId))fail('RULE_NOT_FOUND','规则不存在',404);
            const next=structuredClone(patch);
            if(own(next,'roleAccess'))next.roleAccess={...project[kind][ruleId].roleAccess,...requireObject(next.roleAccess)};
            Object.assign(project[kind][ruleId],next);
          });
          changed(id,'rules-updated');return json(result);
        }
        if(parts[3]==='copy'&&parts.length===4&&method==='PATCH'){
          requireObject(body);const pageId=assertId(body.pageId,'页面 ID');
          const copyId=assertId(body.copyId,'文案 ID'),value=text(body.text,'文案',20000);
          const result=await store.mutateProject(id,'文案修改：'+copyId,state=>{
            if(!own(state.pages,pageId))fail('PAGE_NOT_FOUND','页面尚未生成',404);
            const html=state.pages[pageId];
            if(body.expectedPageHash!==digest(html))fail('PAGE_CHANGED','页面已变化，请重新点选文案',409);
            const next=replaceCopyText(html,copyId,value);
            analyzePage(next,state.project,pageId);
            state.pages[pageId]=next;
          });
          changed(id,'page-updated');return json(result);
        }
        if(parts[3]==='blocks'&&parts[4]==='remove'&&parts.length===5&&method==='POST'){
          requireObject(body);const pageId=assertId(body.pageId,'页面 ID'),blockId=assertId(body.blockId,'区块 ID');
          const pruneRules=body.pruneRules!==false;
          let summary=null;
          const result=await store.mutateProject(id,'删除区块：'+pageId+'/'+blockId,state=>{
            if(!own(state.pages,pageId))fail('PAGE_NOT_FOUND','页面尚未生成',404);
            if(body.expectedPageHash!==digest(state.pages[pageId]))fail('PAGE_CHANGED','页面已变化，请重新点选区块',409);
            summary=removeBlockAndPrune(state,pageId,blockId,{pruneRules});
          });
          changed(id,'page-updated');return json({...result,removedBlockId:blockId,...summary});
        }
        if(parts[3]==='prd'&&parts.length===4&&method==='GET'){
          const state=await store.getProject(id);
          return json({ok:true,projectId:id,title:state.project.title,specRevision:state.project.specRevision,markdown:buildPrd(state),prd:state.project.prd||null});
        }
        if(parts[3]==='prd'&&parts.length===4&&method==='PATCH'){
          requireObject(body);
          const prdPatch=requireObject(body.prd);
          const result=await store.mutateProject(id,'编辑 PRD 文档内容',({project})=>{
            ensureVersion(project,body.expectedSpecRevision);
            const prev=project.prd&&typeof project.prd==='object'?structuredClone(project.prd):{};
            const next={...prev,...prdPatch};
            if(prev.pageSpecs||prdPatch.pageSpecs){
              next.pageSpecs={...(prev.pageSpecs||{}),...(prdPatch.pageSpecs||{})};
            }
            project.prd=next;
          });
          changed(id,'project-updated');return json(result);
        }
        if(parts[3]==='deviations'&&parts.length===4&&method==='POST'){
          requireObject(body);const note=text(body.note,'偏差说明',10000).trim();
          if(!note)fail('NOTE_REQUIRED','请填写偏差说明',400);
          const result=await store.mutateProject(id,'登记偏差',({project})=>{
            ensureVersion(project,body.expectedSpecRevision);
            const pages=body.pageId?[body.pageId]:[];
            if(pages.some(pageId=>!project.pages.some(p=>p.id===pageId)))fail('PAGE_NOT_FOUND','关联页面不存在',404);
            project.openQuestions.push({id:'Q-DEVIATION-'+randomUUID().slice(0,8),pages,question:'[!] 偏差：'+note,options:[]});
          });
          changed(id,'project-updated');return json(result);
        }
        if(parts[3]==='export'&&parts.length===4&&method==='GET'){
          const format=url.searchParams.get('format')||'zip';
          const state=await exportState(store,id);
          let data,type,filename;
          if(format==='prd'){data=buildPrd(state);type='text/markdown; charset=utf-8';filename=id+'-PRD.md';}
          else if(format==='html'){data=await buildOfflineHtml(state);type='text/html; charset=utf-8';filename=id+'-index.html';}
          else if(format==='zip'){data=(await buildDelivery(state)).zip;type='application/zip';filename=id+'.zip';}
          else fail('FORMAT_UNKNOWN','未知导出格式',400);
          return {status:200,body:Buffer.from(data),headers:{'Content-Type':type,'Content-Disposition':'attachment; filename="'+filename+'"'}};
        }
      }
      if(parts[1]==='tasks'){
        if(parts.length===2&&method==='POST'){
          requireObject(body);const task=await broker.createTask(body.projectId,body.taskType,body.options||{});
          changed(task.projectId,'task-created',{taskId:task.taskId});return json(task,201);
        }
        const taskId=parts[2];
        if(parts.length===3&&method==='GET')return json(await currentTask(taskId));
        if(parts.length===4&&parts[3]==='clipboard'&&method==='GET')return json({text:await broker.getClipboardTask(taskId)});
        if(parts.length===4&&method==='POST'){
          requireObject(body);
          const record=await currentTask(taskId),id=record.task.projectId;
          let result;
          if(parts[3]==='publish')result=await broker.publishTask(taskId);
          else if(parts[3]==='result')result=await broker.applyClipboard(taskId,text(body.rawInput,'客户端回包',API_MAX));
          else if(parts[3]==='approve')result=await broker.approveDraft(taskId,body);
          else return json({ok:false,message:'未找到任务操作'},404);
          changed(id,parts[3]==='result'?'task-result':'task-updated',{taskId,source:'clipboard',ok:result.ok!==false,message:result.message||''});
          return json(result,result.ok===false?(result.status||422):200);
        }
        if(parts.length===6&&parts[3]==='issues'&&method==='POST'){
          requireObject(body);const record=await currentTask(taskId);let result;
          if(parts[5]==='adopt')result=await broker.adoptReviewIssue(taskId,parts[4],body);
          else if(parts[5]==='dismiss')result=await broker.dismissReviewIssue(taskId,parts[4]);
          else return json({ok:false,message:'未找到盲审操作'},404);
          changed(record.task.projectId,'task-updated',{taskId});return json(result);
        }
      }
      return json({ok:false,message:'未找到接口'},404);
    } catch(error) {return errors(error);}
  }
  const baseHeaders={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store'};
  function respond(res,result){
    res.writeHead(result.status,{...baseHeaders,...result.headers});
    res.end(Buffer.isBuffer(result.body)?result.body:JSON.stringify(result.body));
  }
  async function readBody(req){
    if(!String(req.headers['content-type']).toLowerCase().startsWith('application/json'))fail('JSON_REQUIRED','请求须为 JSON',415);
    const chunks=[];let size=0;
    for await (const chunk of req){size+=chunk.length;if(size>API_MAX)fail('REQUEST_TOO_LARGE','请求体过大',413);chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail('INVALID_JSON','请求 JSON 格式无效',400);}
  }
  const server=http.createServer(async(req,res)=>{
    try{
      const host=req.headers.host||'';
      const boundPort=server.address()?.port;
      if(!['127.0.0.1','localhost'].some(name=>host===name+':'+boundPort))return respond(res,json({ok:false,message:'仅允许本机访问'},403));
      const method=req.method||'GET';
      const url=new URL(req.url,'http://'+host);
      if(!['GET','HEAD'].includes(method)){
        if(req.headers.origin&&req.headers.origin!=='http://'+host)return respond(res,json({ok:false,message:'拒绝跨站写入'},403));
        if(req.headers['x-proto-client']!=='workbench')return respond(res,json({ok:false,message:'需要工作台请求标识'},403));
      }
      if(method==='GET'&&url.pathname==='/api/events'){
        res.writeHead(200,{...baseHeaders,'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive','X-Accel-Buffering':'no'});
        res.write('event: ready\ndata: {"ok":true}\n\n');sse.add(res);
        res.on('close',()=>sse.delete(res));return;
      }
      if(method==='GET'&&own(staticFiles,url.pathname)){
        const [file,mime]=staticFiles[url.pathname];
        const data=await readFile(path.join(store.config.programDir,file));
        res.writeHead(200,{...baseHeaders,'Content-Type':mime,'Content-Security-Policy':url.pathname==='/preview.html'?FRAME_CSP:APP_CSP});
        res.end(data);return;
      }
      const body=method==='GET'?undefined:await readBody(req);
      respond(res,await dispatch(method,req.url,body));
    }catch(error){if(!res.headersSent)respond(res,errors(error));else res.end();}
  });
  async function listen(port=Number(process.env.PROTO_PORT||4317)){
    if(!Number.isInteger(port)||port<0||port>65535)throw new Error('PROTO_PORT 必须是合法端口');
    await new Promise((resolve,reject)=>{
      server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
    });
    startWatcher();
    heartbeat=setInterval(()=>{for(const res of sse)res.write(': alive\n\n');},15000);heartbeat.unref?.();
    return 'http://127.0.0.1:'+server.address().port;
  }
  async function close(){
    clearInterval(heartbeat);await watcher?.close();
    for(const res of sse)res.end();sse.clear();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
  }
  return {store,broker,skill,server,dispatch,listen,close,startWatcher,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const workbench=await createWorkbench();
    const url=await workbench.listen();
    console.log('PM 原型工作台已启动：'+url);
    console.log('请仅将此工作区交给外部客户端：'+workbench.store.config.exchangeDir);
    if(workbench.skill.modified)console.warn('工作区技能文件与当前模板不同，已保留现有文件。');
    const stop=async()=>{await workbench.close();process.exit(0);};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
  }catch(error){console.error('启动失败：'+error.message);process.exitCode=1;}
}
