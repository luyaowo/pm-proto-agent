import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, lstat, open, readFile, readdir, writeFile, rename, rm } from 'node:fs/promises';
import { assertId } from './project-schema.js';
import { formatJson } from './state-files.js';
import {
  TASK_TYPES, MAX_RESULT_BYTES, TaskError, fail, digest,
  extractTaskResult, validateEnvelope, validateDraft, validateReview, validateHtmlPayload,
  draftProjection, pageContext, pageRulesHash, DRAFT_KEYS
} from './task-contract.js';
import { analyzePage, getBlock, replaceBlock, ALLOWED_CLASSES, ALLOWED_TAGS, DECLARATIVE_HOOKS } from './payload-guard.js';

const queues = new Map();
const own = (obj, key) => Object.hasOwn(obj, key);
function serial(key, action) {
  const before = queues.get(key) || Promise.resolve();
  const next = before.catch(() => {}).then(action);
  queues.set(key, next);
  const clean = () => { if (queues.get(key) === next) queues.delete(key); };
  next.then(clean, clean);
  return next;
}
function taskIdCheck(id) {
  try { assertId(id, '任务 ID'); } catch (error) { fail('INVALID_TASK_ID', error.message, 400); }
  if (!id.startsWith('TASK-')) fail('INVALID_TASK_ID', '任务 ID 必须以 TASK- 开头', 400);
  return id;
}
function errorResult(error) {
  return { ok: false, code: error.code, status: error.status, message: error.message,
    ...(error.details === undefined ? {} : { details: error.details }) };
}
const taskChanged = (code, message, details) => fail(code, message, 409, details);
const taskNow = () => new Date().toISOString();
const dateId = () => new Date().toISOString().slice(0, 10).replaceAll('-', '');
function publicResult(record, alreadyApplied = false) {
  return {
    ok: true, taskId: record.task.taskId, taskStatus: 'applied',
    alreadyApplied, snapshotId: record.snapshotId ?? null,
    changed: record.changed === true,
    ...(record.draftSpec ? { draftSpec: structuredClone(record.draftSpec), draftRevision: record.draftRevision } : {}),
    ...(record.issueCards ? { issues: structuredClone(record.issueCards) } : {})
  };
}

export class TaskBroker {
  constructor(store) {
    this.store = store;
    this.dir = path.join(store.config.storeDir, '.tasks');
  }
  static async open(store) {
    const broker = new TaskBroker(store);
    await broker.#ensureDirectory();
    return broker;
  }
  async #ensureDirectory() {
    await mkdir(this.dir, { recursive: true });
    if (!(await lstat(this.dir)).isDirectory()) throw new Error('任务台账必须为正式库下的普通目录');
  }
  #run(action) { return serial(this.store.config.storeDir, action); }
  #recordPath(taskId) { return path.join(this.dir, taskIdCheck(taskId) + '.json'); }
  async #read(taskId) {
    const file = this.#recordPath(taskId);
    try {
      if (!(await lstat(file)).isFile()) throw new Error('任务记录不是普通文件');
      const record = JSON.parse(await readFile(file, 'utf8'));
      if (record.task?.taskId !== taskId) throw new Error('任务台账身份不一致');
      return record;
    } catch (error) {
      if (error.code === 'ENOENT') fail('TASK_NOT_FOUND', '未找到任务：' + taskId, 404);
      throw error;
    }
  }
  async #save(record) {
    await this.#ensureDirectory();
    const file = this.#recordPath(record.task.taskId);
    const temp = file + '.' + randomUUID() + '.tmp';
    record.updatedAt = taskNow();
    try {
      await writeFile(temp, formatJson(record), { flag: 'wx' });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
  }
  async #records(projectId) {
    await this.#ensureDirectory();
    const entries = await readdir(this.dir, {withFileTypes:true});
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^TASK-[A-Za-z0-9_-]+\.json$/.test(entry.name)) continue;
      const record = await this.#read(entry.name.slice(0,-5));
      if (!projectId || record.task.projectId === projectId) records.push(record);
    }
    return records.sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.task.taskId.localeCompare(a.task.taskId));
  }
  async getTask(taskId) { return this.#run(() => this.#read(taskId)); }
  async listTasks(projectId) { return this.#run(() => this.#records(projectId)); }

  async #activeDraft(project, epoch) {
    const records = await this.#records(project.id);
    return records.filter(record =>
      record.task.taskType === 'init-draft' && record.status === 'applied' && !record.approval &&
      record.anchor.restoreEpoch === epoch && record.task.baseVersion.specRevision === project.specRevision)
      .sort((a,b) => b.draftRevision - a.draftRevision)[0] || null;
  }
  async #nextDraftRevision(project) {
    const records = await this.#records(project.id);
    return Math.max(project.specRevision, ...records.map(record => record.draftRevision || 0)) + 1;
  }
  async #reviewDraft(project, epoch, requestedDraftId) {
    const active = await this.#activeDraft(project, epoch);
    let chosen = active;
    if (requestedDraftId) {
      chosen = await this.#read(requestedDraftId);
      if (chosen.task.projectId !== project.id || chosen.task.taskType !== 'init-draft' ||
        chosen.status !== 'applied' || chosen.approval || chosen.anchor.restoreEpoch !== epoch ||
        chosen.task.baseVersion.specRevision !== project.specRevision) {
        fail('DRAFT_NOT_AVAILABLE', '待审草案已过期或不属于此项目', 409);
      }
    }
    const draftSpec = chosen ? chosen.draftSpec : draftProjection(project);
    if (!draftSpec.pages.length) fail('DRAFT_NOT_AVAILABLE', '请先生成需求草案再发起盲审');
    return {
      draftSpec: structuredClone(draftSpec), draftRevision: chosen ? chosen.draftRevision : project.specRevision,
      draftTaskId: chosen?.task.taskId || null, activeDraftTaskId: active?.task.taskId || null
    };
  }
  async createTask(projectId, taskType, options = {}) {
    if (!TASK_TYPES.includes(taskType)) fail('TASK_TYPE_UNKNOWN', '不支持的任务类型：' + taskType, 400);
    return this.#run(async () => this.store.inspectProject(projectId, async (state, context) => {
      const {project,pages} = state;
      const taskId = 'TASK-' + dateId() + '-' + randomUUID();
      const task = { taskId, taskType, projectId, baseVersion: {} };
      const anchor = { restoreEpoch: context.restoreEpoch, formalSpecRevision: project.specRevision };
      if (taskType === 'init-draft') {
        if (project.pages.length || Object.keys(pages).length) fail('PROJECT_NOT_EMPTY', '初稿任务仅用于尚未立项的空项目', 409);
        if (!project.rawRequirement.trim()) fail('REQUIREMENT_EMPTY', '请先填写原始需求');
        task.baseVersion = { specRevision: project.specRevision };
        task.input = { viewport: project.viewport, rawRequirement: project.rawRequirement };
      } else if (taskType === 'blind-review') {
        const draft = await this.#reviewDraft(project, context.restoreEpoch, options.draftTaskId);
        task.baseVersion = { draftRevision: draft.draftRevision };
        // 盲审 packet 的业务输入始终只含三项，不带样式、源码、邻块或聊天记录。
        task.input = {
          rawRequirement: project.rawRequirement,
          confirmedConstraints: structuredClone(project.confirmedConstraints),
          draftSpec: draft.draftSpec
        };
        Object.assign(anchor, { draftTaskId: draft.draftTaskId, activeDraftTaskId: draft.activeDraftTaskId,
          draftHash: digest(draft.draftSpec), constraintsHash: digest(project.confirmedConstraints) });
      } else {
        const pageId = options.pageId;
        const rules = pageContext(project, pageId);
        const rulesHash = pageRulesHash(project, pageId);
        anchor.rules = rules;
        const contextForPage = {
          ...rules,
          availablePages: project.pages.map(page => ({id:page.id,title:page.title})),
          allowedClasses: [...ALLOWED_CLASSES],
          allowedTags: [...ALLOWED_TAGS],
          declarativeHooks: [...DECLARATIVE_HOOKS]
        };
        if (taskType === 'create-page') {
          if (own(pages, pageId)) fail('PAGE_ALREADY_EXISTS', '页面已经生成，请使用 replace-block', 409);
          task.baseVersion = {pageId, pageExists:false, pageRulesHash:rulesHash};
          task.readOnlyContext = contextForPage;
          if (typeof options.instruction === 'string' && options.instruction.trim()) task.instruction = options.instruction;
        } else {
          const blockId = options.blockId;
          if (!own(pages, pageId)) fail('PAGE_NOT_GENERATED', '目标页面尚未生成', 404);
          if (typeof options.instruction !== 'string' || !options.instruction.trim()) fail('INSTRUCTION_EMPTY', '请填写本区块的修改要求');
          const {analysis,target} = getBlock(pages[pageId],project,pageId,blockId);
          const names = [...analysis.blocks.keys()], index = names.indexOf(blockId);
          task.baseVersion = {pageId, blockId, blockHash:target.hash, pageRulesHash:rulesHash};
          task.instruction = options.instruction;
          task.readOnlyContext = {
            ...contextForPage, currentBlockHtml:target.source,
            adjacentBlockIds: [names[index-1],names[index+1]].filter(Boolean)
          };
        }
      }
      const record = {task, anchor, status:'pending', createdAt:taskNow(), snapshotId:null};
      await this.#save(record);
      return structuredClone(task);
    }));
  }

  // 同一个 packet 既可复制到任意对话客户端，也可写入 exchange/inbox。
  async publishTask(taskId) {
    return this.#run(async () => {
      const record = await this.#read(taskId);
      if (!(await lstat(this.store.config.inboxDir)).isDirectory()) fail('INBOX_PATH_INVALID','inbox 必须为普通目录',400);
      const target = path.join(this.store.config.inboxDir, taskIdCheck(taskId) + '.json');
      const data = formatJson(record.task);
      try {
        await writeFile(target,data,{flag:'wx'});
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!(await lstat(target)).isFile() || await readFile(target,'utf8') !== data) {
          fail('INBOX_FILE_CHANGED','已有不同内容的任务单，未覆盖',409);
        }
      }
      return {taskId, filePath:target, packet:structuredClone(record.task)};
    });
  }
  async getClipboardTask(taskId) {
    return this.#run(async () => {
      const {task} = await this.#read(taskId);
      return formatClipboardTask(task);
    });
  }

  #checkInitAnchor(record, state, context) {
    const expected = record.task.baseVersion.specRevision;
    if (context.restoreEpoch !== record.anchor.restoreEpoch || state.project.specRevision !== expected) {
      taskChanged('STALE_SPEC_REVISION','草案基准版本已变化，请重新发起初稿任务',{
        expected, current:state.project.specRevision, restored:context.restoreEpoch !== record.anchor.restoreEpoch
      });
    }
    if (state.project.pages.length || Object.keys(state.pages).length) taskChanged('STALE_SPEC_REVISION','项目已立项，不能再覆盖初稿');
  }
  async #reviewStale(record, state, context) {
    if (context.restoreEpoch !== record.anchor.restoreEpoch || state.project.specRevision !== record.anchor.formalSpecRevision) return true;
    const active = await this.#activeDraft(state.project,context.restoreEpoch);
    return (active?.task.taskId || null) !== record.anchor.activeDraftTaskId ||
      digest(state.project.confirmedConstraints) !== record.anchor.constraintsHash;
  }
  #checkPageAnchor(record, state, context) {
    const {task,anchor} = record;
    const base = task.baseVersion;
    const project = state.project;
    const page = project.pages.find(item => item.id === base.pageId);
    const currentRules = page ? pageContext(project,base.pageId) : null;
    const currentRulesHash = currentRules ? digest(currentRules) : null;
    const restored = context.restoreEpoch !== anchor.restoreEpoch;
    const exists = own(state.pages,base.pageId);
    if (task.taskType === 'create-page') {
      if (restored || exists || currentRulesHash !== base.pageRulesHash) {
        taskChanged('PAGE_OR_RULES_CHANGED','目标页面或关联规则已变化，请重新发起任务',{
          restored, expected:{pageExists:false,pageRulesHash:base.pageRulesHash},
          current:{pageExists:exists,pageRulesHash:currentRulesHash},
          rulesBefore:anchor.rules,rulesAfter:currentRules
        });
      }
      return;
    }
    let target = null, invalidCurrent = null;
    if (exists && page) {
      try { target = getBlock(state.pages[base.pageId],project,base.pageId,base.blockId).target; }
      catch (error) {
        if (!(error instanceof TaskError)) throw error;
        invalidCurrent = error.message;
      }
    }
    if (restored || !target || target.hash !== base.blockHash || currentRulesHash !== base.pageRulesHash) {
      taskChanged('BLOCK_OR_RULES_CONFLICT','目标区块或本页关联规则已变化，请比对后重新发起任务',{
        restored, expected:{blockHash:base.blockHash,pageRulesHash:base.pageRulesHash},
        current:{blockHash:target?.hash || null,pageRulesHash:currentRulesHash},
        changed:{block:target?.hash !== base.blockHash,rules:currentRulesHash !== base.pageRulesHash},
        blockBefore:task.readOnlyContext.currentBlockHtml,blockAfter:target?.source || null,
        rulesBefore:anchor.rules,rulesAfter:currentRules,invalidCurrent
      });
    }
  }
  async #markApplied(record, result = {}) {
    record.status = 'applied';
    record.snapshotId = result.snapshotId ?? null;
    record.changed = result.changed === true;
    record.appliedAt = taskNow();
    delete record.error;
    delete record.commitIntent;
    await this.#save(record);
  }
  async #recoverIntent(record) {
    if (!record.commitIntent) return false;
    const intent = record.commitIntent;
    return this.store.inspectProject(record.task.projectId,async (state, context) => {
      const currentHash = digest(state);
      if (context.restoreEpoch === intent.restoreEpoch && currentHash === intent.afterHash) {
        const snapshot = await this.store.snapshots.read(record.task.projectId,intent.snapshotId);
        if (digest(snapshot.state) !== intent.beforeHash) fail('TASK_SNAPSHOT_MISMATCH','任务提交快照完整性不一致',409);
        await this.#markApplied(record,{changed:true,snapshotId:intent.snapshotId});
        return true;
      }
      if (context.restoreEpoch !== intent.restoreEpoch || currentHash !== intent.beforeHash) {
        taskChanged('TASK_COMMIT_STATE_CHANGED','先前提交的项目状态已变化，停止自动重试；请检查当前版本和快照',{
          snapshotId:intent.snapshotId
        });
      }
      return false;
    });
  }
  async #applyPage(record,payload) {
    const {task} = record;
    const html = validateHtmlPayload(payload,task);
    const resultDigest = digest(payload);
    if (record.commitIntent && record.commitIntent.resultDigest !== resultDigest) {
      fail('TASK_RETRY_MISMATCH','已有待恢复的提交，只能重试同一份回包');
    }
    await this.store.mutateProject(task.projectId, 'AI 任务 ' + task.taskId + ' / ' + task.taskType,
      (state,context) => {
        this.#checkPageAnchor(record,state,context);
        const {pageId,blockId} = task.baseVersion;
        if (task.taskType === 'create-page') {
          analyzePage(html,state.project,pageId);
          state.pages[pageId] = html;
        } else {
          state.pages[pageId] = replaceBlock(state.pages[pageId],html,state.project,pageId,blockId);
        }
      }, {
        beforeCommit: async ({before,next,restoreEpoch}) => {
          const snapshotId = 'snap-' + task.taskId;
          record.commitIntent = {beforeHash:digest(before),afterHash:digest(next),restoreEpoch,snapshotId,resultDigest};
          await this.#save(record);
          return {snapshotId};
        },
        afterCommit: async result => this.#markApplied(record,result)
      });
  }

  async applyTaskResult(taskId,rawInput) {
    return this.#run(async () => {
      let record;
      try { record = await this.#read(taskId); }
      catch (error) { if (error instanceof TaskError) return errorResult(error); throw error; }
      // 全局记录先查幂等；已应用的任务不再解析、校验或写回第二次。
      if (record.status === 'applied') return publicResult(record,true);
      if (record.status === 'conflict') return {...record.error,taskId,taskStatus:'conflict'};
      try {
        if (await this.#recoverIntent(record)) return publicResult(record,true);
        const payload = validateEnvelope(extractTaskResult(rawInput),record.task);
        const {task} = record;
        if (task.taskType === 'init-draft') {
          await this.store.inspectProject(task.projectId,async (state,context) => {
            this.#checkInitAnchor(record,state,context);
            record.draftSpec = validateDraft(payload,state.project);
            record.draftRevision = await this.#nextDraftRevision(state.project);
            await this.#markApplied(record);
          });
        } else if (task.taskType === 'blind-review') {
          const issues = validateReview(payload,task.input.draftSpec);
          await this.store.inspectProject(task.projectId,async (state,context) => {
            const staleWarning = await this.#reviewStale(record,state,context);
            record.issueCards = issues.map(issue => ({...issue,staleWarning,status:'pending'}));
            await this.#markApplied(record);
          });
        } else await this.#applyPage(record,payload);
        return publicResult(record);
      } catch (error) {
        if (!(error instanceof TaskError)) throw error;
        record.status = error.status === 409 ? 'conflict' : 'rejected';
        record.error = errorResult(error);
        record.failureCount = (record.failureCount || 0) + 1;
        await this.#save(record);
        return {...record.error,taskId,taskStatus:record.status};
      }
    });
  }
  applyClipboard(taskId,rawInput) { return this.applyTaskResult(taskId,rawInput); }

  // M4 的 outbox 监听只调用这里；不接受路径、符号链接、任意其他文件名。
  async applyResultFile(filename) {
    const match = /^(TASK-[A-Za-z0-9_-]+)\.result\.json$/.exec(filename || '');
    if (!match) return errorResult(new TaskError('INVALID_RESULT_FILENAME','结果文件名必须为 TASK-xxx.result.json',400));
    const taskId = match[1];
    let handle, raw;
    try {
      if (!(await lstat(this.store.config.outboxDir)).isDirectory()) return errorResult(new TaskError('OUTBOX_PATH_INVALID','outbox 必须为普通目录',400));
      const file = path.join(this.store.config.outboxDir,filename);
      if (!(await lstat(file)).isFile()) return errorResult(new TaskError('INVALID_RESULT_FILE','结果必须为普通文件',400));
      handle = await open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_RESULT_BYTES) return errorResult(new TaskError('INVALID_RESULT_FILE','结果必须是普通文件且不超过 2 MiB',400));
      raw = await handle.readFile({encoding:'utf8'});
    } catch (error) {
      if (['ENOENT','ELOOP','EISDIR'].includes(error.code)) return errorResult(new TaskError('INVALID_RESULT_FILE','结果文件不存在或不是普通文件',400));
      throw error;
    } finally { await handle?.close(); }
    return this.applyTaskResult(taskId,raw);
  }

  // 初稿只暂存；此方法代表 PM 明确拍板，才一次性写入正式 rules。
  async approveDraft(taskId,options = {}) {
    return this.#run(async () => {
      const record = await this.#read(taskId);
      if (record.task.taskType !== 'init-draft' || record.status !== 'applied' || !record.draftSpec) fail('DRAFT_NOT_AVAILABLE','该任务没有可确认的初稿',409);
      if (record.approval) return {ok:true,alreadyApproved:true,...record.approval};
      const confirmed = options.draftSpec ?? record.draftSpec;
      await this.store.mutateProject(record.task.projectId, 'PM 确认需求初稿 ' + taskId,
        (state,context) => {
          this.#checkInitAnchor(record,state,context);
          const validated = validateDraft(confirmed,state.project);
          Object.assign(state.project,validated);
          if (options.confirmedConstraints !== undefined) {
            if (!Array.isArray(options.confirmedConstraints) || options.confirmedConstraints.some(text => typeof text !== 'string' || !text.trim())) fail('INVALID_CONSTRAINTS','确认约束必须为非空文本列表');
            state.project.confirmedConstraints = [...options.confirmedConstraints];
          }
        }, {
          afterCommit: async result => {
            record.approval = {snapshotId:result.snapshotId,specRevision:result.project.specRevision,approvedAt:taskNow()};
            await this.#save(record);
          }
        });
      return {ok:true,alreadyApproved:false,...record.approval};
    });
  }

  async adoptReviewIssue(taskId,issueId,resolution) {
    return this.#run(async () => {
      const record = await this.#read(taskId);
      const issue = record.issueCards?.find(item => item.id === issueId);
      if (record.task.taskType !== 'blind-review' || record.status !== 'applied' || !issue) fail('ISSUE_NOT_FOUND','未找到盲审意见',404);
      if (issue.status === 'adopted') return {ok:true,alreadyAdopted:true,...issue.adoption};
      if (issue.status === 'dismissed') fail('ISSUE_DISMISSED','该意见已经忽略，请重新发起评审',409);
      if (!resolution || typeof resolution.confirmedConstraint !== 'string' || !resolution.confirmedConstraint.trim() ||
          !Number.isSafeInteger(resolution.expectedSpecRevision)) fail('RESOLUTION_REQUIRED','PM 必须填写确认后的规则及当前 specRevision');
      await this.store.mutateProject(record.task.projectId,'PM 采纳盲审 ' + issueId,
        (state,context) => {
          const project = state.project;
          if (project.specRevision !== resolution.expectedSpecRevision) taskChanged('STALE_SPEC_REVISION','正式需求已变化，请重新确认本条意见');
          if (!project.pages.length) fail('DRAFT_NOT_CONFIRMED','请先确认需求初稿，再逐条采纳盲审意见',409);
          const stale = issue.staleWarning || context.restoreEpoch !== record.anchor.restoreEpoch ||
            digest(draftProjection(project)) !== record.anchor.draftHash ||
            digest(project.confirmedConstraints) !== record.anchor.constraintsHash;
          if (stale && resolution.allowStale !== true) taskChanged('STALE_REVIEW_REQUIRES_CONFIRMATION','盲审草案已变化，需人工重新核对并确认采纳');
          if (resolution.patch !== undefined) {
            if (!resolution.patch || typeof resolution.patch !== 'object' || Array.isArray(resolution.patch) ||
              Object.keys(resolution.patch).some(key => !DRAFT_KEYS.includes(key))) fail('INVALID_RULE_PATCH','只能修改显式业务规则字段');
            const spec = validateDraft({...draftProjection(project),...resolution.patch},project);
            Object.assign(project,spec);
            // 规则采纳不会删除实际已生成页面（由 ProjectStore 的配对校验兜底）。
          }
          if (issue.pages.some(id => !project.pages.some(page => page.id === id))) fail('ISSUE_PAGE_CHANGED','意见关联页面已不存在，请先确认页面规则');
          if (!project.confirmedConstraints.includes(resolution.confirmedConstraint.trim())) project.confirmedConstraints.push(resolution.confirmedConstraint.trim());
        }, {
          afterCommit: async result => {
            issue.status = 'adopted';
            issue.adoption = {snapshotId:result.snapshotId, specRevision:result.project.specRevision, confirmedConstraint:resolution.confirmedConstraint.trim(), adoptedAt:taskNow()};
            await this.#save(record);
          }
        });
      return {ok:true,alreadyAdopted:false,...issue.adoption};
    });
  }
  async dismissReviewIssue(taskId,issueId) {
    return this.#run(async () => {
      const record = await this.#read(taskId);
      const issue = record.issueCards?.find(item => item.id === issueId);
      if (!issue) fail('ISSUE_NOT_FOUND','未找到盲审意见',404);
      if (issue.status === 'adopted') fail('ISSUE_ADOPTED','已采纳意见不可直接忽略，请通过需求修改或快照恢复',409);
      issue.status = 'dismissed';
      await this.#save(record);
      return {ok:true};
    });
  }
}

export function formatClipboardTask(task) {
  const envelope = '返回一个 JSON 对象，必须包含 taskId、原样 baseVersion、payload，不要修改任务身份。';
  const instructions = {
    'init-draft': [
      '仅起草需求，不生成代码，不自行确认未知业务规则。payload 必须且只能包含以下五项：',
      'roles: [{id,name}]；pages: [{id,title,viewport,states:[{id,label,locked?}]}]，viewport 为 mobile 或 desktop。',
      'fields: 以字段 ID 为键，值为 {id,label,required,pages,roleAccess,validation?,errorMessage?,requiredMessage?,defaultValue?}。',
      'actions: 以动作 ID 为键，值为 {id,label,roleAccess,rule?,pages?}。',
      'openQuestions: [{id,pages,question,options,suggestedRule?}]，没有问题时填空数组。',
      '所有 ID 使用字母数字、短横线、下划线；对象键与内部 id 一致，pages 为声明过的页面 ID 数组，roleAccess 以已声明角色 ID 为键，值仅为 hidden / readonly / editable。',
      'validation 可为空字符串、11位手机号、邮箱、数字、整数，或 {type,value?,min?,max?}（length/minLength/maxLength/range/phone-cn/email/number/integer）；不明确规则写入待确认问题。'
    ].join('\n'),
    'blind-review':'仅根据 input 的三项材料进行业务盲审。payload.issues 为 [{id,severity,pages,question,suggestedRule}]；severity 为 high/medium/low，pages 为草案页面 ID 数组。仅建议、不替 PM 决策；没有意见返回空数组。',
    'create-page':'仅生成指定页面的 HTML 片段。payload 为 {pageId,html}。每个顶层业务区块须使用成对 <!-- @block:start id="xxx" --> / <!-- @block:end id="xxx" --> 注释及唯一对应的 data-block="xxx" 根节点。每个显式非空元素完整闭合。只用 readOnlyContext 中的标签、官方样式类和声明式属性；输入控件关联 data-field，按钮关联已声明 data-action 或纯导航/弹窗；按需使用 data-field-mode="display" 和 data-field-value 展示共享数据。不使用脚本、内联样式、外链，也不在 HTML 中重复定义必填规则。',
    'replace-block':'仅修改指定区块，payload 为 {pageId,blockId,html}；html 仅含对应 data-block 根节点（不要返回起止注释或整页），完整闭合所有非空元素；只用给定标签、样式类、声明式属性，输入控件关联 data-field，按钮关联已声明动作或导航。不新增未声明字段或动作，不使用脚本、内联样式及外链，不改其他区块。'
  };
  return envelope + '\n' + instructions[task.taskType] + '\n\n' + formatJson(task);
}
