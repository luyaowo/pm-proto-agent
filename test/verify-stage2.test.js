import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { ProjectStore } from '../server/project-store.js';
import { buildOfflineHtml, buildPrd, buildDelivery, writeDelivery } from '../server/exporter.js';
import { createZip, crc32 } from '../server/zip.js';
import '../templates/proto-runtime.js';

const { fieldAccess, actionDecision, isPageLocked, validateField, displayValue } = globalThis.ProtoRuntime;
const DEMO = 'demo-aftersales';
const FILL = 'page-apply-fill';
const REVIEW = 'page-apply-review';
const patient = 'patient';
const auditor = 'auditor';
const normal = { id: 'normal', label: '待填写' };
const locked = { id: 'submitted_locked', label: '已提交' };

async function isolated(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-m2-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await ProjectStore.open({
    storeDir: path.join(root, 'store'), exchangeDir: path.join(root, 'exchange')
  });
  return { store, root };
}
function embeddedProject(html) {
  const data = html.match(/<script [^>]*id="project-data">([\s\S]*?)<\/script>/);
  assert.ok(data, '离线 HTML 必须内嵌项目数据');
  return JSON.parse(data[1]);
}
function entriesFromZip(zip) {
  const result = {};
  let cursor = 0;
  while (zip.readUInt32LE(cursor) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(cursor + 6), 0x0800, 'UTF-8 文件名标记');
    assert.equal(zip.readUInt16LE(cursor + 8), 0, 'ZIP store 格式');
    const crc = zip.readUInt32LE(cursor + 14);
    const size = zip.readUInt32LE(cursor + 18);
    const nameSize = zip.readUInt16LE(cursor + 26);
    const extra = zip.readUInt16LE(cursor + 28);
    const start = cursor + 30 + nameSize + extra;
    const name = zip.subarray(cursor + 30, cursor + 30 + nameSize).toString('utf8');
    const data = zip.subarray(start, start + size);
    assert.equal(crc32(data), crc);
    result[name] = data;
    cursor = start + size;
  }
  assert.equal(zip.readUInt32LE(cursor), 0x02014b50, '中央目录存在');
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, 'ZIP 中央目录结束记录');
  assert.equal(zip.readUInt32LE(end + 16), cursor);
  assert.equal(zip.readUInt16LE(end + 10), Object.keys(result).length);
  return result;
}

test('M2-01 基线色板、B/C端尺寸、网格及触控规范', async () => {
  const css = await readFile(new URL('../templates/tokens.css', import.meta.url), 'utf8');
  for (const token of ['--brand-6: #3072f6', '--brand-7: #215acc', '--brand-1: #eaf0fe',
    '--font-1: #18191a', '--border-subtle: #dde0e6', '--radius-sm: 4px', '--radius-lg: 8px',
    'max-width: 1440px', 'minmax(0, 1fr)', 'font-variant-numeric: tabular-nums', 'min-height: 44px', 'font-size: 16px']) {
    assert.ok(css.includes(token), token);
  }
  assert.doesNotMatch(css, /100vw|100vh/);
  const shell = await readFile(new URL('../templates/offline-shell.html', import.meta.url), 'utf8');
  assert.match(shell, /width: 375px; height: 812px/);
  assert.match(shell, /min-height: 100dvh/);
});

test('M2-02 状态锁定 > 角色权限 > 字段；缺省权限不放行', () => {
  const rule = { roleAccess: { patient: 'editable', auditor: 'readonly', hidden: 'hidden' } };
  assert.equal(isPageLocked(locked), true);
  assert.equal(isPageLocked({ id: 'custom', locked: true }), true);
  assert.equal(fieldAccess(rule, patient, normal), 'editable');
  assert.equal(fieldAccess(rule, auditor, normal), 'readonly');
  assert.equal(fieldAccess(rule, patient, locked), 'readonly');
  assert.equal(fieldAccess(rule, 'hidden', locked), 'hidden');
  assert.equal(fieldAccess(rule, 'unknown', normal), 'hidden');
  assert.equal(actionDecision(rule, patient, normal, true).allowed, true);
  assert.equal(actionDecision(rule, auditor, normal, true).allowed, false);
  assert.equal(actionDecision(rule, auditor, normal, true).access, 'readonly');
  assert.equal(actionDecision(rule, 'hidden', normal, true).access, 'hidden');
  assert.equal(actionDecision(rule, patient, locked, true).allowed, false);
  assert.match(actionDecision(rule, patient, locked, true).reason, /锁定/);
  assert.equal(actionDecision(rule, patient, locked, false).allowed, true, '纯导航仍可用');
  assert.equal(actionDecision(null, patient, normal, true, false).allowed, false, '未声明写动作不执行');
  assert.equal(actionDecision(null, patient, locked, false, false).allowed, true);
});

test('M2-03 通用必填与确定性格式校验，不执行自由文本规则', () => {
  const phone = { label: '联系电话', required: true, validation: '11位手机号', errorMessage: '号码无效' };
  assert.equal(validateField(phone, ''), '请填写联系电话');
  assert.equal(validateField(phone, '123'), '号码无效');
  assert.equal(validateField(phone, '13800138000'), '');
  assert.equal(validateField({ ...phone, required: false }, ''), '');
  const qty = { label: '数量', required: true, validation: { type: 'integer' } };
  assert.equal(validateField(qty, '0'), '');
  assert.notEqual(validateField(qty, '1.5'), '');
  assert.equal(validateField({ ...qty, validation: { type: 'range', min: 1, max: 10 } }, '5'), '');
  assert.notEqual(validateField({ ...qty, validation: { type: 'range', min: 1, max: 10 } }, '0'), '');
  assert.match(validateField({ label: '编号', validation: '业务自定义校验' }, '123'), /尚未配置/);
  assert.equal(displayValue(''), '—');
  assert.equal(displayValue(0), '0');
  assert.equal(displayValue(['A', 'B']), 'A、B');
  assert.equal(displayValue(false), '—');
});

test('M2-04 一次修改字段/动作，HTML 内嵌项目规则与 PRD 同步，页面源文件不重绘', async t => {
  const { store } = await isolated(t);
  const baseline = await store.seedDemo();
  const beforePrd = buildPrd(baseline);
  const beforeHtml = await buildOfflineHtml(baseline);
  assert.equal(embeddedProject(beforeHtml).fields.contact_phone.required, false);
  const changed = await store.mutateProject(DEMO, '评审变更', ({ project }) => {
    project.fields.contact_phone.required = true;
    project.actions.submit_apply.roleAccess.auditor = 'hidden';
  });
  assert.deepEqual(changed.pages, baseline.pages);
  const { html, prd } = await buildDelivery(changed);
  assert.equal(embeddedProject(html).specRevision, 1);
  assert.equal(embeddedProject(html).fields.contact_phone.required, true);
  assert.equal(embeddedProject(html).actions.submit_apply.roleAccess.auditor, 'hidden');
  const fieldLine = prd.split('\n').find(line => line.includes('联系电话 |'));
  const actionLine = prd.split('\n').find(line => line.includes('确认提交 |'));
  assert.match(fieldLine, /联系电话 \| 是 \| 11位手机号/);
  assert.match(fieldLine, /请填写联系电话；请输入有效的11位手机号/);
  assert.match(actionLine, /可编辑／可执行 \| 隐藏 \|$/);
  assert.notEqual(prd, beforePrd);
  for (const id of [FILL, REVIEW]) {
    assert.ok(html.includes('<template data-page-tpl="' + id + '">'));
    assert.ok(html.includes(changed.pages[id]));
  }
  assert.doesNotMatch(html, /\b(?:sessionStorage|localStorage)\b|(?:\bfetch\s*\()/);
  assert.match(html, /connect-src 'none'/);
  assert.equal((await store.listSnapshots(DEMO)).length, 1);
});

test('M2-05 离线 ZIP 与独立 PRD 内容一致，ZIP 文件头及 CRC 正确', async t => {
  const { store } = await isolated(t);
  const state = await store.seedDemo();
  const result = await buildDelivery(state);
  const entries = entriesFromZip(result.zip);
  assert.deepEqual(Object.keys(entries), ['index.html', 'PRD.md']);
  assert.equal(entries['index.html'].toString(), result.html);
  assert.equal(entries['PRD.md'].toString(), result.prd);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const chinese = entriesFromZip(createZip({ '原型.txt': '测试' }));
  assert.equal(chinese['原型.txt'].toString(), '测试');
  assert.throws(() => createZip({ '../unsafe': 'invalid' }), /非法 ZIP 文件名/);
});

test('M2-06 成对快照恢复后 PRD 完全回到旧版本', async t => {
  const { store } = await isolated(t);
  const baseline = await store.seedDemo();
  const original = buildPrd(baseline);
  const changed = await store.mutateProject(DEMO, '修改同源需求和界面', ({project, pages}) => {
    project.fields.contact_phone.required = true;
    project.actions.submit_apply.roleAccess.auditor = 'hidden';
    pages[FILL] = pages[FILL].replace('请填写申请信息，核对无误后提交。', '请核对联系电话。');
  });
  assert.notEqual(buildPrd(changed), original);
  const restored = await store.restoreSnapshot(DEMO, changed.snapshotId);
  assert.equal(buildPrd(restored), original);
  assert.deepEqual(restored.pages, baseline.pages);
  assert.deepEqual(embeddedProject(await buildOfflineHtml(restored)), baseline.project);
});

test('M2-07 从零创建非售后的 B 端项目，首个页面即可导出，未生成页有记录', async t => {
  const { store } = await isolated(t);
  await store.createProject({ id: 'inventory', title: '物料登记', viewport: 'desktop', rawRequirement: '登记物料数量' });
  await assert.rejects(buildOfflineHtml(await store.getProject('inventory')), /尚未生成任何页面/);
  await store.updateProject('inventory', {
    roles: [{ id: 'operator', name: '操作员' }],
    pages: [
      { id: 'entry', title: '物料填写', viewport: 'desktop', states: [{ id: 'normal', label: '待填写' }] },
      { id: 'detail', title: '登记详情', viewport: 'desktop', states: [{ id: 'normal', label: '详情' }] }
    ],
    fields: { qty: { id: 'qty', label: '数量', required: true, validation: { type: 'integer' }, pages: ['entry', 'detail'], roleAccess: { operator: 'editable' } } },
    actions: {},
    openQuestions: [{ id: 'Q-01', pages: ['entry'], question: '是否允许登记零数量？', options: ['允许', '不允许'] }]
  });
  await store.writePage('inventory', 'entry', '<section class="desktop-panel" data-block="form"><div data-field="qty"><label>数量</label><input class="desktop-input"></div></section>');
  const result = await buildDelivery(await store.getProject('inventory'));
  assert.ok(result.html.includes('data-page-tpl="entry"'));
  assert.ok(!result.html.includes('data-page-tpl="detail"'));
  assert.match(result.prd, /登记详情.*尚未生成/);
  assert.match(result.prd, /是否允许登记零数量/);
  assert.equal(embeddedProject(result.html).viewport, 'desktop');
  assert.equal(embeddedProject(result.html).fields.qty.validation.type, 'integer');
  assert.ok(!result.html.includes('体外售后'));
});

test('M2-08 导出数据安全内嵌，特殊字符不会破坏文档边界', async t => {
  const { store } = await isolated(t);
  const state = await store.seedDemo();
  state.project.title = 'A & B <原型>';
  state.project.rawRequirement = '说明文本含 </script> 字样及换行\n下一行';
  const html = await buildOfflineHtml(state);
  assert.ok(html.includes('A &amp; B &lt;原型&gt;'));
  assert.ok(html.includes('\\u003c/script\\u003e'));
  assert.equal(embeddedProject(html).rawRequirement, state.project.rawRequirement);
  assert.match(buildPrd(state), /&lt;\/script&gt;/);
});

test('M2-09 双导出落盘，保护已有交付件不覆盖', async t => {
  const { store, root } = await isolated(t);
  const state = await store.seedDemo();
  const target = path.join(root, 'delivery');
  const files = await writeDelivery(state, target);
  assert.deepEqual((await readdir(target)).sort(), ['PRD.md', 'demo-aftersales.zip', 'index.html']);
  const zip = entriesFromZip(await readFile(files.zipPath));
  assert.deepEqual(zip['index.html'], await readFile(files.htmlPath));
  assert.deepEqual(zip['PRD.md'], await readFile(files.prdPath));
  await assert.rejects(writeDelivery(state, target), { code: 'EEXIST' });
});
