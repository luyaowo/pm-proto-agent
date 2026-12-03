(function(){
  'use strict';
  const root=document.getElementById('proto-root');
  const origin=new URL(location.href).origin;

  const overlay=document.createElement('div');
  overlay.id='wb-pin-layer';

  function makeFrameBox(id,cls,withHandles,withPadding){
    const box=document.createElement('div');
    box.id=id;
    box.className=cls;
    box.hidden=true;
    const tag=document.createElement('span');
    tag.className='wb-box-tag';
    box.append(tag);
    const pads={};
    if(withPadding){
      for(const side of ['top','right','bottom','left']){
        const p=document.createElement('span');
        p.className='wb-pad wb-pad-'+side;
        p.hidden=true;
        box.append(p);
        pads[side]=p;
      }
    }
    if(withHandles){
      for(const pos of ['nw','ne','sw','se']){
        const h=document.createElement('i');
        h.className='wb-handle wb-h-'+pos;
        box.append(h);
      }
    }
    return {box,tag,pads};
  }

  const hoverBox=makeFrameBox('wb-hover-box','wb-frame-box wb-hover-box',false,false);
  const blockBox=makeFrameBox('wb-block-box','wb-frame-box wb-block-box',true,true);
  const targetBox=makeFrameBox('wb-target-box','wb-frame-box wb-target-box',true,true);
  const pinsWrap=document.createElement('div');
  pinsWrap.id='wb-pins-wrap';
  overlay.append(hoverBox.box,blockBox.box,targetBox.box,pinsWrap);
  document.body.append(overlay);

  let runtime=null,mode='edit',artboardPageId=null,selectedBlock=null,selectedCopy=null,selectedTargetPath=null,selectedTargetLabel='',selectedTargetKind='',selectedColIndex=null,lastTableCtx=null,pins=[],quiet=false,session=0;
  const tell=(type,data={})=>parent.postMessage({channel:'pm-proto-preview',type,session,artboardPageId,...data},origin);
  const cleanText=(value,max=18)=>{
    const t=String(value||'').replace(/\s+/g,' ').trim();
    return t.length>max?t.slice(0,max)+'…':t;
  };
  const findBlock=id=>[...root.querySelectorAll('[data-block]')].find(node=>node.dataset.block===id)||null;
  function getDomPath(el,boundary){
    const path=[];let cur=el;
    while(cur&&cur!==boundary&&cur.parentElement){
      const idx=Array.prototype.indexOf.call(cur.parentElement.children,cur);
      if(idx<0)return null;
      path.push(idx);cur=cur.parentElement;
    }
    return cur===boundary?path.reverse():null;
  }
  function resolveDomPath(boundary,path){
    if(!boundary||!Array.isArray(path)||!path.length)return null;
    let cur=boundary;
    for(const idx of path){cur=cur.children?.[idx];if(!cur)return null;}
    return cur;
  }
  function calcRatio(el,blockRoot){
    const br=blockRoot.getBoundingClientRect(),er=el.getBoundingClientRect();
    if(!br.width||!br.height)return {x:0.992,y:0.01};
    const rx=(er.right-br.left)/br.width,ry=(er.top-br.top)/br.height;
    return {x:Math.max(0.03,Math.min(0.992,Number(rx.toFixed(3)))),y:Math.max(0.01,Math.min(0.96,Number(ry.toFixed(3))))};
  }
  function getElementRect(el){
    if(!el)return null;
    const r=el.getBoundingClientRect();
    if(!r.width&&!r.height)return null;
    return {left:Math.round(r.left),top:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)};
  }
  function roundRect(r){
    if(!r||(!r.width&&!r.height))return null;
    return {left:Math.round(r.left),top:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)};
  }
  function tableMeta(cell){
    const tr=cell?.closest?.('tr'),table=cell?.closest?.('table');
    if(!tr||!table)return null;
    const colIndex=cell.cellIndex;
    const col=colIndex+1;
    const headerRow=table.querySelector('thead tr')||table.querySelector('tr');
    const headerCell=headerRow?.children?.[colIndex]||cell;
    const colName=cleanText(headerCell?.textContent||'',14);
    const tbody=cell.closest('tbody');
    const isHeader=cell.tagName==='TH'||!!cell.closest('thead');
    const row=isHeader?0:(tbody?[...tbody.rows].indexOf(tr)+1:[...table.rows].indexOf(tr));
    return {table,tr,cell,headerCell,colIndex,col,colName,row,isHeader};
  }
  function getColumnClientRect(table,colIndex){
    if(!table||colIndex===null||colIndex===undefined||colIndex<0)return null;
    const headerRow=table.querySelector('thead tr')||table.querySelector('tr');
    let rep=headerRow?.children?.[colIndex]||null;
    if(!rep){
      for(const row of table.rows){if(row.children?.[colIndex]){rep=row.children[colIndex];break;}}
    }
    if(!rep)return null;
    const tr=table.getBoundingClientRect(),cr=rep.getBoundingClientRect();
    if(!tr.height||!cr.width)return null;
    return {left:cr.left,top:tr.top,width:cr.width,height:tr.height,right:cr.right,bottom:tr.bottom};
  }
  function makeTableScopeCtx(meta,scope,hasAction=false){
    return {
      scope,
      colIndex:meta.colIndex,
      col:meta.col,
      colName:meta.colName,
      row:meta.row,
      isHeader:meta.isHeader,
      hasRow:!meta.isHeader&&meta.row>0,
      hasAction
    };
  }
  function describeContainer(el){
    const tag=el.tagName.toLowerCase();
    if(tag==='table')return {el,kind:'table',label:'整个表格'};
    if(tag==='thead')return {el,kind:'thead',label:'表格表头行'};
    if(tag==='tbody')return {el,kind:'tbody',label:'表格数据区'};
    if(tag==='tr'){
      const tbody=el.closest('tbody');
      if(tbody){const idx=[...tbody.rows].indexOf(el)+1;return {el,kind:'tr',label:`表格第 ${idx} 行（整行）`};}
      return {el,kind:'tr',label:'表格表头行'};
    }
    if(tag==='form')return {el,kind:'group',label:'表单区域'};
    const lead=el.querySelector('h1,h2,h3,h4,label,.desktop-label,.mobile-label,strong,p,span');
    const txt=cleanText(lead?.textContent||el.textContent,16);
    return {el,kind:'group',label:txt?`容器「${txt}」`:'容器区块'};
  }
  // 真正按 CSS 盒子模型识别：表格表头直接选整列、单元格可一键切整行/整列/整表；容器点大盒、元素点小盒
  function describeBoxTarget(rawTarget,blockRoot){
    if(!rawTarget||rawTarget===blockRoot)return null;
    const inBlock=el=>el&&el!==blockRoot&&blockRoot.contains(el);
    if(!inBlock(rawTarget))return null;
    const tag=rawTarget.tagName.toLowerCase();

    // 1. 动作按钮优先（即使在表格单元格内，也允许直接点中按钮，同时携带表格上下文可切整行/整列）
    const actionEl=rawTarget.closest?.('[data-action]');
    const tdEl=rawTarget.closest?.('td');
    if(inBlock(actionEl)){
      const actId=actionEl.dataset.action,btnText=cleanText(actionEl.textContent,16);
      if(inBlock(tdEl)){
        const meta=tableMeta(tdEl);
        if(meta){
          const colLabel=meta.colName?`「${meta.colName}」列`:`第 ${meta.col} 列`;
          return {el:actionEl,kind:'action',label:`表格第 ${meta.row} 行 · ${colLabel}按钮「${btnText||actId}」(${actId})`,meta,actionEl,tableCtx:makeTableScopeCtx(meta,'action',true)};
        }
      }
      return {el:actionEl,kind:'action',label:`动作按钮「${btnText||actId}」(${actId})`};
    }

    // 2. 表单输入控件
    if(['input','select','textarea'].includes(tag)){
      const fieldEl=rawTarget.closest?.('[data-field]');
      if(inBlock(fieldEl)){
        const fid=fieldEl.dataset.field;
        const lblNode=fieldEl.querySelector('label, .desktop-label, .mobile-label');
        const lbl=cleanText((lblNode?.textContent||'').replace(/\*+\s*$/,''),16);
        return {el:fieldEl,kind:'field',label:`字段「${lbl||fid}」(${fid})`};
      }
    }

    // 3. 表格表头 / 单元格（优先于通用 div，避免单元格里的 div 劫持点击）
    const cellEl=rawTarget.closest?.('th, td');
    if(inBlock(cellEl)){
      const meta=tableMeta(cellEl);
      if(meta){
        if(meta.isHeader){
          const colTitle=meta.colName||cleanText(cellEl.textContent,14)||'未命名';
          return {
            el:meta.headerCell,kind:'col',tableEl:meta.table,colIndex:meta.colIndex,meta,
            label:`表格第 ${meta.col} 列「${colTitle}」（整列）`,
            tableCtx:makeTableScopeCtx(meta,'col',false)
          };
        }
        const colLabel=meta.colName?`「${meta.colName}」列`:`第 ${meta.col} 列`;
        const val=cleanText(cellEl.textContent,16);
        return {
          el:cellEl,kind:'td',tableEl:meta.table,colIndex:meta.colIndex,meta,
          label:`表格第 ${meta.row} 行 · ${colLabel}${val?`（${val}）`:''}`,
          tableCtx:makeTableScopeCtx(meta,'td',false)
        };
      }
    }

    // 4. 容器型大盒子（div/section/article/header/footer/tr/table/ul/form）
    if(['div','section','article','header','footer','nav','aside','form','ul','ol','table','thead','tbody','tr'].includes(tag)){
      if(rawTarget.dataset?.field){
        const fid=rawTarget.dataset.field;
        const lblNode=rawTarget.querySelector('label, .desktop-label, .mobile-label');
        const lbl=cleanText((lblNode?.textContent||'').replace(/\*+\s*$/,''),16);
        return {el:rawTarget,kind:'field',label:`字段「${lbl||fid}」(${fid})`};
      }
      const br=blockRoot.getBoundingClientRect(),rr=rawTarget.getBoundingClientRect();
      if(Math.abs(br.width-rr.width)<8&&Math.abs(br.height-rr.height)<8)return null;
      return describeContainer(rawTarget);
    }

    // 5. 精确文案 & 普通文本/按钮小元素
    const copyEl=rawTarget.closest?.('[data-copy-id]');
    if(inBlock(copyEl)){
      const cid=copyEl.dataset.copyId;
      return {el:copyEl,kind:'copy',label:`文案「${cleanText(copyEl.textContent,18)||cid}」(${cid})`};
    }
    const txt=cleanText(rawTarget.textContent,18);
    if(txt){
      const tagName=/^h[1-4]$/.test(tag)?'标题':tag==='button'?'按钮':tag==='p'?'说明文字':tag==='label'?'标签':'元素';
      return {el:rawTarget,kind:'element',label:`${tagName}「${txt}」`};
    }
    return describeContainer(rawTarget);
  }

  function paintPaddingGuides(frame,el,show){
    if(!frame.pads?.top)return;
    if(!show||!el){
      for(const s of ['top','right','bottom','left'])frame.pads[s].hidden=true;
      return;
    }
    const cs=getComputedStyle(el);
    const pt=Math.round(parseFloat(cs.paddingTop)||0);
    const pr=Math.round(parseFloat(cs.paddingRight)||0);
    const pb=Math.round(parseFloat(cs.paddingBottom)||0);
    const pl=Math.round(parseFloat(cs.paddingLeft)||0);
    const apply=(side,val,prop)=>{
      const node=frame.pads[side];
      if(val>=6){
        node.hidden=false;
        node.style[prop]=val+'px';
        node.textContent=val>=12?String(val):'';
      }else{
        node.hidden=true;
      }
    };
    apply('top',pt,'height');
    apply('bottom',pb,'height');
    apply('left',pl,'width');
    apply('right',pr,'width');
  }

  function placeFrameRect(frame,r,label,dashed=false,padEl=null){
    if(mode!=='edit'||!r||(!r.width&&!r.height)){frame.box.hidden=true;return;}
    const bodyRect=document.body.getBoundingClientRect();
    const viewW=document.documentElement.clientWidth||bodyRect.width||300;
    const left=Math.max(1,Math.round(r.left-bodyRect.left));
    const top=Math.max(1,Math.round(r.top-bodyRect.top));
    const width=Math.max(8,Math.min(viewW-left-1,Math.round(r.width)));
    const height=Math.max(8,Math.round(r.height));
    frame.box.style.left=left+'px';
    frame.box.style.top=top+'px';
    frame.box.style.width=width+'px';
    frame.box.style.height=height+'px';
    frame.box.classList.toggle('is-dashed',dashed);
    frame.box.classList.toggle('tag-inside',top<24);
    frame.box.classList.toggle('tag-right',left+220>viewW);
    frame.tag.textContent=label||'';
    frame.tag.hidden=!label;
    frame.box.hidden=false;
    paintPaddingGuides(frame,padEl,!!padEl&&!dashed);
  }
  function placeFrameBox(frame,el,label,dashed=false,showPads=false){
    if(mode!=='edit'||!el){frame.box.hidden=true;return;}
    placeFrameRect(frame,el.getBoundingClientRect(),label,dashed,showPads?el:null);
  }

  function paintPins(){
    pinsWrap.replaceChildren();
    if(mode!=='edit'||!pins.length)return;
    const bodyRect=document.body.getBoundingClientRect();
    const maxW=Math.max(document.documentElement.clientWidth,bodyRect.width,300);
    const maxH=Math.max(document.body.scrollHeight,root.scrollHeight,300);
    for(const pin of pins){
      const blockRoot=findBlock(pin.blockId);
      if(!blockRoot)continue;
      const targetEl=resolveDomPath(blockRoot,pin.domPath);
      const rect=targetEl?.getBoundingClientRect();
      let x,y,detached=false;
      if(rect&&(rect.width>0||rect.height>0)){
        x=rect.right-bodyRect.left-4;
        y=rect.top-bodyRect.top-2;
      }else{
        detached=true;
        const br=blockRoot.getBoundingClientRect();
        x=br.left-bodyRect.left+br.width*(pin.ratio?.x??0.992);
        y=br.top-bodyRect.top+br.height*(pin.ratio?.y??0.01);
      }
      x=Math.max(16,Math.min(maxW-16,Math.round(x)));
      y=Math.max(16,Math.min(maxH-16,Math.round(y)));
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='wb-pin'+(pin.active?' active':'')+(detached?' detached':'');
      btn.textContent=String(pin.index);
      btn.title=`#${pin.index} ${pin.targetLabel||pin.blockId}：${pin.note}`;
      btn.style.left=x+'px';
      btn.style.top=y+'px';
      btn.addEventListener('click',e=>{
        e.preventDefault();e.stopPropagation();
        tell('pin-click',{pinId:pin.id});
      });
      pinsWrap.append(btn);
    }
  }

  function currentSelectionClientRect(block){
    const targetEl=block&&selectedTargetPath?resolveDomPath(block,selectedTargetPath):null;
    if(selectedTargetKind==='col'&&selectedColIndex!==null){
      const table=targetEl?.closest?.('table')||(targetEl?.tagName==='TABLE'?targetEl:null)||block?.querySelector?.('table');
      const cr=getColumnClientRect(table,selectedColIndex);
      if(cr)return cr;
    }
    const el=targetEl||block;
    return el?el.getBoundingClientRect():null;
  }

  function paintSelection(){
    root.dataset.wbMode=mode;
    if(mode!=='edit'){
      hoverBox.box.hidden=true;
      blockBox.box.hidden=true;
      targetBox.box.hidden=true;
      pinsWrap.replaceChildren();
      return;
    }
    const block=selectedBlock?findBlock(selectedBlock):null;
    const targetEl=block&&selectedTargetPath?resolveDomPath(block,selectedTargetPath):null;
    if(block){
      const hasSub=!!targetEl||(selectedTargetKind==='col'&&selectedColIndex!==null);
      placeFrameBox(blockBox,block,selectedBlock,hasSub,!hasSub);
      if(selectedTargetKind==='col'&&selectedColIndex!==null){
        const table=targetEl?.closest?.('table')||(targetEl?.tagName==='TABLE'?targetEl:null)||block.querySelector('table');
        const colRect=getColumnClientRect(table,selectedColIndex);
        if(colRect)placeFrameRect(targetBox,colRect,selectedTargetLabel||`第 ${selectedColIndex+1} 列（整列）`,false,null);
        else targetBox.box.hidden=true;
      }else if(targetEl){
        const lbl=selectedTargetLabel||describeBoxTarget(targetEl,block)?.label||describeContainer(targetEl).label;
        placeFrameBox(targetBox,targetEl,lbl,false,true);
      }else{
        targetBox.box.hidden=true;
      }
    }else{
      blockBox.box.hidden=true;
      targetBox.box.hidden=true;
    }
    paintPins();
  }

  function emitSelectionRect(){
    if(mode!=='edit'||!selectedBlock)return;
    const block=findBlock(selectedBlock);if(!block)return;
    const rect=roundRect(currentSelectionClientRect(block));
    if(rect)tell('selection-rect',{rect});
  }

  function switchTableScope(scope){
    if(mode!=='edit'||!lastTableCtx)return;
    const {block,meta,actionEl}=lastTableCtx;
    if(!block||!block.isConnected||!meta?.table?.isConnected)return;
    let el=null,kind=scope,label='',colIdx=null,copyId=null,copyText='';
    const colTitle=meta.colName||'未命名';
    if(scope==='action'&&actionEl){
      el=actionEl;
      const actId=actionEl.dataset.action,btnText=cleanText(actionEl.textContent,16);
      const colLabel=meta.colName?`「${meta.colName}」列`:`第 ${meta.col} 列`;
      label=`表格第 ${meta.row} 行 · ${colLabel}按钮「${btnText||actId}」(${actId})`;
    }else if(scope==='th'){
      el=meta.headerCell;
      label=`表格第 ${meta.col} 列表头「${colTitle}」`;
      colIdx=meta.colIndex;
    }else if(scope==='td'){
      el=meta.cell;
      const colLabel=meta.colName?`「${meta.colName}」列`:`第 ${meta.col} 列`;
      const val=cleanText(meta.cell.textContent,16);
      label=`表格第 ${meta.row} 行 · ${colLabel}${val?`（${val}）`:''}`;
      colIdx=meta.colIndex;
    }else if(scope==='tr'){
      el=meta.tr;
      label=meta.isHeader?'表格表头行（整行）':`表格第 ${meta.row} 行（整行）`;
    }else if(scope==='col'){
      el=meta.headerCell;
      colIdx=meta.colIndex;
      label=`表格第 ${meta.col} 列「${colTitle}」（整列）`;
    }else if(scope==='table'){
      el=meta.table;
      label='整个表格';
    }
    if(!el)return;
    const domPath=getDomPath(el,block);
    const ratio=calcRatio(el,block);
    selectedBlock=block.dataset.block;
    selectedTargetPath=domPath;
    selectedTargetKind=kind;
    selectedColIndex=kind==='col'?colIdx:null;
    selectedTargetLabel=label;
    selectedCopy=copyId;
    paintSelection();
    const rect=roundRect(currentSelectionClientRect(block));
    tell('selection',{
      blockId:selectedBlock,copyId,text:copyText,
      fieldId:el.closest?.('[data-field]')?.dataset.field||null,
      actionId:scope==='action'?actionEl?.dataset.action||null:null,
      target:domPath?{kind,label,domPath,ratio,colIndex:selectedColIndex,tableCtx:makeTableScopeCtx(meta,scope,!!actionEl)}:null,
      rect
    });
  }

  function expandToParent(){
    if(mode!=='edit'||!selectedBlock||!selectedTargetPath)return;
    const block=findBlock(selectedBlock);if(!block)return;
    const cur=resolveDomPath(block,selectedTargetPath);
    if(!cur||cur===block){selectedTargetPath=null;selectedTargetLabel='';selectedTargetKind='';selectedColIndex=null;lastTableCtx=null;paintSelection();return;}
    // 表格内智能逐层扩选：action → td → tr(整行) → table(整表)；th → col(整列) → table(整表)
    if(lastTableCtx&&lastTableCtx.block===block){
      if(selectedTargetKind==='action'){switchTableScope('td');return;}
      if(selectedTargetKind==='td'){switchTableScope('tr');return;}
      if(selectedTargetKind==='th'){switchTableScope('col');return;}
      if(selectedTargetKind==='tr'||selectedTargetKind==='col'){switchTableScope('table');return;}
    }
    let parent=cur.parentElement;
    if(parent&&(parent.tagName==='TBODY'||parent.tagName==='THEAD'))parent=parent.closest('table');
    const curRect=cur.getBoundingClientRect();
    while(parent&&parent!==block){
      const pr=parent.getBoundingClientRect();
      const sameSize=Math.abs(pr.width-curRect.width)<4&&Math.abs(pr.height-curRect.height)<4;
      if(!sameSize)break;
      parent=parent.parentElement;
    }
    if(!parent||parent===block){
      selectedTargetPath=null;selectedTargetLabel='';selectedTargetKind='';selectedColIndex=null;selectedCopy=null;lastTableCtx=null;paintSelection();
      tell('selection',{blockId:selectedBlock,copyId:null,text:'',fieldId:null,actionId:null,target:null,rect:getElementRect(block)});
      return;
    }
    const info=describeContainer(parent);
    const domPath=getDomPath(parent,block);
    const ratio=calcRatio(parent,block);
    selectedTargetPath=domPath;selectedTargetLabel=info.label;selectedTargetKind=info.kind;selectedColIndex=null;selectedCopy=null;
    if(info.kind!=='table'&&info.kind!=='tr')lastTableCtx=null;
    paintSelection();
    tell('selection',{
      blockId:selectedBlock,copyId:null,text:'',
      fieldId:parent.dataset?.field||null,actionId:parent.dataset?.action||null,
      target:domPath?{kind:info.kind,label:info.label,domPath,ratio,colIndex:null,tableCtx:lastTableCtx?makeTableScopeCtx(lastTableCtx.meta,info.kind,!!lastTableCtx.actionEl):null}:null,
      rect:getElementRect(parent)
    });
  }

  function stateChanged(info){
    paintSelection();
    if(!quiet)tell('state',{state:{pageId:info.pageId,roleId:info.roleId,stateId:info.stateId,locked:info.locked}});
  }
  function emitState(){if(runtime)stateChanged(runtime.getState());}

  root.addEventListener('mouseover',event=>{
    if(mode!=='edit')return;
    const node=event.target.closest?.('[data-block]');
    if(!node){hoverBox.box.hidden=true;return;}
    const sub=describeBoxTarget(event.target,node);
    if(sub?.kind==='col'&&sub.tableEl){
      const cr=getColumnClientRect(sub.tableEl,sub.colIndex);
      if(cr){placeFrameRect(hoverBox,cr,sub.label,false,null);return;}
    }
    if(sub)placeFrameBox(hoverBox,sub.el,sub.label,false,false);
    else placeFrameBox(hoverBox,node,node.dataset.block,false,false);
  });
  root.addEventListener('mouseleave',()=>{hoverBox.box.hidden=true;});

  root.addEventListener('click',event=>{
    if(mode!=='edit')return;
    event.preventDefault();event.stopImmediatePropagation();
    const node=event.target.closest?.('[data-block]');
    if(!node)return;
    const sub=describeBoxTarget(event.target,node);
    const chosenEl=sub?.el||node;
    const copy=chosenEl.matches?.('[data-copy-id]')?chosenEl:event.target.closest?.('[data-copy-id]');
    const field=chosenEl.closest?.('[data-field]');
    const action=chosenEl.closest?.('[data-action]');
    const domPath=sub?getDomPath(sub.el,node):null;
    const ratio=sub?calcRatio(sub.el,node):{x:0.992,y:0.01};
    selectedBlock=node.dataset.block;
    selectedCopy=(sub&&(sub.kind==='group'||sub.kind==='col'||sub.kind==='tr'||sub.kind==='table'))?null:(copy?.dataset.copyId||null);
    selectedTargetPath=domPath;
    selectedTargetLabel=sub?.label||'';
    selectedTargetKind=sub?.kind||'';
    selectedColIndex=(sub?.kind==='col'&&typeof sub.colIndex==='number')?sub.colIndex:null;
    lastTableCtx=sub?.meta?{block:node,meta:sub.meta,actionEl:sub.actionEl||null}:null;
    hoverBox.box.hidden=true;
    paintSelection();
    const rect=roundRect(currentSelectionClientRect(node));
    tell('selection',{
      blockId:selectedBlock,
      copyId:selectedCopy,
      text:selectedCopy?(copy?.textContent||''):'',
      fieldId:field?.dataset.field||null,
      actionId:action?.dataset.action||null,
      target:sub&&domPath?{kind:sub.kind,label:sub.label,domPath,ratio,colIndex:selectedColIndex,tableCtx:sub.tableCtx||null}:null,
      rect
    });
  },true);

  root.addEventListener('keydown',event=>{
    if(mode==='edit'&&!['Tab','Escape'].includes(event.key)&&event.target.matches('button,a,input,select,textarea')){event.preventDefault();event.stopImmediatePropagation();}
  },true);
  root.addEventListener('beforeinput',event=>{if(mode==='edit')event.preventDefault();},true);
  window.addEventListener('keydown',event=>{
    if(mode!=='edit')return;
    if((event.metaKey||event.ctrlKey)&&!event.altKey&&event.key.toLowerCase()==='z'){
      event.preventDefault();
      tell(event.shiftKey?'redo':'undo');
    }
  });
  new ResizeObserver(()=>{paintSelection();emitSelectionRect();}).observe(root);
  window.addEventListener('scroll',emitSelectionRect,{passive:true});
  window.addEventListener('wheel',event=>{
    if(event.ctrlKey||event.metaKey){
      event.preventDefault();
      tell('zoom-wheel',{deltaY:event.deltaY,deltaMode:event.deltaMode,clientX:event.clientX,clientY:event.clientY});
      return;
    }
    if(mode!=='edit')return;
    const de=document.documentElement;
    const canScrollX=de.scrollWidth>de.clientWidth+2;
    const canScrollY=de.scrollHeight>de.clientHeight+2;
    const atTop=window.scrollY<=1,atBottom=window.scrollY+de.clientHeight>=de.scrollHeight-1;
    const passX=!canScrollX&&Math.abs(event.deltaX)>0;
    const passY=(!canScrollY||(event.deltaY<0&&atTop)||(event.deltaY>0&&atBottom))&&Math.abs(event.deltaY)>0;
    if(passX||passY){
      event.preventDefault();
      tell('pan-wheel',{deltaX:passX?event.deltaX:0,deltaY:passY?event.deltaY:0});
    }
  },{passive:false});
  let lastGestureScale=1;
  window.addEventListener('gesturestart',event=>{event.preventDefault();lastGestureScale=1;});
  window.addEventListener('gesturechange',event=>{
    event.preventDefault();
    const factor=event.scale/(lastGestureScale||1);
    lastGestureScale=event.scale||1;
    tell('zoom-gesture',{factor,clientX:event.clientX,clientY:event.clientY});
  });

  window.addEventListener('message',event=>{
    if(event.source!==parent||event.origin!==origin||event.data?.channel!=='pm-proto-workbench')return;
    const msg=event.data;
    if(msg.type==='hello'){tell('ready');return;}
    try {
      quiet=true;
      if(msg.type==='init'){
        session=msg.session;
        artboardPageId=msg.artboardPageId||msg.pageId||null;
        runtime?.destroy();root.replaceChildren();selectedBlock=null;selectedCopy=null;selectedTargetPath=null;selectedTargetLabel='';
        mode=msg.mode||'edit';
        runtime=ProtoRuntime.createRuntime({root,project:msg.project,templates:msg.pages,
          initialPageId:msg.pageId,initialRoleId:msg.roleId,onChange:stateChanged,
          onMessage:(message,kind)=>tell('notice',{message,kind}),
          onOverflow:result=>tell('overflow',result)});
        if(msg.stateId)runtime.setState(msg.stateId);
      }else if(msg.session!==session){return;}
      else if(msg.type==='update'&&runtime){
        runtime.updateProject(msg.project,msg.pages);
        if(msg.pageId&&runtime.getState().pageId!==msg.pageId){selectedBlock=null;selectedCopy=null;selectedTargetPath=null;selectedTargetLabel='';runtime.setPage(msg.pageId);}
        if(msg.roleId&&runtime.getState().roleId!==msg.roleId)runtime.setRole(msg.roleId);
        if(msg.stateId&&runtime.getState().stateId!==msg.stateId)runtime.setState(msg.stateId);
      }else if(msg.type==='page'&&runtime){
        selectedBlock=null;selectedCopy=null;selectedTargetPath=null;selectedTargetLabel='';runtime.setPage(msg.pageId);
      }else if(msg.type==='role'&&runtime)runtime.setRole(msg.roleId);
      else if(msg.type==='state'&&runtime)runtime.setState(msg.stateId);
      else if(msg.type==='mode'){mode=msg.mode==='preview'?'preview':'edit';paintSelection();}
      else if(msg.type==='clear-selection'){selectedBlock=null;selectedCopy=null;selectedTargetPath=null;selectedTargetLabel='';selectedTargetKind='';selectedColIndex=null;lastTableCtx=null;paintSelection();}
      else if(msg.type==='set-selection'){
        selectedBlock=msg.blockId;selectedCopy=null;selectedTargetPath=msg.domPath||null;selectedTargetLabel=msg.targetLabel||'';
        selectedTargetKind=msg.targetKind||'';selectedColIndex=typeof msg.colIndex==='number'?msg.colIndex:null;lastTableCtx=null;
        paintSelection();emitSelectionRect();
      }
      else if(msg.type==='set-table-scope'){quiet=false;switchTableScope(msg.scope);return;}
      else if(msg.type==='select-parent'){quiet=false;expandToParent();return;}
      else if(msg.type==='pins'){pins=Array.isArray(msg.pins)?msg.pins:[];paintPins();return;}
    }catch(error){tell('notice',{message:error.message,kind:'warning'});}
    finally{quiet=false;emitState();}
  });
  tell('ready');
})();
