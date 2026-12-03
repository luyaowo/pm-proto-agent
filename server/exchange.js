import path from 'node:path';
import { mkdir, lstat, readFile, writeFile, readdir } from 'node:fs/promises';
import { watch } from 'node:fs';
import { MAX_RESULT_BYTES } from './task-contract.js';

export async function initializeExchangeSkill(config) {
  let dir = config.exchangeDir;
  for (const part of ['.agents','skills','pm-proto-exchange']) {
    dir = path.join(dir,part);
    await mkdir(dir,{recursive:true});
    if (!(await lstat(dir)).isDirectory()) throw new Error('交换技能路径必须为普通目录');
  }
  const target = path.join(dir,'SKILL.md');
  const content = await readFile(new URL('../templates/exchange-skill.md',import.meta.url),'utf8');
  try {
    await writeFile(target,content,{flag:'wx'});
    return {path:target,created:true,modified:false};
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(target)).isFile()) throw new Error('交换技能文件必须为普通文件');
    return {path:target,created:false,modified:await readFile(target,'utf8') !== content};
  }
}

// fs.watch 提示 + 周期扫描兜底。文件需在两次观察中稳定后才入库，避免半写回包。
export function watchOutbox(broker, {interval=400,onResult=()=>{},onError=()=>{}} = {}) {
  const dir = broker.store.config.outboxDir;
  const observed = new Map();
  let running=false, stopped=false, watcher, timer, ongoing=Promise.resolve();
  async function scan() {
    if (stopped || running) return;
    running=true;
    try {
      if (!(await lstat(dir)).isDirectory()) throw new Error('outbox 不是普通目录');
      const entries = await readdir(dir,{withFileTypes:true});
      const seen=new Set();
      for (const entry of entries) {
        const match=/^(TASK-[A-Za-z0-9_-]+)\.result\.json$/.exec(entry.name);
        if (!entry.isFile() || !match) continue;
        seen.add(entry.name);
        let stat;
        try { stat=await lstat(path.join(dir,entry.name)); }
        catch(e){if(e.code==='ENOENT')continue;throw e;}
        if (!stat.isFile()) continue;
        const fingerprint=[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
        const old=observed.get(entry.name);
        if (!old || old.fingerprint!==fingerprint) {
          observed.set(entry.name,{fingerprint,firstSeen:Date.now(),handled:false});
          continue;
        }
        if (old.handled || Date.now()-old.firstSeen<interval) continue;
        const result=stat.size>MAX_RESULT_BYTES ?
          {ok:false,code:'RESULT_TOO_LARGE',message:'回包文件超过 2 MiB'} :
          await broker.applyResultFile(entry.name);
        old.handled=true;
        let projectId=null;
        try {projectId=(await broker.getTask(match[1])).task.projectId;} catch {}
        onResult({taskId:match[1],projectId,filename:entry.name,result});
      }
      for (const name of observed.keys()) if(!seen.has(name)) observed.delete(name);
    } catch(error) {
      onError(error);
    } finally {running=false;}
  }
  function tick(){if(!stopped&&!running)ongoing=scan();}
  try {watcher=watch(dir,{persistent:false},tick);watcher.on('error',onError);} catch(error){onError(error);}
  timer=setInterval(tick,interval);timer.unref?.();tick();
  return {scan:tick,async close(){stopped=true;clearInterval(timer);watcher?.close();await ongoing;}};
}
