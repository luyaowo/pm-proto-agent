'use strict';
const $=id=>document.getElementById(id);
const own=(obj,key)=>Object.hasOwn(obj,key);
const enc=encodeURIComponent;
const TYPE={'init-draft':'需求初稿','blind-review':'盲审需求','create-page':'生成页面','replace-block':'局部修改'};
const STATUS={pending:['待回包','orange'],applied:['已应用','green'],rejected:['已退回','red'],conflict:['版本冲突','orange']};
const ACCESS={editable:'可编辑',readonly:'只读',hidden:'隐藏'};
function loadPinsStore(){try{const raw=sessionStorage.getItem('pm-proto-pins');const parsed=raw?JSON.parse(raw):{};return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};}catch{return {};}}
function loadInspectorPref(){try{const v=localStorage.getItem('pm-proto-inspector');return v==='0'?false:true;}catch{return true;}}
const S={config:null,projects:[],id:null,view:null,tasks:[],snapshots:[],pageId:null,roleId:null,stateId:null,
  mode:'edit',tab:'pins',taskId:null,selection:null,instruction:'',pageInstruction:'',taskCreating:false,replies:new Map(),
  drafts:new Map(),issues:new Map(),published:new Map(),dismissed:new Set(),prdText:'',prdSeq:0,
  pinsByProject:loadPinsStore(),activePinId:null,panMode:false,zoomMode:'fit',zoomScale:1,inspectorOpen:loadInspectorPref(),
  undoneIds:new Set(),redoStack:[],undoBusy:false,lastRealSnapId:null};
function savePinsStore(){try{sessionStorage.setItem('pm-proto-pins',JSON.stringify(S.pinsByProject));}catch{}}
function projectPins(){return S.id?(S.pinsByProject[S.id]||[]):[];}
const boardStage=$('board-stage');
const boardFrames=new Map();
let boardProject=null,boardSessionSeq=100;
function sendToBoard(pageId,type,data={}){
  const entry=boardFrames.get(pageId);
  if(entry?.ready)entry.iframe.contentWindow?.postMessage({channel:'pm-proto-workbench',type,session:entry.session,...data},'*');
}
function syncPins(){
  const all=projectPins();
  if(S.mode==='edit'){
    for(const [pageId,entry] of boardFrames){
      if(!entry.ready||!entry.generated)continue;
      const pagePins=[];
      all.forEach((pin,idx)=>{
        if(pin.pageId===pageId)pagePins.push({id:pin.id,index:idx+1,blockId:pin.blockId,domPath:pin.domPath||null,ratio:pin.ratio||null,targetLabel:pin.targetLabel||'',note:pin.note,active:pin.id===S.activePinId});
      });
      sendToBoard(pageId,'pins',{pins:pagePins});
    }
    return;
  }
  if(!frameReady||frameProject!==S.id||!hasPage())return;
  send('pins',{pins:[]});
}
function syncPinBadge(){
  const n=projectPins().length,el=$('pin-tab-count');
  if(el){el.textContent=String(n);el.hidden=!n;}
}
function setProjectPins(list){
  if(!S.id)return;
  if(list.length)S.pinsByProject[S.id]=list;else delete S.pinsByProject[S.id];
  if(S.activePinId&&!list.some(item=>item.id===S.activePinId))S.activePinId=null;
  savePinsStore();syncPins();syncPinBadge();renderDock();renderInspector();
}
const frame=$('preview-frame'),stage=$('canvas-stage'),box=$('frame-box');
let frameReady=false,frameProject=null,frameSignature='',framePage=null,frameRole=null,frameMode=null,frameSession=0;
let refreshSeq=0,refreshTimer=null,toastTimer=null;
const project=()=>S.view?.project;
const page=()=>project()?.pages.find(item=>item.id===S.pageId);
const hasPage=()=>!!S.view&&own(S.view.pages,S.pageId);
const canExport=()=>!!S.view&&Object.keys(S.view.pages).length>0&&!Object.keys(S.view.pageErrors||{}).length;
const pPath=(suffix='')=>'/api/projects/'+enc(S.id)+suffix;
const tPath=(id,suffix='')=>'/api/tasks/'+enc(id)+suffix;
const selectedRecord=()=>S.tasks.find(item=>item.task.taskId===S.taskId);
function h(tag,attrs={},...kids){
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs)){
    if(value===undefined||value===null||value===false)continue;
    if(key==='class')node.className=value;
    else if(key.startsWith('on')&&typeof value==='function')node.addEventListener(key.slice(2),value);
    else if(key==='text')node.textContent=value;
    else if(key==='value')node.value=value;
    else if(key==='checked')node.checked=!!value;
    else if(value===true)node.setAttribute(key,'');
    else node.setAttribute(key,String(value));
  }
  const append=k=>{if(k===null||k===undefined||k===false)return;if(Array.isArray(k))k.forEach(append);else node.append(k instanceof Node?k:document.createTextNode(String(k)));};
  kids.forEach(append);return node;
}
function btn(text,fn,style='secondary',disabled=false,attrs={}){
  return h('button',{type:'button',class:'btn '+style,onclick:fn,disabled,...attrs},text);
}
function pill(text,color=''){return h('span',{class:'pill '+color},text);}
function help(text){return h('p',{class:'help'},text);}
function field(label,control){return h('label',{class:'form-field'},h('span',{class:'field-label'},label),control);}
function input(value='',attrs={}){return h('input',{class:'input',value,...attrs});}
function textarea(value='',attrs={}){const node=h('textarea',{class:'input',...attrs});node.value=value;return node;}
function select(options,value,attrs={}){
  const el=h('select',attrs,options.map(option=>h('option',{value:option.value,disabled:option.disabled},option.label)));
  if(value!==undefined&&value!==null)el.value=String(value);return el;
}
function section(title,content,caption=''){
  return h('section',{class:'inspector-section'},h('div',{class:'section-head'},h('h3',{},title),caption?h('span',{class:'section-caption'},caption):null),content);
}
function notice(message,kind='info'){$('canvas-notice').textContent=message||'';$('canvas-notice').className=kind;}
function toast(message,kind='info'){
  const el=$('toast');el.textContent=message;el.className='toast '+kind;el.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{el.hidden=true;},kind==='error'?6500:3500);
}
async function api(path,method='GET',data){
  const response=await fetch(path,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-Proto-Client':'workbench'},...(method==='GET'?{}:{body:JSON.stringify(data??{})})});
  let result;
  try{result=await response.json();}catch{throw new Error('本地服务未返回有效 JSON');}
  if(!response.ok){const error=new Error(result.message||'操作失败');error.payload=result;throw error;}
  return result;
}
async function run(fn,button){
  if(button?.disabled)return;
  if(button)button.disabled=true;
  try{return await fn();}catch(error){toast(error.message,'error');}
  finally{if(button?.isConnected)button.disabled=false;}
}
function showTab(tab){
  S.tab=tab;
  document.querySelectorAll('[data-tab]').forEach(node=>node.setAttribute('aria-selected',String(node.dataset.tab===tab)));
  renderInspector();
}
function status(record){const [name,color]=STATUS[record.status]||[record.status,''];return pill(name,color);}
function dateText(value){try{return new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});}catch{return value;}}
function currentDraft(){return S.tasks.filter(item=>item.task.taskType==='init-draft'&&item.status==='applied'&&!item.approval&&item.task.baseVersion.specRevision===project()?.specRevision).sort((a,b)=>b.draftRevision-a.draftRevision)[0];}
function send(type,data={}){
  if(S.mode==='edit'){
    if(type==='clear-selection'){for(const pid of boardFrames.keys())sendToBoard(pid,'clear-selection');return;}
    if(type==='role'){for(const pid of boardFrames.keys())sendToBoard(pid,'role',data);return;}
    if(type==='set-selection'){
      for(const pid of boardFrames.keys()){
        if(pid===S.pageId)sendToBoard(pid,'set-selection',data);
        else sendToBoard(pid,'clear-selection');
      }
      return;
    }
    if(S.pageId)sendToBoard(S.pageId,type,data);
    return;
  }
  if(frameReady)frame.contentWindow?.postMessage({channel:'pm-proto-workbench',type,session:frameSession,...data},'*');
}
function extractFlows(html,p){
  if(!html||!p)return [];
  const seen=new Set(),out=[];
  for(const m of html.matchAll(/data-goto-page="([A-Za-z0-9_-]+)"/g)){
    const targetId=m[1];
    if(seen.has(targetId))continue;
    const target=p.pages.find(pg=>pg.id===targetId);
    if(target){seen.add(targetId);out.push(target);}
  }
  return out;
}
function scrollToArtboard(pageId,smooth=true){
  const entry=boardFrames.get(pageId);
  if(entry?.card)entry.card.scrollIntoView({behavior:smooth?'smooth':'auto',block:'nearest',inline:'center'});
}
function clearBoard(){
  boardFrames.clear();
  boardStage.replaceChildren();
  boardProject=null;
}
function syncZoomSelect(scale){
  const sel=$('zoom-select'),custom=$('zoom-custom');
  if(!sel||!custom)return;
  if(S.zoomMode==='fit'||S.zoomMode==='fit-one'){
    custom.hidden=true;
    sel.value=S.zoomMode;
    return;
  }
  const presets=['1.5','1','.75','.5','.35'];
  const hit=presets.find(v=>Math.abs(Number(v)-scale)<0.006);
  if(hit){custom.hidden=true;sel.value=hit;}
  else{custom.textContent=Math.round(scale*100)+'%';custom.hidden=false;sel.value='custom';}
}
function calcSingleFitScale(pg){
  const mobile=pg?.viewport==='mobile',w=mobile?375:1440,ht=mobile?812:900;
  return Math.max(0.24,Math.min(1,(stage.clientWidth-76)/w,(stage.clientHeight-152)/ht));
}
function resizeBoard(){
  const p=project();
  if(!p||!p.pages.length||S.mode!=='edit')return;
  const count=p.pages.length;
  const firstMobile=p.pages[0].viewport==='mobile';
  const baseW=firstMobile?375:1440,baseH=firstMobile?812:900;
  let scale;
  if(S.zoomMode==='fit-one'){
    scale=calcSingleFitScale(page()||p.pages[0]);
  }else if(S.zoomMode==='fit'){
    if(count===1){
      scale=calcSingleFitScale(p.pages[0]);
    }else{
      const cols=firstMobile?Math.min(3,count):Math.min(2,count);
      const availW=Math.max(320,stage.clientWidth-76-(cols-1)*36);
      const availH=Math.max(280,stage.clientHeight-156);
      scale=Math.max(0.26,Math.min(firstMobile?0.84:0.46,availW/(baseW*cols),availH/baseH));
    }
  }else scale=Math.max(0.2,Math.min(2,Number(S.zoomScale)||1));
  S.zoomScale=scale;
  for(const pg of p.pages){
    const entry=boardFrames.get(pg.id);if(!entry)continue;
    entry.scale=scale;
    const w=pg.viewport==='mobile'?375:1440,ht=pg.viewport==='mobile'?812:900;
    const sw=Math.floor(w*scale),sh=Math.floor(ht*scale);
    entry.frameWrap.style.width=sw+'px';entry.frameWrap.style.height=sh+'px';
    if(entry.iframe){
      entry.iframe.width=w;entry.iframe.height=ht;
      entry.iframe.style.width=w+'px';entry.iframe.style.height=ht+'px';
      entry.iframe.style.transform='scale('+scale+')';
    }
  }
  syncZoomSelect(scale);
  $('viewport-note').textContent=`${count} 页画板  /  ${Math.round(scale*100)}%`;
  positionFloatPinBar();
}
function centerArtboard(pageId,smooth=false){
  const entry=boardFrames.get(pageId);
  if(!entry?.card)return;
  const sr=stage.getBoundingClientRect(),cr=entry.card.getBoundingClientRect();
  const targetLeft=stage.scrollLeft+(cr.left-sr.left)-(stage.clientWidth-cr.width)/2;
  const targetTop=stage.scrollTop+(cr.top-sr.top)-16;
  stage.scrollTo({left:Math.max(0,Math.round(targetLeft)),top:Math.max(0,Math.round(targetTop)),behavior:smooth?'smooth':'auto'});
  positionFloatPinBar();
}
function focusSingleArtboard(pageId,toggle=false){
  const p=project();if(!p||S.mode!=='edit')return;
  const targetId=pageId||S.pageId||p.pages[0]?.id;
  const pg=p.pages.find(x=>x.id===targetId);if(!pg)return;
  const pageChanged=S.pageId!==pg.id;
  if(toggle&&S.zoomMode==='fit-one'&&!pageChanged){
    S.zoomMode='fit';
    resizeBoard();
    notice('已恢复适应全部画板');
    return;
  }
  if(pageChanged){
    S.pageId=pg.id;S.stateId=pg.states[0]?.id||null;S.selection=null;S.instruction='';S.activePinId=null;
    S.zoomMode='fit-one';
    renderAll();
  }else{
    S.zoomMode='fit-one';
    resizeBoard();
  }
  centerArtboard(pg.id,false);
  notice(`已聚焦放大「${pg.title}」· 双击标题栏或按 Shift+1 返回总览`);
}
function findAnchorWrapAt(clientX,clientY){
  if(S.mode==='preview')return box;
  for(const entry of boardFrames.values()){
    const r=entry.frameWrap.getBoundingClientRect();
    if(clientX>=r.left&&clientX<=r.right&&clientY>=r.top&&clientY<=r.bottom)return entry.frameWrap;
  }
  return null;
}
function applyZoomFactor(factor,clientX,clientY,anchorWrap=null){
  if(S.mode==='prd'||!project())return;
  if(S.mode==='preview'&&!hasPage())return;
  const oldScale=S.zoomScale||1;
  const clamped=Math.max(0.7,Math.min(1.4,factor));
  const nextScale=Math.max(0.2,Math.min(2,oldScale*clamped));
  if(Math.abs(nextScale-oldScale)<0.001)return;
  const sr=stage.getBoundingClientRect();
  const cx=typeof clientX==='number'?clientX:sr.left+sr.width/2;
  const cy=typeof clientY==='number'?clientY:sr.top+sr.height/2;
  const wrap=anchorWrap||findAnchorWrapAt(cx,cy);
  let relX=0,relY=0,px=cx-sr.left,py=cy-sr.top,contentX=stage.scrollLeft+px,contentY=stage.scrollTop+py;
  if(wrap){
    const br=wrap.getBoundingClientRect();
    relX=br.width?(cx-br.left)/br.width:0.5;
    relY=br.height?(cy-br.top)/br.height:0.5;
  }
  S.zoomMode='custom';
  S.zoomScale=nextScale;
  resizeCanvas();
  if(wrap){
    const ar=wrap.getBoundingClientRect();
    stage.scrollLeft+=Math.round((ar.left+relX*ar.width)-cx);
    stage.scrollTop+=Math.round((ar.top+relY*ar.height)-cy);
  }else{
    const ratio=nextScale/oldScale;
    stage.scrollLeft=Math.max(0,Math.round(contentX*ratio-px));
    stage.scrollTop=Math.max(0,Math.round(contentY*ratio-py));
  }
  positionFloatPinBar();
}
function syncBoardIframe(entry){
  const p=project();if(!p||!entry.ready||!entry.generated)return;
  const signature=JSON.stringify(p)+JSON.stringify(S.view.pageHashes);
  const pg=p.pages.find(item=>item.id===entry.pageId);
  const targetState=entry.pageId===S.pageId?(S.stateId||pg?.states[0]?.id):(pg?.states[0]?.id||null);
  if(!entry.inited){
    entry.inited=true;entry.signature=signature;entry.roleId=S.roleId;entry.stateId=targetState;
    sendToBoard(entry.pageId,'init',{project:p,pages:S.view.pages,pageId:entry.pageId,artboardPageId:entry.pageId,roleId:S.roleId,stateId:targetState,mode:'edit'});
  }else if(entry.signature!==signature){
    entry.signature=signature;entry.roleId=S.roleId;entry.stateId=targetState;
    sendToBoard(entry.pageId,'update',{project:p,pages:S.view.pages,pageId:entry.pageId,roleId:S.roleId,stateId:targetState});
  }else{
    if(entry.roleId!==S.roleId){entry.roleId=S.roleId;sendToBoard(entry.pageId,'role',{roleId:S.roleId});}
    if(entry.pageId===S.pageId&&entry.stateId!==targetState){entry.stateId=targetState;sendToBoard(entry.pageId,'state',{stateId:targetState});}
  }
  if(entry.pageId===S.pageId&&S.selection?.blockId){
    sendToBoard(entry.pageId,'set-selection',{
      blockId:S.selection.blockId,
      domPath:S.selection.target?.domPath||null,
      targetLabel:S.selection.target?.label||'',
      targetKind:S.selection.target?.kind||'',
      colIndex:typeof S.selection.target?.colIndex==='number'?S.selection.target.colIndex:null
    });
  }
  syncPins();
}
function syncBoard(){
  const p=project();
  if(!p||!p.pages.length){clearBoard();return;}
  if(boardProject!==S.id){clearBoard();boardProject=S.id;}
  const validIds=new Set(p.pages.map(pg=>pg.id));
  for(const [pid,entry] of [...boardFrames]){
    const gen=own(S.view.pages,pid);
    if(!validIds.has(pid)||entry.generated!==gen){entry.card.remove();boardFrames.delete(pid);}
  }
  boardStage.classList.toggle('is-single',p.pages.length===1);
  p.pages.forEach((pg,idx)=>{
    const generated=own(S.view.pages,pg.id);
    const w=pg.viewport==='mobile'?375:1440,ht=pg.viewport==='mobile'?812:900;
    let entry=boardFrames.get(pg.id);
    if(!entry){
      const card=h('div',{class:'artboard-card','data-artboard':pg.id});
      const flowsEl=h('div',{class:'artboard-flows'});
      const head=h('div',{class:'artboard-head',title:'单击定位画板，双击放大聚焦此画板',onclick:()=>{
        if(S.pageId!==pg.id){S.pageId=pg.id;S.stateId=pg.states[0]?.id||null;S.selection=null;S.instruction='';S.activePinId=null;renderAll();}
        scrollToArtboard(pg.id);
      },ondblclick:e=>{
        e.preventDefault();
        focusSingleArtboard(pg.id,true);
      }},
        h('div',{class:'artboard-title-group'},
          h('span',{class:'artboard-index'},String(idx+1).padStart(2,'0')),
          h('span',{class:'artboard-name'},pg.title),
          h('span',{class:'artboard-size'},`${w}×${ht}`)
        ),
        flowsEl
      );
      let frameWrap,iframe=null;
      const sess=++boardSessionSeq;
      if(generated){
        iframe=h('iframe',{class:'artboard-iframe',title:pg.title,sandbox:'allow-scripts',src:'/preview.html'});
        frameWrap=h('div',{class:'artboard-frame'},iframe);
      }else{
        const prompt=`请使用 pm-proto 技能为项目「${p.title}」(id: ${p.id}) 生成页面「${pg.title}」(id: ${pg.id})。`;
        frameWrap=h('div',{class:'artboard-placeholder'},
          h('div',{},h('strong',{},pg.title),h('div',{},'页面尚未生成'),btn('复制一句话让 AI 生成',()=>copyText(prompt),'secondary sm'))
        );
      }
      card.append(head,frameWrap);
      boardStage.append(card);
      entry={pageId:pg.id,card,head,flowsEl,frameWrap,iframe,generated,ready:false,inited:false,session:sess,signature:'',roleId:null,stateId:null};
      if(iframe){
        iframe.addEventListener('load',()=>{
          entry.ready=false;entry.inited=false;
          iframe.contentWindow?.postMessage({channel:'pm-proto-workbench',type:'hello'},'*');
        });
      }
      boardFrames.set(pg.id,entry);
    }else{
      entry.card.querySelector('.artboard-index').textContent=String(idx+1).padStart(2,'0');
      entry.card.querySelector('.artboard-name').textContent=pg.title;
      boardStage.append(entry.card);
    }
    entry.card.classList.toggle('active',pg.id===S.pageId);
    const flows=generated?extractFlows(S.view.pages[pg.id],p).filter(t=>t.id!==pg.id):[];
    entry.flowsEl.replaceChildren(...flows.map(target=>
      h('button',{type:'button',class:'flow-chip',title:`点击跳转至「${target.title}」画板`,onclick:e=>{
        e.stopPropagation();
        if(S.pageId!==target.id){S.pageId=target.id;S.stateId=target.states[0]?.id||null;S.selection=null;S.instruction='';renderAll();}
        scrollToArtboard(target.id);
      }},'→ '+target.title)
    ));
    if(generated&&entry.ready)syncBoardIframe(entry);
  });
  resizeBoard();
}
function resizeCanvas(){
  if(S.mode==='prd')return;
  if(S.mode==='edit'){resizeBoard();return;}
  if(!hasPage())return;
  const mobile=page()?.viewport==='mobile',w=mobile?375:1440,ht=mobile?812:900;
  const scale=(S.zoomMode==='fit'||S.zoomMode==='fit-one')
    ?Math.max(.18,Math.min(1,(stage.clientWidth-56)/w,(stage.clientHeight-116)/ht))
    :Math.max(.2,Math.min(2,Number(S.zoomScale)||1));
  S.zoomScale=scale;
  frame.width=w;frame.height=ht;frame.style.width=w+'px';frame.style.height=ht+'px';
  frame.style.transform='scale('+scale+')';box.style.width=Math.floor(w*scale)+'px';box.style.height=Math.floor(ht*scale)+'px';
  syncZoomSelect(scale);
  $('viewport-note').textContent=w+' × '+ht+'  /  '+Math.round(scale*100)+'%';
}
function syncFrame(){
  if(S.mode==='edit'){syncBoard();return;}
  if(!S.view||!hasPage()||!frameReady)return;
  const signature=JSON.stringify(S.view.project)+JSON.stringify(S.view.pageHashes);
  if(frameProject!==S.id){
    frameProject=S.id;frameSignature=signature;framePage=S.pageId;frameRole=S.roleId;frameMode=S.mode;frameSession++;
    send('init',{project:project(),pages:S.view.pages,pageId:S.pageId,roleId:S.roleId,stateId:S.stateId,mode:S.mode});
  }else if(frameSignature!==signature){
    frameSignature=signature;framePage=S.pageId;frameRole=S.roleId;
    send('update',{project:project(),pages:S.view.pages,pageId:S.pageId,roleId:S.roleId});
  }else{
    if(framePage!==S.pageId){framePage=S.pageId;send('page',{pageId:S.pageId});}
    if(frameRole!==S.roleId){frameRole=S.roleId;send('role',{roleId:S.roleId});}
  }
  if(frameMode!==S.mode){frameMode=S.mode;send('mode',{mode:S.mode});}
  resizeCanvas();
  syncPins();
}
function findBoardEntryBySource(win){
  for(const entry of boardFrames.values()){if(entry.iframe?.contentWindow===win)return entry;}
  return null;
}
window.addEventListener('message',event=>{
  if(event.origin!=='null'||event.data?.channel!=='pm-proto-preview')return;
  const msg=event.data;
  const boardEntry=findBoardEntryBySource(event.source);
  if(boardEntry){
    if(msg.type==='ready'){if(!boardEntry.ready){boardEntry.ready=true;boardEntry.inited=false;syncBoardIframe(boardEntry);}return;}
    if(msg.session!==boardEntry.session||boardProject!==S.id)return;
    if(msg.type==='selection'&&S.mode==='edit'){
      const prevKey=(S.pageId||'')+'|'+(S.selection?.blockId||'')+'|'+(S.selection?.target?.label||'');
      const nextKey=boardEntry.pageId+'|'+(msg.blockId||'')+'|'+(msg.target?.label||'');
      const pageChanged=S.pageId!==boardEntry.pageId;
      if(prevKey!==nextKey)S.instruction='';
      S.activePinId=null;
      if(pageChanged){
        S.pageId=boardEntry.pageId;
        S.stateId=page()?.states[0]?.id||null;
      }
      for(const [pid] of boardFrames){if(pid!==boardEntry.pageId)sendToBoard(pid,'clear-selection');}
      S.selection={blockId:msg.blockId,copyId:msg.copyId,text:msg.text,fieldId:msg.fieldId,actionId:msg.actionId,target:msg.target||null,rect:msg.rect||null,pageHash:S.view.pageHashes[boardEntry.pageId]};
      if(pageChanged){renderNav();renderCanvas();}
      else{syncPins();renderDock();renderInspector();}
      $('float-pin-input')?.focus({preventScroll:true});
      notice(msg.target?.label?`[${page()?.title}] 已聚焦：${msg.target.label}`:`[${page()?.title}] 已选中区块 ${msg.blockId}`);
    }else if(msg.type==='selection-rect'&&S.mode==='edit'&&boardEntry.pageId===S.pageId&&S.selection){
      S.selection.rect=msg.rect||null;
      positionFloatPinBar();
    }else if(msg.type==='zoom-wheel'&&S.mode==='edit'){
      const fr=boardEntry.frameWrap.getBoundingClientRect(),sc=boardEntry.scale||S.zoomScale||1;
      const dy=msg.deltaMode===1?msg.deltaY*16:msg.deltaY;
      applyZoomFactor(Math.exp(-dy*0.0085),fr.left+msg.clientX*sc,fr.top+msg.clientY*sc,boardEntry.frameWrap);
    }else if(msg.type==='zoom-gesture'&&S.mode==='edit'){
      const fr=boardEntry.frameWrap.getBoundingClientRect(),sc=boardEntry.scale||S.zoomScale||1;
      applyZoomFactor(msg.factor||1,fr.left+msg.clientX*sc,fr.top+msg.clientY*sc,boardEntry.frameWrap);
    }else if(msg.type==='pan-wheel'&&S.mode==='edit'){
      stage.scrollLeft+=msg.deltaX||0;
      stage.scrollTop+=msg.deltaY||0;
    }else if(msg.type==='undo'&&S.mode==='edit'){
      performUndo();
    }else if(msg.type==='redo'&&S.mode==='edit'){
      performRedo();
    }else if(msg.type==='pin-click'&&S.mode==='edit'){
      focusPin(msg.pinId);
    }else if(msg.type==='overflow'&&boardEntry.pageId===S.pageId){
      const el=$('overflow-note');el.className='overflow-note '+(msg.overflow?'bad':'ok');
      el.replaceChildren(h('i'),msg.overflow?'横向溢出 '+msg.scrollWidth+' px':'布局正常');
    }else if(msg.type==='notice'){
      notice(msg.message,msg.kind);
    }
    return;
  }
  if(event.source!==frame.contentWindow)return;
  if(msg.type==='ready'){if(!frameReady){frameReady=true;frameProject=null;if(S.mode==='preview')syncFrame();}return;}
  if(msg.session!==frameSession||frameProject!==S.id||!hasPage())return;
  if(msg.type==='state'){
    const v=msg.state;
    if(!project().pages.some(p=>p.id===v.pageId)||!own(S.view.pages,v.pageId))return;
    if(v.pageId!==S.pageId){S.selection=null;S.instruction='';S.activePinId=null;}
    if(v.pageId!==S.pageId||v.roleId!==S.roleId||v.stateId!==S.stateId){
      S.pageId=v.pageId;S.roleId=v.roleId;S.stateId=v.stateId;framePage=v.pageId;frameRole=v.roleId;
      renderNav();renderCanvas();renderInspector();
    }
  }else if(msg.type==='notice')notice(msg.message||'预览模式 · 试填仅保留在本次画布',msg.kind);
  else if(msg.type==='zoom-wheel'&&S.mode==='preview'){
    const br=box.getBoundingClientRect(),sc=S.zoomScale||1;
    const dy=msg.deltaMode===1?msg.deltaY*16:msg.deltaY;
    applyZoomFactor(Math.exp(-dy*0.0085),br.left+msg.clientX*sc,br.top+msg.clientY*sc,box);
  }else if(msg.type==='zoom-gesture'&&S.mode==='preview'){
    const br=box.getBoundingClientRect(),sc=S.zoomScale||1;
    applyZoomFactor(msg.factor||1,br.left+msg.clientX*sc,br.top+msg.clientY*sc,box);
  }else if(msg.type==='overflow'){
    const el=$('overflow-note');el.className='overflow-note '+(msg.overflow?'bad':'ok');
    el.replaceChildren(h('i'),msg.overflow?'横向溢出 '+msg.scrollWidth+' px':'布局正常');
  }
});
function helloFrame(){frame.contentWindow?.postMessage({channel:'pm-proto-workbench',type:'hello'},'*');}
frame.addEventListener('load',()=>{frameReady=false;frameProject=null;helloFrame();});
helloFrame();
new ResizeObserver(resizeCanvas).observe(stage);

function reconcile(){
  const p=project();if(!p)return;
  if(!p.pages.some(x=>x.id===S.pageId))S.pageId=p.pages.find(x=>own(S.view.pages,x.id))?.id||p.pages[0]?.id||null;
  if(!p.roles.some(x=>x.id===S.roleId))S.roleId=p.roles[0]?.id||null;
  if(!page()?.states.some(x=>x.id===S.stateId))S.stateId=page()?.states[0]?.id||null;
  if(S.selection&&!S.view.blocks[S.pageId]?.includes(S.selection.blockId))S.selection=null;
  if(!S.tasks.some(t=>t.task.taskId===S.taskId))S.taskId=S.tasks[0]?.task.taskId||null;
}
async function refreshCurrent(opts={}){
  const seq=++refreshSeq,id=S.id;
  const list=await api('/api/projects');
  if(seq!==refreshSeq)return;
  S.projects=list;
  if(!id||!list.some(p=>p.id===id)){S.id=list[0]?.id||null;S.view=null;S.tasks=[];S.snapshots=[];S.pageId=null;S.selection=null;}
  const target=S.id;
  if(!target){renderAll();return;}
  const [view,tasks,snapshots]=await Promise.all([api('/api/projects/'+enc(target)),api('/api/projects/'+enc(target)+'/tasks'),api('/api/projects/'+enc(target)+'/snapshots')]);
  if(seq!==refreshSeq||target!==S.id)return;
  const newestReal=snapshots.find(s=>!String(s.reason||'').startsWith('恢复前备份：'))?.snapshotId||null;
  if(!opts.keepUndo&&newestReal&&newestReal!==S.lastRealSnapId){
    S.undoneIds.clear();
    S.redoStack=[];
  }
  S.lastRealSnapId=newestReal;
  S.view=view;S.tasks=tasks;S.snapshots=snapshots;reconcile();renderAll();
}
async function performUndo(){
  if(S.undoBusy||!S.id||!S.snapshots.length)return;
  const snap=S.snapshots.find(s=>!String(s.reason||'').startsWith('恢复前备份：')&&!S.undoneIds.has(s.snapshotId));
  if(!snap){toast('没有可撤销的历史记录');return;}
  S.undoBusy=true;
  try{
    const res=await api(pPath('/snapshots/'+enc(snap.snapshotId)+'/restore'),'POST',{confirm:true});
    S.undoneIds.add(snap.snapshotId);
    if(res.backupSnapshotId)S.redoStack.push({snapId:snap.snapshotId,backupId:res.backupSnapshotId,reason:snap.reason});
    S.selection=null;S.instruction='';send('clear-selection');
    await refreshCurrent({keepUndo:true});
    toast(`已撤销：${snap.reason}（⌘⇧Z 可重做）`,'success');
  }catch(error){toast(error.message||'撤销失败','error');}
  finally{S.undoBusy=false;}
}
async function performRedo(){
  if(S.undoBusy||!S.id)return;
  const item=S.redoStack.pop();
  if(!item){toast('没有可重做的记录');return;}
  S.undoBusy=true;
  try{
    await api(pPath('/snapshots/'+enc(item.backupId)+'/restore'),'POST',{confirm:true});
    S.undoneIds.delete(item.snapId);
    S.selection=null;S.instruction='';send('clear-selection');
    await refreshCurrent({keepUndo:true});
    toast(`已重做：${item.reason}`,'success');
  }catch(error){S.redoStack.push(item);toast(error.message||'重做失败','error');}
  finally{S.undoBusy=false;}
}
async function switchProject(id){
  if(!id||id===S.id)return;
  S.id=id;S.view=null;S.tasks=[];S.snapshots=[];S.pageId=null;S.roleId=null;S.stateId=null;S.selection=null;S.taskId=null;S.instruction='';S.pageInstruction='';S.tab='pins';S.activePinId=null;S.zoomMode='fit';
  S.undoneIds.clear();S.redoStack=[];S.lastRealSnapId=null;
  frameProject=null;clearBoard();
  renderAll();await refreshCurrent();
}
function selectPage(id){
  if(!project()?.pages.some(x=>x.id===id))return;
  if(S.pageId===id){renderInspector();if(S.mode==='edit')scrollToArtboard(id);return;}
  S.pageId=id;S.stateId=page()?.states[0]?.id||null;S.selection=null;S.instruction='';S.pageInstruction='';
  renderAll();
  if(S.mode==='edit'){scrollToArtboard(id);notice(hasPage()?'画板模式 · 直接点选任意页面元素进行编辑或钉批注':'该页面尚未生成');}
}
function unescapePrdText(raw){
  return String(raw||'')
    .replace(/<br\s*\/?>/gi,'\n')
    .replace(/\\([\\|`*_~\[\]#])/g,'$1')
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
}
function splitMdCells(line){
  const body=line.trim().replace(/^\|/,'').replace(/\|$/,'');
  const cells=[];let cur='',escaped=false;
  for(const ch of body){
    if(escaped){cur+='\\'+ch;escaped=false;continue;}
    if(ch==='\\'){escaped=true;continue;}
    if(ch==='|'){cells.push(unescapePrdText(cur.trim()));cur='';continue;}
    cur+=ch;
  }
  if(escaped)cur+='\\';
  cells.push(unescapePrdText(cur.trim()));
  return cells;
}
function renderPrdCell(text,colIndex){
  if(colIndex>0&&text==='是')return pill('必填','blue');
  if(colIndex>0&&text==='否')return pill('选填');
  if(colIndex>0&&text==='可编辑／可执行')return pill('可编辑','green');
  if(colIndex>0&&text==='只读／禁用')return pill('只读');
  if(colIndex>0&&(text==='隐藏'||text==='隐藏（未授权）'))return pill('隐藏','red');
  if(colIndex>0&&text==='已生成')return pill('已生成','green');
  if(colIndex>0&&text==='尚未生成')return pill('待生成','orange');
  return text;
}
function openPrdEditor(){
  const p=project();if(!p)return;
  const prd=p.prd||{};
  const bg=textarea(prd.background||p.rawRequirement||'',{rows:4,placeholder:'描述业务痛点、场景与背景'});
  const goals=textarea((prd.goals||[]).join('\n'),{rows:3,placeholder:'每行一条项目目标'});
  const inScope=textarea((prd.inScope||[]).join('\n'),{rows:3,placeholder:'每行一条本期包含的功能范围'});
  const outScope=textarea((prd.outOfScope||[]).join('\n'),{rows:2,placeholder:'每行一条本期暂不做的内容'});
  const rules=textarea((prd.businessRules||[]).join('\n'),{rows:4,placeholder:'每行一条业务计算口径、审批流转或状态规则'});
  const ac=textarea((prd.acceptanceCriteria||[]).join('\n'),{rows:4,placeholder:'每行一条 QA 验收标准或测试场景'});
  const splitLines=val=>val.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const revision=p.specRevision,id=S.id;
  const save=btn('保存文档说明',e=>run(async()=>{
    const patch={
      background:bg.value.trim(),
      goals:splitLines(goals.value),
      inScope:splitLines(inScope.value),
      outOfScope:splitLines(outScope.value),
      businessRules:splitLines(rules.value),
      acceptanceCriteria:splitLines(ac.value)
    };
    await api('/api/projects/'+enc(id)+'/prd','PATCH',{prd:patch,expectedSpecRevision:revision});
    closeModal();await refreshCurrent();toast('PRD 文档说明已更新并自动留快照','success');
  },e.currentTarget),'primary');
  openModal('编辑 PRD 文档说明',h('div',{},
    help('这里维护项目级文档说明；逐页模块详述由 AI 按画板同步维护，字段/动作权限表由右侧规则实时同源生成。'),
    field('需求背景',bg),
    field('项目目标（每行一条）',goals),
    field('本期包含范围（每行一条）',inScope),
    field('本期不做范围（每行一条）',outScope),
    field('核心业务与计算规则（每行一条）',rules),
    field('验收标准 / QA 清单（每行一条）',ac)
  ),[btn('取消',closeModal),save]);
}
function renderPrdBody(markdown){
  const body=h('div',{class:'prd-body'});
  const lines=String(markdown||'').split(/\r?\n/);
  const wrapCols=new Set(['状态','页面状态','报错提示','关联页面','规则','执行规则']);
  const tocItems=[];
  let i=0;
  while(i<lines.length){
    const raw=lines[i],trimmed=raw.trim();
    if(!trimmed){i++;continue;}
    if(trimmed.startsWith('# ')){body.append(h('h1',{},unescapePrdText(trimmed.slice(2))));i++;continue;}
    if(trimmed.startsWith('## ')){
      const title=unescapePrdText(trimmed.slice(3));
      const heading=h('h2',{},title);
      tocItems.push({title,el:heading});
      body.append(heading);i++;continue;
    }
    if(trimmed.startsWith('### ')){body.append(h('h3',{},unescapePrdText(trimmed.slice(4))));i++;continue;}
    if(trimmed.startsWith('#### ')){body.append(h('h4',{},unescapePrdText(trimmed.slice(5))));i++;continue;}
    if(trimmed.startsWith('> ')){body.append(h('blockquote',{},unescapePrdText(trimmed.slice(2))));i++;continue;}
    if(trimmed.startsWith('|')&&i+1<lines.length&&/^\|\s*---/.test(lines[i+1].trim())){
      const headers=splitMdCells(lines[i]);
      i+=2;
      const rows=[];
      while(i<lines.length&&lines[i].trim().startsWith('|')){rows.push(splitMdCells(lines[i]));i++;}
      const thead=h('thead',{},h('tr',{},headers.map(col=>h('th',{},col))));
      const tbody=h('tbody',{},rows.length
        ?rows.map(row=>h('tr',{},row.map((val,idx)=>h('td',{class:wrapCols.has(headers[idx])?'prd-wrap-cell':''},renderPrdCell(val,idx)))))
        :[h('tr',{},h('td',{colspan:String(headers.length)},'暂无记录'))]);
      body.append(h('div',{class:'prd-table-wrap'},h('table',{class:'prd-table'},thead,tbody)));
      continue;
    }
    if(/^\s*\d+\.\s+/.test(raw)){
      const ol=h('ol',{class:'prd-steps'});
      while(i<lines.length&&/^\s*\d+\.\s+/.test(lines[i])){
        ol.append(h('li',{},unescapePrdText(lines[i].replace(/^\s*\d+\.\s+/,''))));
        i++;
      }
      body.append(ol);continue;
    }
    if(/^\s*-\s+/.test(raw)){
      const ul=h('ul',{});
      while(i<lines.length&&/^\s*-\s+/.test(lines[i])){
        const sub=/^\s{2,}-\s+/.test(lines[i]);
        ul.append(h('li',{class:sub?'prd-sub-item':''},unescapePrdText(lines[i].replace(/^\s*-\s+/,''))));
        i++;
      }
      body.append(ul);continue;
    }
    body.append(h('p',{},unescapePrdText(trimmed)));
    i++;
  }
  return {body,tocItems};
}
async function loadLivePrd(){
  const targetId=S.id,p=project();
  const root=$('prd-view');
  if(!targetId||!p){root.replaceChildren();return;}
  const seq=++S.prdSeq,prevScroll=stage.scrollTop;
  try{
    const data=await api('/api/projects/'+enc(targetId)+'/prd');
    if(seq!==S.prdSeq||targetId!==S.id||S.mode!=='prd')return;
    S.prdText=data.markdown||'';
    const {body,tocItems}=renderPrdBody(S.prdText);
    const toolbar=h('div',{class:'prd-toolbar'},
      h('div',{class:'prd-toolbar-meta'},pill('同源实时 PRD','green'),h('span',{},'需求 v'+data.specRevision),h('span',{},'右侧改规则后此处自动刷新')),
      h('div',{class:'prd-toolbar-actions'},
        btn('编辑文档说明',openPrdEditor,'secondary sm'),
        btn('复制 Markdown',()=>copyText(S.prdText),'secondary sm'),
        btn('下载 PRD.md',()=>download('prd'),'primary sm',!canExport())));
    const toc=tocItems.length?h('nav',{class:'prd-toc','aria-label':'PRD 章节目录'},
      tocItems.map(item=>h('button',{type:'button',class:'prd-toc-btn',onclick:()=>item.el.scrollIntoView({behavior:'smooth',block:'start'})},item.title))
    ):null;
    root.replaceChildren(toolbar,toc,body);
    stage.scrollTop=prevScroll;
  }catch(error){
    if(seq!==S.prdSeq)return;
    root.replaceChildren(h('div',{class:'prd-body'},h('p',{},'无法加载实时 PRD：'+error.message)));
  }
}
function setPanMode(enabled){
  S.panMode=!!enabled;
  stage.classList.toggle('pan-mode',S.panMode&&S.mode==='edit');
  $('dock-pan')?.classList.toggle('active',S.panMode&&S.mode==='edit');
  $('dock-select')?.classList.toggle('active',!S.panMode&&S.mode==='edit');
}
function setMode(mode){
  S.mode=mode;
  if(mode!=='edit')setPanMode(false);
  if(mode==='prd'&&S.tab==='pins')S.tab='rules';
  $('mode-edit').setAttribute('aria-pressed',String(mode==='edit'));
  $('mode-preview').setAttribute('aria-pressed',String(mode==='preview'));
  $('mode-prd').setAttribute('aria-pressed',String(mode==='prd'));
  renderNav();
  if(mode==='prd'){
    renderCanvas();showTab(S.tab);
    notice('PRD 文档模式 · 右侧修改规则后左侧实时同步','success');
    return;
  }
  renderCanvas();showTab(S.tab);
  notice(mode==='edit'?'画板模式 · 拖空白处平移画布，点任意页面元素直接编辑或钉批注':'预览模式 · 可填写表单、切换角色与验证跳转');
}
function renderAll(){renderHeader();renderNav();renderCanvas();showTab(S.tab);}
function renderHeader(){
  const sel=$('project-select');
  sel.replaceChildren(...S.projects.map(p=>h('option',{value:p.id},p.title)));
  if(!S.projects.length)sel.append(h('option',{value:''},'尚无项目'));
  sel.value=S.id||'';sel.disabled=!S.projects.length;
  $('export-prd').disabled=!canExport();$('export-zip').disabled=!canExport();
  const count=S.tasks.filter(t=>t.status==='pending').length;$('task-count').textContent=count;$('task-count').hidden=!count;
  const tasksTab=$('tab-tasks');if(tasksTab)tasksTab.hidden=!S.tasks.length&&S.tab!=='tasks';
  syncPinBadge();
}
function navSvg(name){
  const paths={
    page:'<rect x="3" y="2" width="10" height="12" rx="1.6" stroke="currentColor" stroke-width="1.45"/><path d="M5.5 6h5M5.5 9h3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    req:'<path d="M3 4h10M3 8h10M3 12h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
    draft:'<path d="M8 2.2l1.3 3.7 3.7 1.3-3.7 1.3L8 12.2 6.7 8.5 3 7.2l3.7-1.3L8 2.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
    review:'<circle cx="8" cy="8" r="5.2" stroke="currentColor" stroke-width="1.45"/><circle cx="8" cy="8" r="1.8" stroke="currentColor" stroke-width="1.45"/>',
    tasks:'<rect x="2.5" y="3" width="11" height="10" rx="1.8" stroke="currentColor" stroke-width="1.45"/><path d="M5.5 7.5l1.6 1.6 3.4-3.4" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>',
    history:'<circle cx="8" cy="8" r="5.3" stroke="currentColor" stroke-width="1.45"/><path d="M8 5v3.2l2.2 1.3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>'
  };
  const wrap=document.createElement('span');
  wrap.className='nav-svg';
  wrap.setAttribute('aria-hidden','true');
  wrap.innerHTML='<svg width="15" height="15" viewBox="0 0 16 16" fill="none">'+(paths[name]||paths.page)+'</svg>';
  return wrap;
}
function navButton(label,icon,action,options={}){
  return h('button',{type:'button',class:'nav-item'+(options.active?' active':''),onclick:action,disabled:options.disabled},
    navSvg(icon),
    h('span',{class:'nav-label'},label),
    options.dot?h('span',{class:'nav-dot '+options.dot}):null,
    options.detail?h('small',{},options.detail):null);
}
function navSection(title,detail,...content){
  return h('div',{class:'nav-section'},h('div',{class:'nav-section-title'},h('span',{},title),detail?h('span',{},detail):null),h('div',{class:'nav-group'},content));
}
function renderNav(){
  const root=$('nav-content');root.replaceChildren();
  const p=project();
  if(!p){root.append(h('div',{class:'nav-empty'},'新建一个项目，或载入预置测试案例。'),btn('载入示例',()=>run(seedDemo),'secondary full'));return;}
  const used=Object.keys(S.view.pages).length;
  root.append(h('div',{class:'nav-project'},h('div',{class:'eyebrow'},'当前项目'),h('h2',{},p.title),h('div',{class:'nav-meta'},pill(p.viewport==='mobile'?'C 端':'B 端','blue'),h('span',{},'需求 v'+p.specRevision),h('span',{},used+'/'+p.pages.length+' 页'))));
  const pageRows=p.pages.map(item=>{
    const generated=own(S.view.pages,item.id),bad=own(S.view.pageErrors||{},item.id);
    return navButton(item.title,'page',()=>{if(S.mode==='prd'){S.mode='edit';if(S.pageId===item.id){renderAll();return;}}selectPage(item.id);},{active:item.id===S.pageId&&S.mode!=='prd',dot:generated?'done':bad?'bad':'pending',detail:generated?'':bad?'异常':'待生成'});
  });
  root.append(navSection('页面清单',String(p.pages.length),...(pageRows.length?pageRows:[h('div',{class:'nav-empty'},'暂无页面，可直接用 AI 技能生成')])));
  root.append(navSection('文档与版本','',
    navButton('实时 PRD','tasks',()=>setMode('prd'),{active:S.mode==='prd',detail:'v'+p.specRevision}),
    navButton('需求背景','req',openRequirement,{detail:p.rawRequirement.trim()?'已录入':'待补充'}),
    navButton('历史快照','history',()=>{S.inspectorOpen=true;if(S.mode==='preview')setMode('edit');else renderCanvas();showTab('history');},{detail:String(S.snapshots.length)})
  ));
}
function emptyCanvas(title,desc,...actions){
  $('canvas-empty').replaceChildren(h('div',{class:'empty-symbol','aria-hidden':'true'},h('span'),h('span'),h('span')),h('h2',{},title),h('p',{},desc),h('div',{class:'row wrap'},actions));
}
function renderCanvas(){
  const p=project(),current=page(),generated=hasPage(),isPrd=S.mode==='prd'&&!!p,isBoard=S.mode==='edit'&&!!p&&p.pages.length>0;
  const hideInspector=S.mode==='preview'||!S.inspectorOpen;
  document.querySelector('.workspace')?.classList.toggle('no-inspector',hideInspector);
  const inspBtn=$('inspector-toggle');
  if(inspBtn){
    inspBtn.hidden=S.mode==='preview';
    inspBtn.setAttribute('aria-pressed',String(S.inspectorOpen));
    inspBtn.title=S.inspectorOpen?'收起右侧栏':'展开右侧栏';
  }
  $('canvas-title').textContent=isPrd?(p.title+' · 实时 PRD'):isBoard?(p.title+' · 画板'):(current?.title||p?.title||'项目画布');
  $('canvas-kind').textContent=isPrd?'文档':isBoard?'画板':(current?'页面':'原型');$('version').textContent=p?'v'+p.specRevision:'';
  $('role-select').replaceChildren(...((p?.roles||[]).map(role=>h('option',{value:role.id},role.name))));
  if(!p?.roles.length)$('role-select').append(h('option',{value:''},'未定义'));
  $('role-select').value=S.roleId||'';$('role-select').disabled=!p?.roles.length;
  $('state-select').replaceChildren(...((current?.states||[]).map(st=>h('option',{value:st.id},st.label))));
  if(!current?.states.length)$('state-select').append(h('option',{value:''},'未定义'));
  $('state-select').value=S.stateId||'';$('state-select').disabled=isPrd||!generated||!current?.states.length;
  $('zoom-select').disabled=isPrd||(!generated&&!isBoard);
  document.querySelectorAll('[data-canvas-only]').forEach(el=>el.hidden=isPrd);
  $('mode-edit').setAttribute('aria-pressed',String(S.mode==='edit'));
  $('mode-preview').setAttribute('aria-pressed',String(S.mode==='preview'));
  $('mode-prd').setAttribute('aria-pressed',String(S.mode==='prd'));
  $('mode-edit').disabled=!p||!p.pages.length;$('mode-preview').disabled=!generated;$('mode-prd').disabled=!p;
  if(isPrd){
    boardStage.hidden=true;box.hidden=true;$('canvas-empty').hidden=true;$('prd-view').hidden=false;
    stage.classList.remove('pan-mode');
    $('viewport-note').textContent='Markdown / 同源 v'+p.specRevision;
    $('overflow-note').className='overflow-note ok';$('overflow-note').replaceChildren(h('i'),'实时同步');
    renderDock();
    loadLivePrd();
    return;
  }
  $('prd-view').hidden=true;
  if(isBoard){
    box.hidden=true;$('canvas-empty').hidden=true;boardStage.hidden=false;
    stage.classList.toggle('pan-mode',S.panMode);
    renderDock();
    syncBoard();
    return;
  }
  boardStage.hidden=true;
  stage.classList.remove('pan-mode');
  box.hidden=!generated;$('canvas-empty').hidden=generated;
  renderDock();
  if(generated){syncFrame();return;}
  $('viewport-note').textContent='—';$('overflow-note').className='overflow-note';$('overflow-note').replaceChildren(h('i'),' 未生成');
  if(!p)emptyCanvas('创建你的第一个项目','从一段原始需求，走到可评审、可交互的原型和同源 PRD。',btn('新建项目',newProject,'primary'),btn('载入示例',()=>run(seedDemo)));
  else if(!p.pages.length){
    const prompt=`请使用 pm-proto 技能帮我设计项目「${p.title}」(id: ${p.id}，${p.viewport==='mobile'?'C 端':'B 端'}) 的原型与同源 PRD。${p.rawRequirement.trim()?'需求背景：'+p.rawRequirement.trim():''}`;
    emptyCanvas('等待用 AI 生成首批页面','把下方一句话粘贴给 WorkBuddy 或 Antigravity，生成完成后此处会自动实时刷新。',
      btn('复制一句话给 WorkBuddy / Antigravity',()=>copyText(prompt),'primary'),
      btn('编辑需求背景',openRequirement,'secondary'));
  }else if(current&&S.view.pageErrors?.[current.id]){
    emptyCanvas('页面未通过结构校验',S.view.pageErrors[current.id].message+'。请从快照恢复合规版本，再发起局部修改。',btn('查看快照',()=>showTab('history')));
  }else if(current){
    const instruction=textarea(S.pageInstruction,{placeholder:'可选：补充本页布局或交互要求',rows:3,oninput:e=>S.pageInstruction=e.target.value});
    emptyCanvas('页面尚未生成','复制下方指令发给 WorkBuddy / Antigravity 生成本页原型，完成后自动刷新。',
      btn('复制一句话让 AI 生成本页',()=>copyText(`请使用 pm-proto 技能为项目「${p.title}」(id: ${p.id}) 生成页面「${current.title}」(id: ${current.id})。${S.pageInstruction.trim()?'附加要求：'+S.pageInstruction.trim():''}`),'primary'));
    $('canvas-empty').append(h('div',{class:'form-field'},instruction));
  }else emptyCanvas('选择页面','从左侧页面清单中选择需要查看的页面。');
}

function openModal(title,content,actions){
  const modal=$('modal');if(modal.open)modal.close();
  $('modal-title').textContent=title;$('modal-content').replaceChildren(content);$('modal-footer').replaceChildren(...actions);modal.showModal();
}
function closeModal(){$('modal').close();}
function newProject(){
  const title=input('',{placeholder:'例如：物料登记',maxlength:160,autofocus:true});
  const viewport=select([{value:'mobile',label:'C 端 · 375 px'},{value:'desktop',label:'B 端 · 1440 px'}],'mobile');
  const raw=textarea('',{placeholder:'简单写一下业务背景、角色和核心流程（可稍后补充）',rows:6});
  const save=btn('创建项目',e=>run(async()=>{
    if(!title.value.trim())throw new Error('请填写项目名称');
    const r=await api('/api/projects','POST',{title:title.value.trim(),viewport:viewport.value,rawRequirement:raw.value});
    closeModal();await switchProject(r.project.id);toast('项目已创建','success');
  },e.currentTarget),'primary');
  openModal('新建项目',h('div',{},field('项目名称',title),field('默认视口',viewport),field('需求背景',raw),help('只建立独立空项目，不会修改其他项目。')),[btn('取消',closeModal),save]);
}
async function seedDemo(){const r=await api('/api/projects/seed','POST',{});if(S.id===r.project.id)await refreshCurrent();else await switchProject(r.project.id);toast('示例项目已载入','success');}
function openRequirement(){
  const p=project();if(!p)return;
  const raw=textarea(p.rawRequirement,{rows:6,placeholder:'描述业务背景、使用角色与核心流程（会同步写入 PRD 开头）'});
  const constraints=textarea((p.confirmedConstraints||[]).join('\n'),{rows:5,placeholder:'每行一条已拍板的业务底线，例如：审批通过后整单锁定不可修改'});
  const revision=p.specRevision,id=S.id;
  const save=btn('保存',e=>run(async()=>{
    const list=constraints.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    await api('/api/projects/'+enc(id)+'/requirement','PATCH',{rawRequirement:raw.value,confirmedConstraints:list,expectedSpecRevision:revision});
    closeModal();await refreshCurrent();toast('需求背景与约束已同步到同源 PRD','success');
  },e.currentTarget),'primary');
  openModal('需求背景与业务约束',h('div',{},
    help('记录本项目的业务背景和已拍板的底线规则，会自动同步到同源 PRD 开头，并作为后续 AI 修改原型时的业务依据。'),
    field('需求背景',raw),
    field('已确认约束（每行一条）',constraints)
  ),[btn('取消',closeModal),save]);
}
async function copyText(text){
  try{await navigator.clipboard.writeText(text);toast('已复制','success');}
  catch{
    const area=textarea(text,{readonly:true,rows:10});
    openModal('复制内容',h('div',{},help('自动复制不可用，请手动复制选中的内容。'),area),[btn('关闭',closeModal)]);
    area.focus();area.select();
  }
}
function openExchange(){
  const c=S.config;if(!c)return;
  const target=h('div',{class:'selection-box'},h('strong',{},'客户端仅打开此文件夹'),h('div',{class:'code-label'},c.exchangeDir));
  openModal('客户端交换区',h('div',{},target,help('在 Antigravity 或 WorkBuddy 中打开 exchange 目录本身。不要打开它的父目录。任务单位于 inbox，客户端回包位于 outbox，工作台自动收包校验。'),h('div',{class:'group-title'},'工作区技能'),h('div',{class:'code-label'},c.skillPath),c.skillModified?help('现有技能有自定义修改，已保留。'):help('已随工作台自动初始化。'),help('也可以在任意支持文本对话的客户端中使用剪贴板任务。')),[btn('复制工作区路径',()=>copyText(c.exchangeDir)),btn('完成',closeModal,'primary')]);
}
async function createTask(type,options={}){
  if(!project()||S.taskCreating)return;
  S.taskCreating=true;
  try{await run(async()=>{
    const task=await api('/api/tasks','POST',{projectId:S.id,taskType:type,options});
    S.taskId=task.taskId;S.tab='tasks';await refreshCurrent();toast('任务已创建，请选择交接方式','success');
  });}finally{S.taskCreating=false;}
}
function openTask(id){S.taskId=id;showTab('tasks');}
async function patchRule(kind,id,patch){
  const revision=project().specRevision;
  try{
    await api(pPath('/'+kind+'/'+enc(id)),'PATCH',{patch,expectedSpecRevision:revision});
    await refreshCurrent();toast('同源规则已更新','success');
  }catch(error){toast(error.message,'error');await refreshCurrent();}
}
function accessControl(kind,rule){
  const optionList=Object.entries(ACCESS).map(([value,label])=>({value,label:kind==='actions'&&value==='editable'?'可执行':label}));
  return select(optionList,rule.roleAccess[S.roleId]||'hidden',{class:'permission-select','aria-label':rule.label+'权限',disabled:!S.roleId,onchange:e=>patchRule(kind,rule.id,{roleAccess:{[S.roleId]:e.target.value}})});
}
function editRule(kind,rule){
  const ruleProjectId=S.id,ruleRevision=project().specRevision;
  const label=input(rule.label,{maxlength:200});
  const note=textarea(kind==='fields'?rule.errorMessage||'':rule.rule||'',{rows:3});
  const content=h('div',{},h('div',{class:'code-label'},'规则 ID：'+rule.id),field(kind==='fields'?'字段名称':'动作名称',label));
  let requireCheck,validation,valueBox,minBox,maxBox,custom;
  if(kind==='fields'){
    requireCheck=h('input',{type:'checkbox',checked:rule.required});content.append(h('label',{class:'check-label'},requireCheck,'必填字段'));
    const val=rule.validation,known={'11位手机号':'phone-cn','手机号':'phone-cn','邮箱':'email','数字':'number','整数':'integer'};
    const formats=[['','无'],['phone-cn','手机号'],['email','邮箱'],['number','数字'],['integer','整数'],['length','固定长度'],['minLength','最小长度'],['maxLength','最大长度'],['range','数值范围'],['custom','自定义规则（需映射）']];
    const value=typeof val==='object'&&val?val.type:known[val]||(formats.some(pair=>pair[0]===val)?val:val?'custom':'');
    validation=select(formats.map(([value,label])=>({value,label})),value,{onchange:()=>toggle()});
    valueBox=input(typeof val==='object'?val.value??'':'',{type:'number',min:0});
    minBox=input(typeof val==='object'?val.min??'':'',{type:'number'});maxBox=input(typeof val==='object'?val.max??'':'',{type:'number'});
    custom=input(typeof val==='string'&&value==='custom'?val:'');
    const lengthRow=field('长度',valueBox),rangeRow=h('div',{class:'row'},field('最小值',minBox),field('最大值',maxBox)),customRow=field('校验说明',custom);
    function toggle(){lengthRow.hidden=!['length','minLength','maxLength'].includes(validation.value);rangeRow.hidden=validation.value!=='range';customRow.hidden=validation.value!=='custom';}
    content.append(field('格式校验',validation),lengthRow,rangeRow,customRow);toggle();
  }
  content.append(field(kind==='fields'?'格式错误提示':'动作执行说明',note));
  const save=btn('保存规则',e=>run(async()=>{
    if(!label.value.trim())throw new Error('名称不能为空');
    const patch={label:label.value.trim()};
    if(kind==='fields'){
      let val=validation.value;
      if(['length','minLength','maxLength'].includes(val)){
        if(valueBox.value===''||!Number.isInteger(Number(valueBox.value))||Number(valueBox.value)<0)throw new Error('请填写有效长度');
        val={type:val,value:Number(valueBox.value)};
      }else if(val==='range'){
        if(minBox.value===''&&maxBox.value==='')throw new Error('至少填写一个范围边界');
        const range={type:'range',...(minBox.value!==''?{min:Number(minBox.value)}:{}),...(maxBox.value!==''?{max:Number(maxBox.value)}:{})};
        if(range.min!==undefined&&range.max!==undefined&&range.min>range.max)throw new Error('最小值不能大于最大值');
        val=range;
      }else if(val==='custom')val=custom.value;
      patch.required=requireCheck.checked;patch.validation=val;patch.errorMessage=note.value;
    }else patch.rule=note.value;
    await api('/api/projects/'+enc(ruleProjectId)+'/'+kind+'/'+enc(rule.id),'PATCH',{patch,expectedSpecRevision:ruleRevision});
    closeModal();await refreshCurrent();toast('规则已保存','success');
  },e.currentTarget),'primary');
  openModal(kind==='fields'?'编辑字段规则':'编辑动作规则',content,[btn('取消',closeModal),save]);
}
function formatValidation(val){
  if(!val)return '';
  if(typeof val==='string')return ({'phone-cn':'11位手机号',email:'邮箱',number:'数字',integer:'整数'}[val]||val);
  if(val.type==='minLength')return '至少 '+val.value+' 个字符';
  if(val.type==='maxLength')return '最多 '+val.value+' 个字符';
  if(val.type==='length')return '固定 '+val.value+' 个字符';
  if(val.type==='range')return '数值范围 '+(val.min??'不限')+' - '+(val.max??'不限');
  return JSON.stringify(val);
}
function fieldRow(rule){
  const selected=S.selection?.fieldId===rule.id;
  const valText=formatValidation(rule.validation);
  const tip=[rule.label,rule.id,valText?'校验：'+valText:''].filter(Boolean).join(' · ');
  const reqBtn=h('button',{
    type:'button',
    class:'req-pill'+(rule.required?' active':''),
    title:rule.required?'当前必填，点击改为选填':'当前选填，点击设为必填',
    'aria-pressed':String(!!rule.required),
    onclick:()=>patchRule('fields',rule.id,{required:!rule.required})
  },'必');
  return h('div',{class:'rule-item'+(selected?' selected':'')},
    h('button',{type:'button',class:'rule-main',title:tip+'（点击编辑详情）',onclick:()=>editRule('fields',rule)},
      h('span',{class:'rule-title'},rule.label),
      valText?h('span',{class:'rule-dot','aria-hidden':'true'}):null
    ),
    reqBtn,
    accessControl('fields',rule)
  );
}
function actionRow(rule){
  const tip=[rule.label,rule.id,rule.rule||''].filter(Boolean).join(' · ');
  return h('div',{class:'rule-item'},
    h('button',{type:'button',class:'rule-main',title:tip+'（点击编辑详情）',onclick:()=>editRule('actions',rule)},
      h('span',{class:'rule-title'},rule.label),
      rule.rule?h('span',{class:'rule-dot','aria-hidden':'true'}):null
    ),
    accessControl('actions',rule)
  );
}
async function saveCopy(){
  const selected=S.selection;
  if(!selected?.copyId)return;
  await run(async()=>{
    await api(pPath('/copy'),'PATCH',{pageId:S.pageId,copyId:selected.copyId,text:selected.text,expectedPageHash:selected.pageHash});
    await refreshCurrent();if(S.selection===selected)selected.pageHash=S.view.pageHashes[S.pageId];toast('仅目标文案已更新','success');
  });
}
function buildSinglePrompt(p,current,chosen,note){
  const focus=chosen.target?.label?`，聚焦元素：${chosen.target.label}`:'';
  return `请使用 pm-proto 技能局部修改原型：项目「${p.title}」(id: ${p.id})，页面「${current.title}」(id: ${current.id})，区块 ${chosen.blockId}${focus}。修改要求：${note}`;
}
function buildBatchPinsPrompt(p,pins){
  const lines=pins.map((pin,idx)=>{
    const pgTitle=p.pages.find(item=>item.id===pin.pageId)?.title||pin.pageTitle||pin.pageId;
    const loc=`页面 ${pgTitle}(${pin.pageId}) / 区块 ${pin.blockId}`+(pin.targetLabel?` / ${pin.targetLabel}`:'');
    return `${idx+1}. [${loc}]\n   修改要求：${pin.note}`;
  });
  return [
    `请使用 pm-proto 技能批量修改项目「${p.title}」(id: ${p.id})，共 ${pins.length} 处画布批注：`,
    '',
    ...lines,
    '',
    '执行约定：请先 inspect 核对当前页面与规则，严格按 pm-proto 五级最小影响面边界执行（纯规则改动走 update-field/action；同一区块的多条批注合并为一次 replace-block），完成后按 4 行回执汇报。'
  ].join('\n');
}
function openCopyModal(){
  const selected=S.selection;if(!selected?.copyId)return;
  const txt=textarea(selected.text,{rows:4,autofocus:true});
  const save=btn('保存文案',e=>run(async()=>{
    await api(pPath('/copy'),'PATCH',{pageId:S.pageId,copyId:selected.copyId,text:txt.value,expectedPageHash:selected.pageHash});
    selected.text=txt.value;closeModal();await refreshCurrent();
    if(S.selection===selected)selected.pageHash=S.view.pageHashes[S.pageId];
    toast('仅目标文案已更新','success');
  },e.currentTarget),'primary');
  openModal('修改精确文案',h('div',{},h('div',{class:'code-label'},selected.copyId),field('文案内容',txt)),[btn('取消',closeModal),save]);
}
function positionFloatPinBar(){
  const wrap=$('float-pin-wrap');
  if(!wrap)return;
  const chosen=S.selection;
  if(S.mode!=='edit'||!chosen||!chosen.rect){wrap.hidden=true;return;}
  const entry=boardFrames.get(S.pageId);
  if(!entry?.frameWrap){wrap.hidden=true;return;}
  const scale=entry.scale||1;
  const stageRect=stage.getBoundingClientRect();
  const frameRect=entry.frameWrap.getBoundingClientRect();
  const r=chosen.rect;
  const elLeft=(frameRect.left-stageRect.left)+stage.scrollLeft+r.left*scale;
  const elTop=(frameRect.top-stageRect.top)+stage.scrollTop+r.top*scale;
  const elWidth=r.width*scale;
  const elHeight=r.height*scale;
  wrap.hidden=false;
  const barW=wrap.offsetWidth||340;
  const barH=wrap.offsetHeight||42;
  const maxLeft=Math.max(12,stage.scrollWidth-barW-12);
  const left=Math.max(12,Math.min(maxLeft,Math.round(elLeft+elWidth/2-barW/2)));
  let top=Math.round(elTop-barH-12);
  if(top<10)top=Math.round(elTop+elHeight+12);
  wrap.style.left=left+'px';
  wrap.style.top=top+'px';
}
function renderTableScopeBar(tableCtx){
  const el=$('float-table-scope');
  if(!el)return;
  if(!tableCtx){el.hidden=true;el.replaceChildren();return;}
  const items=[];
  if(tableCtx.hasAction)items.push(['action','按钮']);
  if(tableCtx.isHeader){
    items.push(['th','表头'],['col',`第 ${tableCtx.col} 列（整列）`],['tr','表头行'],['table','整表']);
  }else{
    items.push(['td','单元格'],['tr',`第 ${tableCtx.row} 行`],['col',`第 ${tableCtx.col} 列`],['table','整表']);
  }
  el.replaceChildren(...items.map(([scope,label])=>
    h('button',{
      type:'button',
      class:'float-scope-btn'+(tableCtx.scope===scope?' active':''),
      onclick:()=>{send('set-table-scope',{scope});$('float-pin-input')?.focus({preventScroll:true});}
    },label)
  ));
  el.hidden=false;
}
function renderDock(){
  const wrap=$('canvas-dock-wrap');
  const floatWrap=$('float-pin-wrap');
  if(!wrap)return;
  const p=project(),current=page(),generated=hasPage();
  const visible=!!p&&generated&&S.mode!=='prd';
  wrap.hidden=!visible;
  if(!visible){if(floatWrap)floatWrap.hidden=true;return;}
  const chosen=S.selection,blocks=S.view.blocks[current.id]||[],pins=projectPins();
  const inEdit=S.mode==='edit';
  $('dock-select').classList.toggle('active',inEdit&&!S.panMode);
  $('dock-pan')?.classList.toggle('active',inEdit&&S.panMode);
  if($('dock-pan'))$('dock-pan').disabled=!inEdit;
  $('dock-delete').disabled=!inEdit||!chosen||blocks.length<=1;
  $('dock-copy-pins').hidden=!pins.length;
  $('dock-pins-count').textContent=String(pins.length);
  $('dock-preview-label').textContent=inEdit?'试跑预览':'返回画板';
  if(floatWrap){
    if(inEdit&&chosen){
      renderTableScopeBar(chosen.target?.tableCtx||null);
      const inputEl=$('float-pin-input');
      if(inputEl){
        if(inputEl.value!==S.instruction)inputEl.value=S.instruction;
        const shortName=chosen.target?.label||('区块 '+chosen.blockId);
        inputEl.placeholder=shortName.length>18?`改「${shortName.slice(0,18)}…」`:`改「${shortName}」…`;
      }
      $('float-pin-submit')?.classList.toggle('has-text',!!S.instruction.trim());
      positionFloatPinBar();
    }else{
      floatWrap.hidden=true;
    }
  }
}
function addCurrentPin(){
  const p=project(),current=page(),chosen=S.selection;
  if(!p||!current||!chosen){toast('请先在画布中点选元素或区块','error');return;}
  const note=S.instruction.trim();
  if(!note){$('float-pin-input')?.focus({preventScroll:true});toast('请先输入修改要求','error');return;}
  const pin={
    id:'pin-'+Date.now()+'-'+Math.random().toString(36).slice(2,6),
    pageId:current.id,
    pageTitle:current.title,
    blockId:chosen.blockId,
    targetLabel:chosen.target?.label||'',
    targetKind:chosen.target?.kind||'',
    colIndex:typeof chosen.target?.colIndex==='number'?chosen.target.colIndex:null,
    domPath:chosen.target?.domPath||null,
    ratio:chosen.target?.ratio||{x:0.992,y:0.01},
    note
  };
  const next=[...projectPins(),pin];
  S.activePinId=pin.id;
  S.instruction='';
  S.selection=null;
  S.tab='pins';
  if($('float-pin-input'))$('float-pin-input').value='';
  $('float-pin-submit')?.classList.remove('has-text');
  send('clear-selection');
  setProjectPins(next);
  showTab('pins');
  toast(`已钉入第 ${next.length} 条批注，可继续点选下一处`,'success');
}
function focusPin(pinId){
  const p=project(),pin=projectPins().find(item=>item.id===pinId);
  if(!p||!pin)return;
  S.activePinId=pin.id;
  const needPageSwitch=S.pageId!==pin.pageId;
  const needModeSwitch=S.mode!=='edit';
  if(needPageSwitch){S.pageId=pin.pageId;S.stateId=page()?.states[0]?.id||null;S.instruction='';}
  if(needModeSwitch)S.mode='edit';
  S.selection={
    blockId:pin.blockId,copyId:null,text:'',fieldId:null,actionId:null,
    target:pin.targetLabel?{kind:pin.targetKind||'',colIndex:typeof pin.colIndex==='number'?pin.colIndex:null,label:pin.targetLabel,domPath:pin.domPath,ratio:pin.ratio}:null,
    pageHash:S.view.pageHashes[pin.pageId]
  };
  S.tab='pins';
  if(needPageSwitch||needModeSwitch)renderAll();
  else{renderDock();showTab('pins');}
  if(S.mode==='edit')scrollToArtboard(pin.pageId);
  send('set-selection',{blockId:pin.blockId,domPath:pin.domPath||null,targetLabel:pin.targetLabel||'',targetKind:pin.targetKind||'',colIndex:typeof pin.colIndex==='number'?pin.colIndex:null});
  syncPins();
  notice('已定位批注：'+(pin.targetLabel||pin.blockId));
}
function removePin(pinId){
  setProjectPins(projectPins().filter(item=>item.id!==pinId));
}
function renderPinList(){
  const p=project(),pins=projectPins();
  if(!p||!pins.length)return null;
  const items=pins.map((pin,idx)=>{
    const pgTitle=p.pages.find(item=>item.id===pin.pageId)?.title||pin.pageTitle||pin.pageId;
    const isOtherPage=pin.pageId!==S.pageId;
    const head=h('div',{class:'pin-head'},
      h('span',{class:'pin-badge'},String(idx+1)),
      h('span',{class:'pin-loc'},(isOtherPage?pgTitle+' · ':'')+(pin.targetLabel||pin.blockId)),
      h('button',{type:'button',class:'pin-del','aria-label':'删除此批注',title:'移除批注',onclick:e=>{e.stopPropagation();removePin(pin.id);}},'×')
    );
    return h('div',{class:'pin-item'+(pin.id===S.activePinId?' active':''),onclick:()=>focusPin(pin.id)},
      head,
      h('div',{class:'pin-note'},pin.note)
    );
  });
  const card=h('div',{class:'pin-card'},
    h('div',{class:'pin-list'},items),
    h('div',{class:'pin-footer'},
      btn('复制给 AI',()=>copyText(buildBatchPinsPrompt(p,pins)),'primary full'),
      btn('清空清单',()=>{setProjectPins([]);toast('批注清单已清空');},'subtle sm')
    )
  );
  return section('待发批注清单',card,`${pins.length} 处`);
}
function confirmRemoveBlock(blockId){
  const current=page();if(!current||!blockId)return;
  const pageHash=S.view.pageHashes[current.id];
  const pruneCheck=h('input',{type:'checkbox',checked:true});
  const confirmBtn=btn('确认删除区块',e=>run(async()=>{
    const res=await api(pPath('/blocks/remove'),'POST',{pageId:current.id,blockId,expectedPageHash:pageHash,pruneRules:pruneCheck.checked});
    S.selection=null;S.instruction='';
    const restPins=projectPins().filter(item=>!(item.pageId===current.id&&item.blockId===blockId));
    if(restPins.length!==projectPins().length){
      if(restPins.length)S.pinsByProject[S.id]=restPins;else delete S.pinsByProject[S.id];
      savePinsStore();
    }
    closeModal();await refreshCurrent();
    const cleaned=(res.prunedFields?.length||0)+(res.prunedActions?.length||0)+(res.unlinkedFields?.length||0)+(res.unlinkedActions?.length||0);
    toast(cleaned?`已删除区块 ${blockId}，并同步清理 ${cleaned} 项关联规则`:`已删除区块 ${blockId}，可在快照一键恢复`,'success');
  },e.currentTarget),'primary');
  openModal('删除区块',h('div',{},
    h('p',{},`将从页面「${current.title}」精准删除区块 ${blockId}，其他区块字节保持原样。`),
    h('label',{class:'check-label'},pruneCheck,'同步清理仅在该区块使用的字段与动作关联（保持 PRD 一致）'),
    help('删除前将自动保存「页面 HTML + 需求规则」成对快照，随时可在「快照」标签一键恢复。')
  ),[btn('取消',closeModal),confirmBtn]);
}
function renderPinsTab(){
  const p=project();
  if(!p)return h('p',{class:'inspector-empty'},'选择或创建项目后可在这里管理批注。');
  const list=renderPinList();
  if(list)return h('div',{},list);
  return h('div',{class:'pins-empty'},
    h('strong',{},'暂无待发批注'),
    h('span',{},'在画板上点选任意元素、行或列，在上方悬浮条输入修改要求后点图钉，即可汇总到这里一键复制给 AI。')
  );
}
function renderRules(){
  const p=project(),current=page();
  if(!p)return h('p',{class:'inspector-empty'},'选择或创建一个项目后，这里将显示页面规则。');
  if(!current)return h('div',{},section('项目规则',h('div',{},help(p.pages.length?'请选择页面。':'请先在对话中用 pm-proto 技能生成页面，完成后自动显示字段与动作规则。'),btn('需求背景',openRequirement,'secondary full'))));
  const fields=Object.values(p.fields).filter(rule=>rule.pages.includes(current.id));
  const actions=Object.values(p.actions).filter(rule=>!rule.pages||rule.pages.includes(current.id));
  const role=p.roles.find(r=>r.id===S.roleId);
  const questions=(p.openQuestions||[]).filter(q=>typeof q==='string'||!q.pages?.length||q.pages.includes(current.id));
  return h('div',{},
    section('页面字段',fields.length?h('div',{class:'rule-list'},fields.map(fieldRow)):help('本页暂无绑定字段。'),role?.name||''),
    section('动作权限',actions.length?h('div',{class:'rule-list'},actions.map(actionRow)):help('本页暂无绑定动作。'),role?.name||''),
    questions.length?section('待确认问题',questions.map(q=>help('• '+(typeof q==='string'?q:q.question)))):null
  );
}

function taskTitle(record){const task=record.task;const target=task.baseVersion.pageId?project()?.pages.find(p=>p.id===task.baseVersion.pageId)?.title||task.baseVersion.pageId:null;return TYPE[task.taskType]+(target?' · '+target:'');}
function taskGroupKey(record){const t=record.task;return [t.taskType,t.baseVersion.pageId||'',t.baseVersion.blockId||'',(t.instruction||'').trim()].join('|');}
function registerDeviation(){
  const note=textarea('',{rows:5,placeholder:'记录当前原型仍存在的差异或待处理问题'});
  const save=btn('登记偏差',e=>run(async()=>{
    await api(pPath('/deviations'),'POST',{note:note.value,pageId:S.pageId,expectedSpecRevision:project().specRevision});
    closeModal();await refreshCurrent();toast('偏差已登记到同源 PRD','success');
  },e.currentTarget),'primary');
  openModal('登记 [!] 偏差',h('div',{},help('保留当前正式版本，不自动回滚。偏差会出现在待确认问题及 PRD 中。'),field('偏差说明',note)),[btn('取消',closeModal),save]);
}
function taskError(record){
  const error=record.error;if(!error)return null;
  const key=taskGroupKey(record);
  let count=0;
  const index=S.tasks.findIndex(r=>r.task.taskId===record.task.taskId);
  for(const item of S.tasks.slice(Math.max(0,index))){
    if(taskGroupKey(item)!==key)continue;
    if(item.status==='applied')break;
    count+=item.failureCount||(['conflict','rejected'].includes(item.status)?1:0);
  }
  const detail=error.details?h('details',{},h('summary',{},'查看差异详情'),h('pre',{},JSON.stringify(error.details,null,2))):null;
  return h('div',{class:'task-error'},h('strong',{},error.message||'回包未通过'),h('div',{class:'code-label'},error.code||''),detail,
    count>=2&&!S.dismissed.has(key)?h('div',{},h('p',{},'同一修改要求已连续失败 '+count+' 次，建议先保留当前版或查看快照。'),
      h('div',{class:'task-actions'},btn('保留当前版',()=>{S.dismissed.add(key);renderInspector();},'secondary sm'),btn('查看快照',()=>showTab('history'),'secondary sm'),btn('登记偏差',registerDeviation,'secondary sm'))):null);
}
function draftForm(record){
  let state=S.drafts.get(record.task.taskId);
  const spec=record.draftSpec;
  if(!state){
    state={roles:new Set(spec.roles.map(x=>x.id)),pages:new Set(spec.pages.map(x=>x.id)),fields:new Set(Object.keys(spec.fields)),actions:new Set(Object.keys(spec.actions)),openQuestions:new Set(spec.openQuestions.map(x=>x.id)),constraints:project()?.confirmedConstraints.join('\n')||''};
    S.drafts.set(record.task.taskId,state);
  }
  return state;
}
function selectedSpec(record,form){
  const draft=structuredClone(record.draftSpec);
  draft.roles=draft.roles.filter(x=>form.roles.has(x.id));draft.pages=draft.pages.filter(x=>form.pages.has(x.id));
  const roles=new Set(draft.roles.map(x=>x.id)),pages=new Set(draft.pages.map(x=>x.id));
  draft.fields=Object.fromEntries(Object.entries(draft.fields).filter(([id,r])=>form.fields.has(id)&&r.pages.some(p=>pages.has(p))).map(([id,r])=>[id,{...r,pages:r.pages.filter(p=>pages.has(p)),roleAccess:Object.fromEntries(Object.entries(r.roleAccess).filter(([role])=>roles.has(role)))}]));
  draft.actions=Object.fromEntries(Object.entries(draft.actions).filter(([id,r])=>form.actions.has(id)&&(!r.pages||r.pages.some(p=>pages.has(p)))).map(([id,r])=>[id,{...r,...(r.pages?{pages:r.pages.filter(p=>pages.has(p))}:{}),roleAccess:Object.fromEntries(Object.entries(r.roleAccess).filter(([role])=>roles.has(role)))}]));
  draft.openQuestions=draft.openQuestions.filter(q=>form.openQuestions.has(q.id)).map(q=>({...q,pages:q.pages.filter(p=>pages.has(p))}));
  return draft;
}
function draftCard(record){
  const spec=record.draftSpec,form=draftForm(record);
  if(record.approval)return h('div',{class:'task-success'},'已确认立项 · 需求 v'+record.approval.specRevision);
  const stale=project()?.specRevision!==record.task.baseVersion.specRevision||project()?.pages.length>0;
  function group(key,title,items,label){
    return h('div',{},h('div',{class:'group-title'},title+'（'+items.length+'）'),
      items.length?items.map(item=>h('label',{class:'draft-line'},h('input',{type:'checkbox',checked:form[key].has(item.id),onchange:e=>{if(e.target.checked)form[key].add(item.id);else form[key].delete(item.id);},disabled:stale}),h('span',{},label(item),h('small',{},item.id)))):help('无'));
  }
  const constraints=textarea(form.constraints,{rows:3,placeholder:'每行一条 PM 已确认的约束（可选）',oninput:e=>form.constraints=e.target.value,disabled:stale});
  const approve=btn('确认选中草案',e=>run(async()=>{
    const draftSpec=selectedSpec(record,form);
    if(!draftSpec.pages.length)throw new Error('至少选择一个页面');
    await api(tPath(record.task.taskId,'/approve'),'POST',{draftSpec,confirmedConstraints:form.constraints.split('\n').map(s=>s.trim()).filter(Boolean)});
    await refreshCurrent();toast('需求已立项，可生成页面','success');
  },e.currentTarget),'primary full',stale);
  return h('div',{},h('div',{class:'group-title'},'待确认初稿 · 草案 v'+record.draftRevision),help(stale?'正式需求已变化，当前草案不可直接覆盖。':'勾选需要立项的内容。取消页面或角色会移除其相应绑定，尚未确认问题可保留。'),
    group('roles','角色',spec.roles,x=>x.name),group('pages','页面',spec.pages,x=>x.title),
    group('fields','字段',Object.values(spec.fields),x=>x.label+(x.required?' · 必填':'')),
    group('actions','动作',Object.values(spec.actions),x=>x.label),
    group('openQuestions','待确认问题',spec.openQuestions,x=>x.question+' / '+x.options.join('、')),
    field('已确认约束',constraints),approve,btn('发起盲审',()=>createTask('blind-review',{draftTaskId:record.task.taskId}),'secondary full',stale));
}
function issueCard(record,issue){
  const statusText=issue.status==='adopted'?'已采纳':issue.status==='dismissed'?'已忽略':issue.staleWarning?'草案已变更':'待确认';
  const key=record.task.taskId+'/'+issue.id;
  if(!S.issues.has(key))S.issues.set(key,{constraint:'',allowStale:false,type:'none',fieldId:'',actionId:'',roleId:S.roleId||'',value:'editable',required:true});
  const form=S.issues.get(key),p=project();
  const head=h('div',{class:'row between'},pill(issue.severity==='high'?'高优先级':issue.severity==='medium'?'中优先级':'低优先级',issue.severity==='high'?'red':'orange'),pill(statusText,issue.status==='adopted'?'green':''));
  const content=h('div',{class:'issue'},head,h('h4',{},issue.question),h('p',{},'建议：'+issue.suggestedRule),help('关联页面：'+issue.pages.map(id=>p.pages.find(page=>page.id===id)?.title||id).join('、')));
  if(issue.status!=='pending')return content;
  if(!p.pages.length){content.append(help('先确认需求初稿，再逐条采纳意见。'));return content;}
  const constraint=textarea(form.constraint,{placeholder:'填写你确认后的业务规则',rows:3,oninput:e=>form.constraint=e.target.value});
  const types=[{value:'none',label:'仅记录业务约束'},{value:'field-required',label:'同时调整字段必填'},{value:'field-access',label:'同时调整字段权限'},{value:'action-access',label:'同时调整动作权限'}];
  const type=select(types,form.type,{onchange:e=>{form.type=e.target.value;renderInspector();}});
  content.append(field('确认规则',constraint),field('同步规则',type));
  if(form.type.startsWith('field')){
    const opts=Object.values(p.fields).map(f=>({value:f.id,label:f.label}));if(!opts.some(o=>o.value===form.fieldId))form.fieldId=opts[0]?.value||'';
    content.append(field('字段',select(opts,form.fieldId,{onchange:e=>form.fieldId=e.target.value})));
  }
  if(form.type==='action-access'){
    const opts=Object.values(p.actions).map(a=>({value:a.id,label:a.label}));if(!opts.some(o=>o.value===form.actionId))form.actionId=opts[0]?.value||'';
    content.append(field('动作',select(opts,form.actionId,{onchange:e=>form.actionId=e.target.value})));
  }
  if(form.type==='field-required')content.append(h('label',{class:'check-label'},h('input',{type:'checkbox',checked:form.required,onchange:e=>form.required=e.target.checked}),'设为必填'));
  if(form.type.endsWith('access')){
    const opts=p.roles.map(r=>({value:r.id,label:r.name}));if(!opts.some(o=>o.value===form.roleId))form.roleId=opts[0]?.value||'';
    content.append(field('角色',select(opts,form.roleId,{onchange:e=>form.roleId=e.target.value})),field('权限',select(Object.entries(ACCESS).map(([value,label])=>({value,label})),form.value,{onchange:e=>form.value=e.target.value})));
  }
  content.append(h('label',{class:'check-label'},h('input',{type:'checkbox',checked:form.allowStale,onchange:e=>form.allowStale=e.target.checked}),'如版本有变化，我已重新核对'));
  content.append(h('div',{class:'task-actions'},btn('采纳规则',e=>run(async()=>{
    if(!form.constraint.trim())throw new Error('请填写确认后的规则');
    let patch;
    if(form.type==='field-required'||form.type==='field-access'){
      if(!own(p.fields,form.fieldId))throw new Error('请选择字段');
      const fields=structuredClone(p.fields);
      if(form.type==='field-required')fields[form.fieldId].required=form.required;
      else{if(!form.roleId)throw new Error('请选择角色');fields[form.fieldId].roleAccess[form.roleId]=form.value;}
      patch={fields};
    }else if(form.type==='action-access'){
      if(!own(p.actions,form.actionId)||!form.roleId)throw new Error('请选择动作和角色');
      const actions=structuredClone(p.actions);actions[form.actionId].roleAccess[form.roleId]=form.value;patch={actions};
    }
    await api(tPath(record.task.taskId,'/issues/'+enc(issue.id)+'/adopt'),'POST',{confirmedConstraint:form.constraint,expectedSpecRevision:p.specRevision,allowStale:form.allowStale,...(patch?{patch}:{})});
    await refreshCurrent();toast('意见已采纳','success');
  },e.currentTarget),'primary sm'),btn('忽略',e=>run(async()=>{await api(tPath(record.task.taskId,'/issues/'+enc(issue.id)+'/dismiss'),'POST',{});await refreshCurrent();},e.currentTarget),'secondary sm')));
  return content;
}
function renderTaskDetails(record){
  const task=record.task,root=h('div',{});
  root.append(h('div',{class:'task-detail'},h('h4',{},taskTitle(record)),h('div',{class:'code-label'},task.taskId),task.instruction?help(task.instruction):null,status(record),
    h('div',{class:'task-actions'},
      btn('复制任务',e=>run(async()=>copyText((await api(tPath(task.taskId,'/clipboard'))).text),e.currentTarget),'primary sm'),
      btn('写入收发箱',e=>run(async()=>{const r=await api(tPath(task.taskId,'/publish'),'POST',{});S.published.set(task.taskId,r.filePath);renderInspector();toast('任务单已写入 inbox','success');},e.currentTarget),'secondary sm'),
      btn('交换区',openExchange,'link')),
    S.published.has(task.taskId)?h('div',{class:'code-label'},S.published.get(task.taskId)):null));
  if(record.status!=='applied'){
    const reply=textarea(S.replies.get(task.taskId)||'',{rows:7,placeholder:'粘贴 AI 客户端的完整回复（JSON 或 Markdown 围栏）',oninput:e=>S.replies.set(task.taskId,e.target.value),'aria-label':'粘贴回包'});
    root.append(field('粘贴回包',reply),btn('校验并提交',e=>run(async()=>{
      if(!reply.value.trim())throw new Error('请粘贴客户端回包');
      try{await api(tPath(task.taskId,'/result'),'POST',{rawInput:reply.value});S.replies.delete(task.taskId);toast('回包已通过校验','success');}
      catch(error){toast(error.message,'error');}
      await refreshCurrent();
    },e.currentTarget),'primary full',record.status==='conflict'),taskError(record));
    if(record.status==='conflict')root.append(btn('按当前版本重新发任务',()=>createTask(task.taskType,{pageId:task.baseVersion.pageId,blockId:task.baseVersion.blockId,instruction:task.instruction}),'secondary full'));
  }else if(task.taskType==='init-draft')root.append(draftCard(record));
  else if(task.taskType==='blind-review'){
    root.append(h('div',{class:'task-success'},'盲审已返回，意见尚未自动写入正式需求。'));
    root.append(...(record.issueCards||[]).map(issue=>issueCard(record,issue)));
  }else root.append(h('div',{class:'task-success'},record.changed?'已通过门禁并写入正式版本':'回包与当前版本一致，无需重复修改',record.snapshotId?h('div',{class:'code-label'},record.snapshotId):null),btn('查看页面',()=>selectPage(task.baseVersion.pageId),'secondary full'));
  return root;
}
function renderTasks(){
  if(!project())return h('p',{class:'inspector-empty'},'选择项目后创建 AI 任务。');
  const list=S.tasks.map(record=>h('button',{type:'button',class:'task-item'+(S.taskId===record.task.taskId?' active':''),onclick:()=>openTask(record.task.taskId)},h('div',{class:'row between'},h('strong',{},taskTitle(record)),status(record)),h('small',{},dateText(record.createdAt)+' / '+record.task.taskId.slice(-8))));
  const record=selectedRecord();
  return h('div',{},section('任务交接',h('div',{},help('通过剪贴板或独立交换区使用你现有的 AI 客户端。'),list.length?list:h('div',{class:'inspector-empty'},'尚无任务，从左侧需求流程或选中区块发起。')),String(S.tasks.length)),record?section('当前任务',renderTaskDetails(record)):null);
}
function restoreSnapshot(snapshot){
  const save=btn('确认恢复',e=>run(async()=>{
    await api(pPath('/snapshots/'+enc(snapshot.snapshotId)+'/restore'),'POST',{confirm:true});
    S.selection=null;closeModal();await refreshCurrent();toast('已恢复页面与规则，当前版本已另行备份','success');
  },e.currentTarget),'primary');
  openModal('恢复成对快照',h('div',{},h('p',{},snapshot.reason),help('将同时恢复页面 HTML 和需求规则至 v'+snapshot.specRevision+'。恢复前保留当前版本；恢复前未完成的 AI 任务会失效。')),[btn('取消',closeModal),save]);
}
function renderHistory(){
  if(!project())return h('p',{class:'inspector-empty'},'选择项目后查看快照。');
  return h('div',{},section('版本快照',h('div',{},help('每次正式变更前自动备份页面与需求规则。不自动回滚。'),btn('手动创建快照',e=>run(async()=>{await api(pPath('/snapshots'),'POST',{reason:'PM 手动备份'});await refreshCurrent();toast('快照已创建','success');},e.currentTarget),'secondary full'),
    S.snapshots.length?S.snapshots.map(s=>h('div',{class:'snapshot'},h('div',{class:'row between'},h('div',{class:'grow'},h('strong',{},s.reason),h('small',{},dateText(s.createdAt)+' · 需求 v'+s.specRevision)),btn('恢复',()=>restoreSnapshot(s),'secondary sm')))):h('p',{class:'inspector-empty'},'尚无历史快照'))));
}
function renderInspector(){
  const root=$('inspector-content'),scroll=root.scrollTop;
  root.replaceChildren(S.tab==='pins'?renderPinsTab():S.tab==='tasks'?renderTasks():S.tab==='history'?renderHistory():renderRules());
  root.scrollTop=scroll;
}
async function download(format){
  await run(async()=>{
    const r=await fetch(pPath('/export?format='+format));
    if(!r.ok){const data=await r.json();throw new Error(data.message||'导出失败');}
    const blob=await r.blob(),url=URL.createObjectURL(blob);
    const link=h('a',{href:url,download:S.id+(format==='prd'?'-PRD.md':'.zip')});
    document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
    toast(format==='prd'?'PRD 已导出':'离线交付包已导出','success');
  });
}
$('project-select').addEventListener('change',e=>run(()=>switchProject(e.target.value)));
$('new-project').addEventListener('click',newProject);
$('exchange-open')?.addEventListener('click',openExchange);
$('export-prd').addEventListener('click',()=>download('prd'));
$('export-zip').addEventListener('click',()=>download('zip'));
$('mode-edit').addEventListener('click',()=>setMode('edit'));
$('mode-preview').addEventListener('click',()=>setMode('preview'));
$('mode-prd').addEventListener('click',()=>setMode('prd'));
$('inspector-toggle')?.addEventListener('click',()=>{
  S.inspectorOpen=!S.inspectorOpen;
  try{localStorage.setItem('pm-proto-inspector',S.inspectorOpen?'1':'0');}catch{}
  renderCanvas();
});
$('dock-select').addEventListener('click',()=>{setMode('edit');setPanMode(false);});
$('dock-pan').addEventListener('click',()=>{if(S.mode!=='edit')setMode('edit');setPanMode(!S.panMode);});
$('dock-delete').addEventListener('click',()=>{if(S.selection?.blockId)confirmRemoveBlock(S.selection.blockId);});
$('dock-copy-pins').addEventListener('click',()=>{const p=project(),pins=projectPins();if(p&&pins.length)copyText(buildBatchPinsPrompt(p,pins));});
$('dock-preview-toggle').addEventListener('click',()=>setMode(S.mode==='preview'?'edit':'preview'));
// 画板空白处拖拽平移 + 抓手模式平移 + 空格键临时平移；单击空白处取消选中
let panDrag=null;
stage.addEventListener('pointerdown',e=>{
  if(S.mode!=='edit'||e.button!==0)return;
  const onBlank=e.target===stage||e.target===boardStage;
  if(!S.panMode&&!onBlank)return;
  panDrag={x:e.clientX,y:e.clientY,sl:stage.scrollLeft,st:stage.scrollTop,id:e.pointerId,onBlank,moved:false};
  stage.classList.add('panning');
  stage.setPointerCapture?.(e.pointerId);
});
stage.addEventListener('pointermove',e=>{
  if(!panDrag)return;
  const dx=e.clientX-panDrag.x,dy=e.clientY-panDrag.y;
  if(Math.abs(dx)>3||Math.abs(dy)>3)panDrag.moved=true;
  stage.scrollLeft=panDrag.sl-dx;
  stage.scrollTop=panDrag.st-dy;
});
function endPan(){
  if(!panDrag)return;
  const wasBlankClick=panDrag.onBlank&&!panDrag.moved&&!S.panMode;
  panDrag=null;
  stage.classList.remove('panning');
  if(wasBlankClick&&S.selection){
    S.selection=null;S.instruction='';send('clear-selection');renderDock();renderInspector();
  }
}
stage.addEventListener('pointerup',endPan);
stage.addEventListener('pointercancel',endPan);
window.addEventListener('keydown',e=>{
  const active=document.activeElement;
  const inInput=['INPUT','TEXTAREA','SELECT'].includes(active?.tagName)||active?.isContentEditable;
  const emptyFloatInput=active?.id==='float-pin-input'&&!active.value;
  if((!inInput||emptyFloatInput)&&!$('modal').open&&(e.metaKey||e.ctrlKey)&&!e.altKey&&e.key.toLowerCase()==='z'){
    e.preventDefault();
    if(e.shiftKey)performRedo();
    else performUndo();
    return;
  }
  if(e.code==='Space'&&S.mode==='edit'&&!S.panMode&&!e.repeat&&!inInput){
    e.preventDefault();stage.classList.add('pan-mode');
  }else if(e.key==='Escape'&&S.mode==='edit'&&S.selection&&!$('modal').open){
    S.selection=null;S.instruction='';send('clear-selection');renderDock();renderInspector();
  }else if(!inInput&&S.mode!=='prd'&&(e.metaKey||e.ctrlKey)){
    if(e.key==='='||e.key==='+'){e.preventDefault();applyZoomFactor(1.18);}
    else if(e.key==='-'){e.preventDefault();applyZoomFactor(1/1.18);}
    else if(e.key==='0'){e.preventDefault();S.zoomMode='custom';S.zoomScale=1;resizeCanvas();}
  }else if(!inInput&&S.mode==='edit'&&e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
    if(e.code==='Digit1'){e.preventDefault();S.zoomMode='fit';resizeBoard();notice('已适应全部画板');}
    else if(e.code==='Digit2'){e.preventDefault();focusSingleArtboard(S.pageId,false);}
  }
});
window.addEventListener('keyup',e=>{
  if(e.code==='Space'&&!S.panMode)stage.classList.remove('pan-mode');
});
stage.addEventListener('wheel',e=>{
  if(S.mode==='prd')return;
  if(e.ctrlKey||e.metaKey){
    e.preventDefault();
    const dy=e.deltaMode===1?e.deltaY*16:e.deltaY;
    applyZoomFactor(Math.exp(-dy*0.0085),e.clientX,e.clientY);
  }
},{passive:false});
let stageGestureScale=1;
stage.addEventListener('gesturestart',e=>{if(S.mode==='prd')return;e.preventDefault();stageGestureScale=1;});
stage.addEventListener('gesturechange',e=>{
  if(S.mode==='prd')return;
  e.preventDefault();
  const factor=e.scale/(stageGestureScale||1);
  stageGestureScale=e.scale||1;
  applyZoomFactor(factor,e.clientX,e.clientY);
});
$('float-pin-input').addEventListener('input',e=>{
  S.instruction=e.target.value;
  $('float-pin-submit')?.classList.toggle('has-text',!!S.instruction.trim());
});
$('float-pin-input').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.isComposing){e.preventDefault();addCurrentPin();}
  else if(e.key==='Escape'){S.selection=null;S.instruction='';send('clear-selection');renderDock();renderInspector();}
});
$('float-pin-submit').addEventListener('click',addCurrentPin);
$('role-select').addEventListener('change',e=>{S.roleId=e.target.value;syncFrame();renderInspector();});
$('state-select').addEventListener('change',e=>{S.stateId=e.target.value;send('state',{stateId:S.stateId});renderInspector();});
$('zoom-select').addEventListener('change',e=>{
  const val=e.target.value;
  if(val==='fit'){S.zoomMode='fit';resizeCanvas();}
  else if(val==='fit-one'){focusSingleArtboard(S.pageId,false);}
  else if(val!=='custom'){S.zoomMode='custom';S.zoomScale=Number(val);resizeCanvas();}
});
$('modal-close').addEventListener('click',closeModal);
function applyTheme(next){
  const theme=next==='dark'?'dark':'light';
  document.documentElement.dataset.theme=theme;
  try{localStorage.setItem('pm-proto-theme',theme);}catch{}
}
(function initTheme(){
  let saved=null;
  try{saved=localStorage.getItem('pm-proto-theme');}catch{}
  if(saved==='dark'||saved==='light')applyTheme(saved);
  else if(window.matchMedia?.('(prefers-color-scheme: dark)').matches)applyTheme('dark');
})();
$('theme-toggle')?.addEventListener('click',()=>applyTheme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
document.querySelectorAll('[data-tab]').forEach(node=>node.addEventListener('click',()=>showTab(node.dataset.tab)));
function connect(){
  const events=new EventSource('/api/events');
  function status(online){const el=$('connection');el.className='connection '+(online?'online':'offline');el.replaceChildren(h('i'),online?'本地服务在线':'正在重连');}
  events.addEventListener('ready',()=>{status(true);clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>run(refreshCurrent),100);});
  events.onerror=()=>status(false);
  events.addEventListener('change',event=>{
    try{
      const data=JSON.parse(event.data);
      if(data.kind==='exchange-error'){toast(data.message,'error');return;}
      if(data.projectId&&data.projectId!==S.id&&data.kind!=='project-created')return;
      if(data.source==='outbox'){toast(data.ok?'收发箱回包已处理':data.message||'收发箱回包未通过',data.ok?'success':'error');}
      clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>run(refreshCurrent),150);
    }catch{}
  });
}
(async()=>{try{S.config=await api('/api/config');await refreshCurrent();notice('编辑模式 · 点击区块进行修改');connect();}catch(error){toast('无法连接本地工作台：'+error.message,'error');renderAll();}})();
