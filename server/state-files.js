import path from 'node:path';
import { mkdir, readFile, readdir, writeFile, lstat, rename, rm, mkdtemp } from 'node:fs/promises';
import { validateState } from './project-schema.js';

export function formatJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

async function assertRegular(file, directory = false) {
  const stat = await lstat(file);
  if (directory ? !stat.isDirectory() : !stat.isFile()) {
    throw new Error(`不是预期的普通${directory ? '目录' : '文件'}：${file}`);
  }
}

export async function readState(dir, expectedId) {
  await assertRegular(dir, true);
  const jsonPath = path.join(dir, 'project.json');
  const pagesDir = path.join(dir, 'pages');
  await assertRegular(jsonPath);
  await assertRegular(pagesDir, true);
  const project = JSON.parse(await readFile(jsonPath, 'utf8'));
  const pages = Object.create(null);
  const entries = await readdir(pagesDir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') && !entry.name.endsWith('.html')) continue;
    if (!entry.isFile() || !entry.name.endsWith('.html')) throw new Error(`非法页面文件：${entry.name}`);
    pages[entry.name.slice(0, -5)] = await readFile(path.join(pagesDir, entry.name), 'utf8');
  }
  return validateState({ project, pages: { ...pages } }, expectedId);
}

export async function writeState(dir, state) {
  validateState(state);
  await mkdir(dir, { recursive: true });
  const pagesDir = path.join(dir, 'pages');
  await mkdir(pagesDir);
  await writeFile(path.join(dir, 'project.json'), formatJson(state.project), { flag: 'wx' });
  await Promise.all(Object.entries(state.pages).map(([id, html]) =>
    writeFile(path.join(pagesDir, id + '.html'), html, { flag: 'wx' })));
}

// 先写完整候选，再切换文件对；普通 I/O 失败时原地恢复旧文件对。
// 所有调用须持有 ProjectStore 的同项目串行队列。
export async function replaceState(dir, state) {
  const txn = await mkdtemp(path.join(dir, '.txn-'));
  const next = path.join(txn, 'next');
  const previous = path.join(txn, 'previous');
  const names = ['project.json', 'pages'];
  const saved = [];
  const installed = [];
  let keepTransaction = false;
  try {
    await writeState(next, state);
    await mkdir(previous);
    for (const name of names) {
      await rename(path.join(dir, name), path.join(previous, name));
      saved.push(name);
    }
    for (const name of names) {
      await rename(path.join(next, name), path.join(dir, name));
      installed.push(name);
    }
  } catch (error) {
    try {
      for (const name of installed.reverse()) {
        await rename(path.join(dir, name), path.join(next, name));
      }
      for (const name of saved.reverse()) {
        await rename(path.join(previous, name), path.join(dir, name));
      }
    } catch (rollbackError) {
      keepTransaction = true;
      throw new AggregateError([error, rollbackError], `写入与回退均失败；保留事务目录供恢复：${txn}`);
    }
    throw error;
  } finally {
    if (!keepTransaction) await rm(txn, { recursive: true, force: true });
  }
}
