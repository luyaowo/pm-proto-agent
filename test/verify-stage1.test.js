import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { resolveConfig, PROGRAM_DIR } from '../server/config.js';
import { ProjectStore } from '../server/project-store.js';
import { replaceCopyText } from '../server/copy-edit.js';

const DEMO = 'demo-aftersales';
const FILL = 'page-apply-fill';
const REVIEW = 'page-apply-review';

async function isolated(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-stage1-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await ProjectStore.open({
    storeDir: path.join(root, 'store'),
    exchangeDir: path.join(root, 'exchange')
  });
  return { root, store };
}

test('01 可配置三区隔离；拒绝路径重叠及符号链接绕过', async t => {
  const { root, store } = await isolated(t);
  assert.equal(store.config.storeDir, await resolvePath(path.join(root, 'store')));
  for (const dir of [store.config.storeDir, store.config.inboxDir, store.config.outboxDir]) {
    assert.ok((await stat(dir)).isDirectory());
  }
  assert.deepEqual((await readdir(store.config.exchangeDir)).sort(), ['inbox', 'outbox']);
  await assert.rejects(resolveConfig({ storeDir: PROGRAM_DIR, exchangeDir: path.join(root, 'exchange') }), /三区隔离失败/);
  await assert.rejects(resolveConfig({ storeDir: path.join(root, 'shared'), exchangeDir: path.join(root, 'shared', 'exchange') }), /三区隔离失败/);
  await symlink(store.config.storeDir, path.join(root, 'store-alias'), 'dir');
  await assert.rejects(resolveConfig({ storeDir: store.config.storeDir, exchangeDir: path.join(root, 'store-alias', 'exchange') }), /三区隔离失败/);
  assert.equal((await resolveConfig({})).storeDir.endsWith(path.join('.pm-proto-workbench', 'store')) || Boolean(process.env.PROTO_STORE_DIR), true);
  await rm(store.config.inboxDir, { recursive: true });
  await symlink(store.config.storeDir, store.config.inboxDir, 'dir');
  await assert.rejects(ProjectStore.open({ storeDir: store.config.storeDir, exchangeDir: store.config.exchangeDir }), /交换子目录必须为普通目录/);
});

async function resolvePath(p) {
  const { realpath } = await import('node:fs/promises');
  return realpath(p);
}

test('02 复制只读种子，重启重复初始化不覆盖；字段和动作跨页共用', async t => {
  const { store } = await isolated(t);
  const originalSeed = await readFile(path.join(store.config.seedsDir, DEMO, 'project.json'), 'utf8');
  const first = await store.seedDemo();
  assert.equal(first.created, true);
  assert.equal(first.project.pages.length, 2);
  assert.deepEqual(first.project.fields.contact_phone.pages, [FILL, REVIEW]);
  assert.ok(first.pages[FILL].includes('data-field="contact_phone"'));
  assert.ok(first.pages[REVIEW].includes('data-field="contact_phone" data-field-mode="display"'));
  assert.ok(first.pages[REVIEW].includes('data-action="submit_apply"'));
  await store.updateField(DEMO, 'contact_phone', { required: true });
  const second = await ProjectStore.open({ storeDir: store.config.storeDir, exchangeDir: store.config.exchangeDir });
  const reinit = await second.seedDemo();
  assert.equal(reinit.created, false);
  assert.equal(reinit.project.fields.contact_phone.required, true);
  assert.equal(reinit.project.specRevision, 1);
  assert.equal(await readFile(path.join(store.config.seedsDir, DEMO, 'project.json'), 'utf8'), originalSeed);
  assert.equal((await second.listProjects())[0].pageCount, 2);
});

test('03 空白项目、合法数据与未生成页面持久化；非法写入不污染', async t => {
  const { store } = await isolated(t);
  const initial = await store.createProject({ id: 'empty-01', title: '空白需求', rawRequirement: '原始需求' });
  assert.deepEqual(initial.pages, {});
  assert.equal(initial.project.specRevision, 0);
  await assert.rejects(store.createProject({ id: 'empty-01', title: '覆盖' }), /已存在/);
  await assert.rejects(store.getProject('../other'), /不合法/);
  await assert.rejects(store.writePage('empty-01', 'not-declared', '<p>未声明</p>'), /未在 project.json 声明/);
  await assert.rejects(store.updateProject('empty-01', { specRevision: 3 }), /不允许直接修改/);
  assert.deepEqual(await store.getProject('empty-01'), initial);
  assert.deepEqual(await store.listSnapshots('empty-01'), []);
  const update = await store.updateProject('empty-01', { pages: [{ id: 'first-page', title: '首个页面', viewport: 'mobile', states: [{ id: 'normal', label: '正常' }] }] });
  assert.equal(update.project.specRevision, 1);
  assert.deepEqual(update.pages, {});
  const created = await store.writePage('empty-01', 'first-page', '<p>页面内容</p>');
  assert.equal(created.project.specRevision, 1);
  assert.equal(await store.getPage('empty-01', 'first-page'), '<p>页面内容</p>');
});

test('04 文案精确转义回写，非目标字节和另一页面均保持原样', async t => {
  const { store } = await isolated(t);
  const before = await store.seedDemo();
  const previous = before.pages[FILL];
  const text = '联系 A&B <重要> "电话" 与 \'备注\'';
  const expected = '联系 A&amp;B &lt;重要&gt; &quot;电话&quot; 与 &#39;备注&#39;';
  const changed = await store.editCopy(DEMO, FILL, 'phone-hint', text);
  assert.equal(changed.pages[FILL], previous.replace('请填写便于售后人员联系您的号码。', expected));
  assert.equal(changed.pages[REVIEW], before.pages[REVIEW]);
  assert.deepEqual(changed.project, before.project);
  assert.equal((await store.listSnapshots(DEMO)).length, 1);
  const repeated = await store.editCopy(DEMO, FILL, 'phone-hint', text);
  assert.equal(repeated.changed, false);
  assert.equal((await store.listSnapshots(DEMO)).length, 1);
  await assert.rejects(store.editCopy(DEMO, FILL, 'nonexistent', '缺失'), /找不到/);
  assert.equal(await store.getPage(DEMO, FILL), changed.pages[FILL]);
});

test('05 文案定位拒绝多目标、混合子元素，忽略注释与属性中的同名字符串', () => {
  assert.throws(() => replaceCopyText('<p data-copy-id="x">A</p><span data-copy-id="x">B</span>', 'x', '修改'), /重复/);
  assert.throws(() => replaceCopyText('<p data-copy-id="x"><b>A</b></p>', 'x', '修改'), /子元素/);
  assert.throws(() => replaceCopyText('<p data-copy-id="x">A', 'x', '修改'), /闭合/);
  assert.throws(() => replaceCopyText('<p data-copy-id="x" data-copy-id="y">A</p>', 'x', '修改'), /属性重复/);
  const src = '<!-- <p data-copy-id="x">注释</p> -->\n<div title=\'data-copy-id="x"\'>原样</div><textarea><span data-copy-id="x">字面标签</span></textarea><span data-copy-id=\'x\'>正文</span>';
  assert.equal(replaceCopyText(src, 'x', '新文本'), src.replace('>正文</span>', '>新文本</span>'));
});

test('06 关联字段、权限与 HTML 的成对快照恢复；恢复前自动备份', async t => {
  const { store } = await isolated(t);
  const first = await store.seedDemo();
  const changed = await store.mutateProject(DEMO, '同步调整文案和规则', ({ project, pages }) => {
    project.fields.contact_phone.required = true;
    project.actions.submit_apply.roleAccess.auditor = 'hidden';
    pages[FILL] = replaceCopyText(pages[FILL], 'phone-hint', '联系电话为必填。');
    pages[REVIEW] = replaceCopyText(pages[REVIEW], 'review-intro', '请重点核对联系电话。');
  });
  assert.equal(changed.project.specRevision, 1);
  assert.equal(changed.project.fields.contact_phone.required, true);
  assert.equal(changed.project.actions.submit_apply.roleAccess.auditor, 'hidden');
  assert.equal((await store.listSnapshots(DEMO)).length, 1);
  const snapshotPath = path.join(store.projectDir(DEMO), '.history', changed.snapshotId);
  assert.deepEqual(JSON.parse(await readFile(path.join(snapshotPath, 'project.json'), 'utf8')), first.project);
  assert.equal(await readFile(path.join(snapshotPath, 'pages', FILL + '.html'), 'utf8'), first.pages[FILL]);
  assert.equal(await readFile(path.join(snapshotPath, 'pages', REVIEW + '.html'), 'utf8'), first.pages[REVIEW]);
  const restored = await store.restoreSnapshot(DEMO, changed.snapshotId);
  assert.deepEqual(restored.project, first.project);
  assert.deepEqual(restored.pages, first.pages);
  assert.equal((await store.listSnapshots(DEMO)).length, 2);
  const recovered = await store.restoreSnapshot(DEMO, restored.backupSnapshotId);
  assert.deepEqual(recovered.project, changed.project);
  assert.deepEqual(recovered.pages, changed.pages);
});

test('07 拒绝损坏快照；合法权限更新与无变更不重复备份', async t => {
  const { store } = await isolated(t);
  await store.seedDemo();
  const updated = await store.updateAction(DEMO, 'submit_apply', { roleAccess: { auditor: 'hidden' } });
  assert.equal(updated.project.actions.submit_apply.roleAccess.patient, 'editable');
  assert.equal(updated.project.actions.submit_apply.roleAccess.auditor, 'hidden');
  await assert.rejects(store.updateAction(DEMO, 'submit_apply', { roleAccess: { unknown: 'hidden' } }), /角色权限不合法/);
  await store.updateAction(DEMO, 'submit_apply', { roleAccess: { auditor: 'hidden' } });
  const snapshotDir = path.join(store.projectDir(DEMO), '.history', updated.snapshotId);
  await writeFile(path.join(snapshotDir, 'pages', FILL + '.html'), '<p>损坏</p>');
  await assert.rejects(store.restoreSnapshot(DEMO, updated.snapshotId), /完整性校验失败/);
  assert.deepEqual((await store.getProject(DEMO)).project, updated.project);
  assert.equal((await store.listSnapshots(DEMO)).length, 1);
});

test('08 并发修改依次生效，不丢规则或文案；所有文件写入外置库', async t => {
  const { store } = await isolated(t);
  await store.seedDemo();
  await Promise.all([
    store.updateField(DEMO, 'contact_phone', { required: true }),
    store.updateAction(DEMO, 'submit_apply', { roleAccess: { auditor: 'hidden' } }),
    store.editCopy(DEMO, REVIEW, 'review-intro', '请核对电话。')
  ]);
  const { project, pages } = await store.getProject(DEMO);
  assert.equal(project.specRevision, 2);
  assert.equal(project.fields.contact_phone.required, true);
  assert.equal(project.actions.submit_apply.roleAccess.auditor, 'hidden');
  assert.ok(pages[REVIEW].includes('请核对电话。'));
  assert.equal((await store.listSnapshots(DEMO)).length, 3);
  assert.deepEqual((await readdir(store.projectDir(DEMO))).sort(), ['.history', 'pages', 'project.json']);
  assert.deepEqual(await readdir(store.config.inboxDir), []);
  assert.deepEqual(await readdir(store.config.outboxDir), []);
});
