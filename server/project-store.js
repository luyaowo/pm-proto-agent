import path from 'node:path';
import { mkdir, mkdtemp, readdir, rename, rm, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { initializeLayout } from './config.js';
import { assertId, emptyProject, sameState, validateState } from './project-schema.js';
import { replaceCopyText } from './copy-edit.js';
import { readState, writeState, replaceState } from './state-files.js';
import { SnapshotStore } from './snapshot-store.js';

async function readRestoreEpoch(dir) {
  try {
    return (await readFile(path.join(dir, '.history', 'restore-epoch'), 'utf8')).trim();
  } catch (error) {
    if (error.code === 'ENOENT') return 'initial';
    throw error;
  }
}
async function bumpRestoreEpoch(dir) {
  const file = path.join(dir, '.history', 'restore-epoch');
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, randomUUID(), { flag: 'wx' });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

export class ProjectStore {
  #queues = new Map();

  static async open(options = {}) {
    return new ProjectStore(await initializeLayout(options));
  }

  constructor(config) {
    this.config = config;
    this.snapshots = new SnapshotStore(config.storeDir);
  }

  projectDir(projectId) {
    return path.join(this.config.storeDir, assertId(projectId, '项目 ID'));
  }

  // 同一服务实例内，同项目的读取、写回及快照恢复严格串行。
  #run(projectId, operation) {
    assertId(projectId, '项目 ID');
    const previous = this.#queues.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.#queues.set(projectId, next);
    const clean = () => {
      if (this.#queues.get(projectId) === next) this.#queues.delete(projectId);
    };
    next.then(clean, clean);
    return next;
  }

  async #create(projectId, state) {
    validateState(state, projectId);
    const staging = await mkdtemp(path.join(this.config.storeDir, '.new-'));
    try {
      await writeState(staging, state);
      await mkdir(path.join(staging, '.history'));
      await rename(staging, this.projectDir(projectId));
      return state;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async createProject(input) {
    const project = emptyProject(input);
    return this.#run(project.id, async () => {
      try {
        await readState(this.projectDir(project.id), project.id);
        throw new Error(`项目已存在：${project.id}`);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      return this.#create(project.id, { project, pages: {} });
    });
  }

  async seedDemo(projectId = 'demo-aftersales') {
    return this.#run(projectId, async () => {
      try {
        const existing = await readState(this.projectDir(projectId), projectId);
        return { created: false, ...existing };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const seed = await readState(path.join(this.config.seedsDir, 'demo-aftersales'), 'demo-aftersales');
      seed.project.id = projectId;
      const state = await this.#create(projectId, seed);
      return { created: true, ...state };
    });
  }

  async listProjects() {
    const entries = await readdir(this.config.storeDir, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const { project } = await this.getProject(entry.name);
      result.push({ id: project.id, title: project.title, viewport: project.viewport, specRevision: project.specRevision, pageCount: project.pages.length });
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }

  async getProject(projectId) {
    return this.#run(projectId, () => readState(this.projectDir(projectId), projectId));
  }

  // 在同一项目串行队列内读取数据及恢复世代，供任务版本检查使用。
  async inspectProject(projectId, reader) {
    if (typeof reader !== 'function') throw new Error('reader 必须是函数');
    return this.#run(projectId, async () => {
      const dir = this.projectDir(projectId);
      return reader(await readState(dir, projectId), { restoreEpoch: await readRestoreEpoch(dir) });
    });
  }

  async getPage(projectId, pageId) {
    assertId(pageId, '页面 ID');
    const { pages } = await this.getProject(projectId);
    if (!Object.hasOwn(pages, pageId)) throw new Error(`页面未生成：${pageId}`);
    return pages[pageId];
  }

  // 所有变更走同一事务入口；后续任务门禁可在候选状态通过校验后调用。
  async mutateProject(projectId, reason, mutator, options = {}) {
    if (typeof mutator !== 'function') throw new Error('mutator 必须是函数');
    return this.#run(projectId, async () => {
      const dir = this.projectDir(projectId);
      const before = await readState(dir, projectId);
      const next = structuredClone(before);
      const context = { restoreEpoch: await readRestoreEpoch(dir) };
      await mutator(next, context);
      // 业务草案版本由存储层管理；纯 HTML 变更不增加 specRevision。
      next.project.specRevision = before.project.specRevision;
      if (!sameState(before.project, next.project)) next.project.specRevision++;
      validateState(next, projectId);
      if (!sameState(next.project, JSON.parse(JSON.stringify(next.project)))) {
        throw new Error('project.json 必须为可完整往返的 JSON 数据');
      }
      if (sameState(before, next)) {
        const result = { changed: false, snapshotId: null, ...before };
        await options.afterCommit?.(result, context);
        return result;
      }
      // M3 可在落盘前持久化提交意图，并使用固定快照 ID 安全重试。
      const prepared = await options.beforeCommit?.({ before, next, ...context });
      const snapshot = await this.snapshots.create(projectId, before, reason, prepared?.snapshotId);
      await replaceState(dir, next);
      const result = { changed: true, snapshotId: snapshot.snapshotId, ...next };
      await options.afterCommit?.(result, context);
      return result;
    });
  }

  async updateProject(projectId, patch, reason = '修改需求规则') {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('项目更新内容必须为对象');
    if (Object.hasOwn(patch, 'id') || Object.hasOwn(patch, 'specRevision')) throw new Error('项目 ID 与 specRevision 不允许直接修改');
    return this.mutateProject(projectId, reason, state => {
      Object.assign(state.project, structuredClone(patch));
    });
  }

  async updateField(projectId, fieldId, patch) {
    return this.#updateRule(projectId, 'fields', fieldId, patch);
  }

  async updateAction(projectId, actionId, patch) {
    return this.#updateRule(projectId, 'actions', actionId, patch);
  }

  async #updateRule(projectId, kind, id, patch) {
    assertId(id, '规则 ID');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('规则更新内容必须为对象');
    if (Object.hasOwn(patch, 'id')) throw new Error('规则 ID 不允许直接修改');
    return this.mutateProject(projectId, `修改${kind === 'fields' ? '字段' : '动作'}规则：${id}`, ({ project }) => {
      if (!Object.hasOwn(project[kind], id)) throw new Error(`规则不存在：${id}`);
      const rule = project[kind][id];
      const changes = structuredClone(patch);
      if (Object.hasOwn(changes, 'roleAccess')) {
        if (!changes.roleAccess || typeof changes.roleAccess !== 'object' || Array.isArray(changes.roleAccess)) {
          throw new Error('roleAccess 必须是对象');
        }
        changes.roleAccess = { ...rule.roleAccess, ...changes.roleAccess };
      }
      Object.assign(rule, changes);
    });
  }

  // 这是可信本地写入接口，不是外部 AI 回包入口。后者须经过里程碑 3 门禁。
  async writePage(projectId, pageId, html, reason = '保存页面') {
    assertId(pageId, '页面 ID');
    return this.mutateProject(projectId, reason, state => {
      state.pages[pageId] = html;
    });
  }

  async editCopy(projectId, pageId, copyId, text) {
    assertId(pageId, '页面 ID');
    return this.mutateProject(projectId, `修改文案：${pageId}/${copyId}`, state => {
      if (!Object.hasOwn(state.pages, pageId)) throw new Error(`页面未生成：${pageId}`);
      state.pages[pageId] = replaceCopyText(state.pages[pageId], copyId, text);
    });
  }

  async listSnapshots(projectId) {
    return this.#run(projectId, async () => {
      await readState(this.projectDir(projectId), projectId);
      return this.snapshots.list(projectId);
    });
  }

  async createSnapshot(projectId, reason = '手动备份') {
    return this.#run(projectId, async () => {
      const current = await readState(this.projectDir(projectId), projectId);
      return this.snapshots.create(projectId, current, reason);
    });
  }

  async restoreSnapshot(projectId, snapshotId) {
    return this.#run(projectId, async () => {
      const dir = this.projectDir(projectId);
      const current = await readState(dir, projectId);
      // 先校验整对快照的身份、版本与文件哈希，再触碰正式数据。
      const { state: target } = await this.snapshots.read(projectId, snapshotId);
      if (sameState(current, target)) return { changed: false, snapshotId, backupSnapshotId: null, ...current };
      const backup = await this.snapshots.create(projectId, current, `恢复前备份：${snapshotId}`);
      // 不把任务世代存进 project.json，既精确恢复 PRD，又使旧任务不能因版本回退而复活。
      await bumpRestoreEpoch(dir);
      await replaceState(dir, target);
      return { changed: true, snapshotId, backupSnapshotId: backup.snapshotId, ...target };
    });
  }
}
