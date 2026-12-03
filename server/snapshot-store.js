import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, readdir, rename, rm } from 'node:fs/promises';
import { assertId, validateState, sameState } from './project-schema.js';
import { formatJson, readState, writeState } from './state-files.js';

function digest(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex');
}
function stateHashes(state) {
  return {
    project: digest(formatJson(state.project)),
    pages: Object.fromEntries(Object.entries(state.pages)
      .sort(([a], [b]) => a.localeCompare(b)).map(([id, html]) => [id, digest(html)]))
  };
}

export class SnapshotStore {
  constructor(storeDir) {
    this.storeDir = storeDir;
  }
  historyDir(projectId) {
    return path.join(this.storeDir, assertId(projectId, '项目 ID'), '.history');
  }
  async create(projectId, state, reason = '手动备份', requestedId) {
    validateState(state, projectId);
    const history = this.historyDir(projectId);
    await mkdir(history, { recursive: true });
    const snapshotId = requestedId ?? ('snap-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
    assertId(snapshotId, '快照 ID');
    if (!snapshotId.startsWith('snap-')) throw new Error('快照 ID 必须以 snap- 开头');
    if (requestedId) {
      try {
        const previous = await this.read(projectId, snapshotId);
        if (!sameState(previous.state, state)) throw new Error('固定快照 ID 已被不同项目状态占用');
        return previous.metadata;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    const temp = await mkdtemp(path.join(history, '.pending-'));
    try {
      await writeState(temp, state);
      const metadata = {
        snapshotId, projectId, createdAt: new Date().toISOString(),
        reason: String(reason), specRevision: state.project.specRevision,
        hashes: stateHashes(state)
      };
      await writeFile(path.join(temp, 'snapshot.json'), formatJson(metadata), { flag: 'wx' });
      await rename(temp, path.join(history, snapshotId));
      return metadata;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  async read(projectId, snapshotId) {
    assertId(snapshotId, '快照 ID');
    const dir = path.join(this.historyDir(projectId), snapshotId);
    const state = await readState(dir, projectId);
    const metadata = JSON.parse(await readFile(path.join(dir, 'snapshot.json'), 'utf8'));
    if (metadata.snapshotId !== snapshotId || metadata.projectId !== projectId ||
        metadata.specRevision !== state.project.specRevision ||
        JSON.stringify(metadata.hashes) !== JSON.stringify(stateHashes(state))) {
      throw new Error('快照完整性校验失败，未执行恢复');
    }
    return { metadata, state };
  }
  async list(projectId) {
    const history = this.historyDir(projectId);
    let entries;
    try {
      entries = await readdir(history, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('snap-')) continue;
      const metadata = JSON.parse(await readFile(path.join(history, entry.name, 'snapshot.json'), 'utf8'));
      result.push(metadata);
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.snapshotId.localeCompare(a.snapshotId));
  }
}
