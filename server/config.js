import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, realpath, lstat } from 'node:fs/promises';

export const PROGRAM_DIR = fileURLToPath(new URL('../', import.meta.url));
export const SEEDS_DIR = path.join(PROGRAM_DIR, 'seeds');

// 对尚未创建的目录也解析已有祖先的真实路径，避免经符号链接形成目录重叠。
async function canonicalPath(dir) {
  const absolute = path.resolve(dir);
  try {
    return await realpath(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) throw error;
    return path.join(await canonicalPath(parent), path.basename(absolute));
  }
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) &&
    relative !== '..' && !relative.startsWith('..' + path.sep));
}

export async function resolveConfig(options = {}) {
  const base = path.join(os.homedir(), '.pm-proto-workbench');
  const programDir = await canonicalPath(PROGRAM_DIR);
  const storeDir = await canonicalPath(options.storeDir ?? process.env.PROTO_STORE_DIR ?? path.join(base, 'store'));
  const exchangeDir = await canonicalPath(options.exchangeDir ?? process.env.PROTO_EXCHANGE_DIR ?? path.join(base, 'exchange'));
  const zones = [['程序目录', programDir], ['正式存储区', storeDir], ['任务交换区', exchangeDir]];
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const [a, aDir] = zones[i];
      const [b, bDir] = zones[j];
      if (contains(aDir, bDir) || contains(bDir, aDir)) {
        throw new Error(`三区隔离失败：${a}与${b}不得互相包含或重合`);
      }
    }
  }
  return Object.freeze({
    programDir, storeDir, exchangeDir,
    seedsDir: path.join(programDir, 'seeds'),
    inboxDir: path.join(exchangeDir, 'inbox'),
    outboxDir: path.join(exchangeDir, 'outbox')
  });
}

export async function initializeLayout(options = {}) {
  const config = await resolveConfig(options);
  await Promise.all([config.storeDir, config.exchangeDir]
    .map(dir => mkdir(dir, { recursive: true })));
  // 创建后重新解析，避免已有路径别名或文件系统大小写规则造成重合。
  const checked = await resolveConfig({ storeDir: config.storeDir, exchangeDir: config.exchangeDir });
  for (const dir of [checked.inboxDir, checked.outboxDir]) {
    try {
      const stat = await lstat(dir);
      if (!stat.isDirectory()) throw new Error(`交换子目录必须为普通目录，不允许符号链接：${dir}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(dir);
    }
  }
  return checked;
}
