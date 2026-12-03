import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProjectStore } from '../server/project-store.js';
import { createWorkbench } from '../server/index.js';
import { analyzePage, removeBlock, removeBlockAndPrune } from '../server/payload-guard.js';
import { buildPrd, formatValidationLabel } from '../server/exporter.js';
import { digest } from '../server/task-contract.js';

const runFile = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(REPO_ROOT, 'server/cli.js');

async function isolated(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-v02-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storeDir = path.join(root, 'store');
  const exchangeDir = path.join(root, 'exchange');
  return { root, storeDir, exchangeDir };
}

function makeTwoPageFixture() {
  const project = {
    id: 'v02-demo',
    title: 'v0.2 删块与实时文档验证',
    viewport: 'desktop',
    specRevision: 1,
    rawRequirement: '验证删块字节保护、孤立规则清理与实时 PRD 同步。',
    confirmedConstraints: ['删块后剩余区块字节不变'],
    roles: [
      { id: 'ops', name: '运营专员' },
      { id: 'mgr', name: '区域主管' }
    ],
    pages: [
      {
        id: 'page-apply',
        title: '申请页',
        viewport: 'desktop',
        states: [
          { id: 'normal', label: '待填写' },
          { id: 'submitted_locked', label: '已锁定', locked: true }
        ]
      },
      {
        id: 'page-review',
        title: '复核页',
        viewport: 'desktop',
        states: [{ id: 'normal', label: '待复核' }]
      }
    ],
    fields: {
      shared_code: {
        id: 'shared_code',
        label: '单据编号',
        required: true,
        validation: { type: 'minLength', value: 2 },
        errorMessage: '至少2字符',
        pages: ['page-apply', 'page-review'],
        roleAccess: { ops: 'editable', mgr: 'readonly' }
      },
      only_apply_qty: {
        id: 'only_apply_qty',
        label: '调拨数量',
        required: true,
        validation: { type: 'range', min: 1, max: 500 },
        errorMessage: '范围1~500',
        pages: ['page-apply'],
        roleAccess: { ops: 'editable', mgr: 'readonly' }
      }
    },
    actions: {
      submit_apply: {
        id: 'submit_apply',
        label: '提交申请',
        rule: '校验可编辑必填项后流转',
        pages: ['page-apply'],
        roleAccess: { ops: 'editable', mgr: 'hidden' }
      },
      only_apply_note: {
        id: 'only_apply_note',
        label: '保存草稿',
        rule: '仅申请页附加块可用',
        pages: ['page-apply'],
        roleAccess: { ops: 'editable', mgr: 'hidden' }
      }
    },
    openQuestions: []
  };

  const applyHtml = [
    '<!-- @block:start id="block-header" -->',
    '<header class="desktop-header" data-block="block-header">',
    '  <h1 data-copy-id="title-apply">申请页</h1>',
    '</header>',
    '<!-- @block:end id="block-header" -->',
    '',
    '<!-- @block:start id="block-main" -->',
    '<section class="desktop-panel" data-block="block-main">',
    '  <div class="desktop-field" data-field="shared_code">',
    '    <label class="desktop-label">单据编号</label>',
    '    <input class="desktop-input" type="text">',
    '  </div>',
    '  <div class="desktop-actions">',
    '    <button type="button" class="desktop-primary" data-action="submit_apply" data-submit-form data-goto-page="page-review">提交申请</button>',
    '  </div>',
    '</section>',
    '<!-- @block:end id="block-main" -->',
    '',
    '<!-- @block:start id="block-extra" -->',
    '<section class="desktop-panel" data-block="block-extra">',
    '  <div class="desktop-field" data-field="only_apply_qty">',
    '    <label class="desktop-label">调拨数量</label>',
    '    <input class="desktop-input" type="number">',
    '  </div>',
    '  <div class="desktop-actions">',
    '    <button type="button" class="desktop-secondary" data-action="only_apply_note" data-write-action>保存草稿</button>',
    '  </div>',
    '</section>',
    '<!-- @block:end id="block-extra" -->'
  ].join('\n');

  const reviewHtml = [
    '<!-- @block:start id="block-review" -->',
    '<section class="desktop-panel" data-block="block-review">',
    '  <div class="desktop-field" data-field="shared_code" data-field-mode="display">',
    '    <span data-field-value>—</span>',
    '  </div>',
    '</section>',
    '<!-- @block:end id="block-review" -->'
  ].join('\n');

  return { project, applyHtml, reviewHtml };
}

test('V02-01 removeBlock 字节级无损删块；拒绝删最后一块及破坏弹窗引用', () => {
  const { project, applyHtml, reviewHtml } = makeTwoPageFixture();
  const before = analyzePage(applyHtml, project, 'page-apply');

  const afterHtml = removeBlock(applyHtml, project, 'page-apply', 'block-extra');
  const after = analyzePage(afterHtml, project, 'page-apply');
  assert.deepEqual([...after.blocks.keys()], ['block-header', 'block-main']);
  assert.equal(after.blocks.get('block-header').source, before.blocks.get('block-header').source);
  assert.equal(after.blocks.get('block-main').source, before.blocks.get('block-main').source);

  assert.throws(
    () => removeBlock(reviewHtml, project, 'page-review', 'block-review'),
    err => err.code === 'BLOCK_LAST_REQUIRED'
  );

  const modalHtml = [
    '<!-- @block:start id="block-trigger" -->',
    '<section class="desktop-panel" data-block="block-trigger">',
    '  <button type="button" class="desktop-secondary" data-open-modal="confirm-dlg">打开弹窗</button>',
    '</section>',
    '<!-- @block:end id="block-trigger" -->',
    '<!-- @block:start id="block-modal" -->',
    '<dialog id="confirm-dlg" data-block="block-modal" data-modal="confirm-dlg">',
    '  <button type="button" data-close-modal="confirm-dlg">关闭</button>',
    '</dialog>',
    '<!-- @block:end id="block-modal" -->'
  ].join('\n');
  assert.throws(
    () => removeBlock(modalHtml, project, 'page-apply', 'block-modal'),
    err => err.code === 'HTML_UNKNOWN_MODAL'
  );
});

test('V02-02 删块同步清理孤立字段/动作、保留跨页共享字段，且成对快照完整恢复', async t => {
  const { storeDir, exchangeDir } = await isolated(t);
  const store = await ProjectStore.open({ storeDir, exchangeDir });
  const { project, applyHtml, reviewHtml } = makeTwoPageFixture();
  await store.createProject({ id: project.id, title: project.title, viewport: project.viewport, rawRequirement: project.rawRequirement });
  await store.mutateProject(project.id, '初始化双页', state => {
    Object.assign(state.project, project);
    state.pages['page-apply'] = applyHtml;
    state.pages['page-review'] = reviewHtml;
  });

  // 删除仅在 apply 出现的 block-extra：only_apply_qty 与 only_apply_note 应被清理，shared_code 保持完好
  let summary;
  const afterExtra = await store.mutateProject(project.id, '删除附加块', state => {
    summary = removeBlockAndPrune(state, 'page-apply', 'block-extra', { pruneRules: true });
  });
  assert.deepEqual(summary.remainingBlocks, ['block-header', 'block-main']);
  assert.deepEqual(summary.prunedFields, ['only_apply_qty']);
  assert.deepEqual(summary.prunedActions, ['only_apply_note']);
  assert.equal(Object.hasOwn(afterExtra.project.fields, 'only_apply_qty'), false);
  assert.equal(Object.hasOwn(afterExtra.project.actions, 'only_apply_note'), false);
  assert.deepEqual(afterExtra.project.fields.shared_code.pages, ['page-apply', 'page-review']);

  // 删除 block-main：shared_code 在 page-review 仍被引用，应仅解绑 page-apply，不能被整条删除
  let summaryMain;
  const afterMain = await store.mutateProject(project.id, '删除主块', state => {
    summaryMain = removeBlockAndPrune(state, 'page-apply', 'block-main', { pruneRules: true });
  });
  assert.deepEqual(summaryMain.unlinkedFields, ['shared_code']);
  assert.deepEqual(summaryMain.prunedFields, []);
  assert.deepEqual(afterMain.project.fields.shared_code.pages, ['page-review']);
  assert.deepEqual(summaryMain.prunedActions, ['submit_apply']);

  // 恢复第一次删块前的成对快照：HTML 与被清理的规则必须同时完整回来
  const restored = await store.restoreSnapshot(project.id, afterExtra.snapshotId);
  assert.equal(Object.hasOwn(restored.project.fields, 'only_apply_qty'), true);
  assert.equal(Object.hasOwn(restored.project.actions, 'only_apply_note'), true);
  assert.deepEqual(restored.project.fields.shared_code.pages, ['page-apply', 'page-review']);
  assert.deepEqual([...analyzePage(restored.pages['page-apply'], restored.project, 'page-apply').blocks.keys()], ['block-header', 'block-main', 'block-extra']);
});

test('V02-03 HTTP 实时 PRD 接口可读格式化 & 删块接口全链路联动', async t => {
  const { storeDir, exchangeDir } = await isolated(t);
  const wb = await createWorkbench({ storeDir, exchangeDir });
  t.after(() => wb.close());
  const { project, applyHtml, reviewHtml } = makeTwoPageFixture();
  await wb.store.createProject({ id: project.id, title: project.title, viewport: project.viewport, rawRequirement: project.rawRequirement });
  await wb.store.mutateProject(project.id, '初始化', state => {
    Object.assign(state.project, project);
    state.pages['page-apply'] = applyHtml;
    state.pages['page-review'] = reviewHtml;
  });

  // 1. 校验 formatValidationLabel 与实时 PRD 接口
  assert.equal(formatValidationLabel({ type: 'range', min: 1, max: 500 }), '数值范围 1 - 500');
  assert.equal(formatValidationLabel({ type: 'minLength', value: 2 }), '至少 2 个字符');

  const prdBefore = await wb.dispatch('GET', '/api/projects/' + project.id + '/prd');
  assert.equal(prdBefore.status, 200);
  assert.match(prdBefore.body.markdown, /至少 2 个字符/);
  assert.match(prdBefore.body.markdown, /数值范围 1 - 500/);
  assert.doesNotMatch(prdBefore.body.markdown, /"type":"range"/);

  // 2. 通过 HTTP 删除 block-extra（同步清理规则），再读实时 PRD 立即反映变更
  const current = await wb.store.getProject(project.id);
  const removed = await wb.dispatch('POST', '/api/projects/' + project.id + '/blocks/remove', {
    pageId: 'page-apply',
    blockId: 'block-extra',
    expectedPageHash: digest(current.pages['page-apply']),
    pruneRules: true
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.prunedFields, ['only_apply_qty']);

  const prdAfter = await wb.dispatch('GET', '/api/projects/' + project.id + '/prd');
  assert.equal(prdAfter.status, 200);
  assert.doesNotMatch(prdAfter.body.markdown, /调拨数量/);
  assert.match(prdAfter.body.markdown, /单据编号/);
  assert.equal(prdAfter.body.markdown, buildPrd(await wb.store.getProject(project.id)));
});

test('V02-04 CLI remove-block 默认清理规则与 --keep-rules 保留模式', async t => {
  const { root, storeDir, exchangeDir } = await isolated(t);
  const env = { ...process.env, PROTO_STORE_DIR: storeDir, PROTO_EXCHANGE_DIR: exchangeDir };
  const { project, applyHtml, reviewHtml } = makeTwoPageFixture();
  const specFile = path.join(root, 'spec.json');
  const applyFile = path.join(root, 'apply.html');
  const reviewFile = path.join(root, 'review.html');
  await writeFile(specFile, JSON.stringify(project, null, 2));
  await writeFile(applyFile, applyHtml);
  await writeFile(reviewFile, reviewHtml);

  await runFile(process.execPath, [CLI, 'create', project.id, project.title, 'desktop', project.rawRequirement], { env });
  await runFile(process.execPath, [CLI, 'apply-spec', project.id, specFile], { env });
  await runFile(process.execPath, [CLI, 'apply-page', project.id, 'page-apply', applyFile], { env });
  await runFile(process.execPath, [CLI, 'apply-page', project.id, 'page-review', reviewFile], { env });

  // 测试 --keep-rules：删除区块但保留规则
  const keepOut = await runFile(process.execPath, [CLI, 'remove-block', project.id, 'page-apply', 'block-extra', '--keep-rules'], { env });
  const keepRes = JSON.parse(keepOut.stdout);
  assert.equal(keepRes.ok, true);
  assert.deepEqual(keepRes.remainingBlocks, ['block-header', 'block-main']);
  assert.deepEqual(keepRes.prunedFields, []);

  // 重新写回完整页面，测试默认清理模式
  await runFile(process.execPath, [CLI, 'apply-page', project.id, 'page-apply', applyFile], { env });
  const pruneOut = await runFile(process.execPath, [CLI, 'remove-block', project.id, 'page-apply', 'block-extra'], { env });
  const pruneRes = JSON.parse(pruneOut.stdout);
  assert.equal(pruneRes.ok, true);
  assert.deepEqual(pruneRes.prunedFields, ['only_apply_qty']);
  assert.deepEqual(pruneRes.prunedActions, ['only_apply_note']);
});

test('V02-05 Skill 协议一致性：仓库内置技能含五级边界与回执协议，且与工作区副本一致', async () => {
  const repoSkillPath = path.join(REPO_ROOT, 'skill/SKILL.md');
  const repoSkill = await readFile(repoSkillPath, 'utf8');
  for (const marker of ['五级最小影响面', 'remove-block', '批量画布批注处理约定', '固定输出回执协议', '先 `inspect` 再动手', '回滚锚点']) {
    assert.ok(repoSkill.includes(marker), 'skill/SKILL.md 缺少关键规范：' + marker);
  }
  assert.doesNotMatch(repoSkill, /\/Users\/[^/\s]+/);

  const workspaceSkillPath = path.resolve(REPO_ROOT, '../../.agents/skills/pm-proto/SKILL.md');
  if (existsSync(workspaceSkillPath)) {
    const wsSkill = await readFile(workspaceSkillPath, 'utf8');
    assert.equal(wsSkill, repoSkill, '工作区 .agents/skills/pm-proto/SKILL.md 必须与仓库 skill/SKILL.md 完全一致');
  }
});

test('V02-06 成品级同源 PRD 层：apply-prd、PATCH /prd、逐页详述、流程与验收标准全链路生效', async t => {
  const { root, storeDir, exchangeDir } = await isolated(t);
  const env = { ...process.env, PROTO_STORE_DIR: storeDir, PROTO_EXCHANGE_DIR: exchangeDir };
  const { project, applyHtml, reviewHtml } = makeTwoPageFixture();
  const specFile = path.join(root, 'spec.json');
  const applyFile = path.join(root, 'apply.html');
  const reviewFile = path.join(root, 'review.html');
  const prdFile = path.join(root, 'prd.json');
  await writeFile(specFile, JSON.stringify(project, null, 2));
  await writeFile(applyFile, applyHtml);
  await writeFile(reviewFile, reviewHtml);
  await writeFile(prdFile, JSON.stringify({
    background: '打通区域备品调拨从发起、审批到锁定的线上闭环。',
    goals: ['减少线下表格核对耗时', '审批通过后自动锁单防篡改'],
    inScope: ['备品申请填写', '审批核对与锁定'],
    outOfScope: ['ERP 财务记账'],
    businessFlows: [{ title: '调拨主流程', steps: ['运营填写单据编号与数量后提交', '主管审核通过并锁定整单'] }],
    businessRules: ['单据编号至少 2 位字符', '审批锁定后不可再次修改'],
    pageSpecs: {
      'page-apply': {
        purpose: '大区运营发起备品调拨申请。',
        modules: ['顶部页头：展示标题', '主表单区：填写单据编号并提交'],
        interactions: ['点击提交申请校验后跳至审批页'],
        edgeCases: ['必填项为空时内联阻断提交']
      }
    },
    acceptanceCriteria: ['【正向流转】填写合法单据编号与数量后可进入审批页', '【锁定态】主管审批通过后表单只读']
  }, null, 2));

  await runFile(process.execPath, [CLI, 'create', project.id, project.title, 'desktop', project.rawRequirement], { env });
  await runFile(process.execPath, [CLI, 'apply-spec', project.id, specFile], { env });
  await runFile(process.execPath, [CLI, 'apply-page', project.id, 'page-apply', applyFile], { env });
  await runFile(process.execPath, [CLI, 'apply-page', project.id, 'page-review', reviewFile], { env });
  const prdOut = await runFile(process.execPath, [CLI, 'apply-prd', project.id, prdFile], { env });
  assert.equal(JSON.parse(prdOut.stdout).ok, true);

  const wb = await createWorkbench({ storeDir, exchangeDir });
  t.after(() => wb.close());
  const prdRes = await wb.dispatch('GET', '/api/projects/' + project.id + '/prd');
  assert.equal(prdRes.status, 200);
  const mdText = prdRes.body.markdown;
  assert.match(mdText, /## 1\. 需求背景与项目目标/);
  assert.match(mdText, /减少线下表格核对耗时/);
  assert.match(mdText, /## 3\. 核心业务流程与状态流转/);
  assert.match(mdText, /调拨主流程/);
  assert.match(mdText, /## 5\. 页面功能详述（逐页同源）/);
  assert.match(mdText, /点击「提交申请」→ 跳转至 复核页（page-review）/);
  assert.match(mdText, /## 6\. 验收标准（QA 测试清单）/);
  assert.match(mdText, /【正向流转】/);

  // 通过 HTTP PATCH /prd 更新目标并核对同步生效
  const patched = await wb.dispatch('PATCH', '/api/projects/' + project.id + '/prd', {
    expectedSpecRevision: prdRes.body.specRevision,
    prd: { goals: ['审批通过后自动锁单防篡改', '导出即交付研发'] }
  });
  assert.equal(patched.status, 200);
  const prdAfter = await wb.dispatch('GET', '/api/projects/' + project.id + '/prd');
  assert.match(prdAfter.body.markdown, /导出即交付研发/);
  assert.match(prdAfter.body.markdown, /调拨主流程/);
});
