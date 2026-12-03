import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createWorkbench } from '../server/index.js';
import { PROGRAM_DIR } from '../server/config.js';
import { crc32 } from '../server/zip.js';
import { digest } from '../server/task-contract.js';
import '../templates/proto-runtime.js';

const execFileAsync = promisify(execFile);
const { fieldAccess, actionDecision, validateField } = globalThis.ProtoRuntime;
const DEMO = 'demo-aftersales';
const FILL = 'page-apply-fill';
const REVIEW = 'page-apply-review';

async function setup(t, seedDemo = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-v01-'));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });
  app = await createWorkbench({
    storeDir: path.join(root, 'store'),
    exchangeDir: path.join(root, 'exchange'),
    seedDemo,
    watchInterval: 25
  });
  return { app, root };
}

async function req(app, method, url, body, expectedStatus = 200) {
  const res = await app.dispatch(method, url, body);
  assert.equal(res.status, expectedStatus, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const val = await fn();
    if (val) return val;
    await delay(25);
  }
  throw new Error('等待异步事件超时');
}

function unzipEntries(zip) {
  const entries = {};
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const crc = zip.readUInt32LE(offset + 14);
    const size = zip.readUInt32LE(offset + 18);
    const nameLen = zip.readUInt16LE(offset + 26);
    const extraLen = zip.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLen + extraLen;
    const name = zip.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const data = zip.subarray(start, start + size);
    assert.equal(crc32(data), crc, `ZIP CRC 校验失败：${name}`);
    entries[name] = data;
    offset = start + size;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50, '缺少 ZIP 中央目录头');
  return entries;
}

function embeddedProject(html) {
  const m = html.match(/<script [^>]*id="project-data">([\s\S]*?)<\/script>/);
  assert.ok(m, '离线 HTML 未找到内嵌 project-data');
  return JSON.parse(m[1]);
}

function wrapBlock(id, innerHtml) {
  return `<!-- @block:start id="${id}" -->\n${innerHtml}\n<!-- @block:end id="${id}" -->`;
}

test('V01-01 [硬指标1] 三区物理隔离、零个人绝对路径、零第三方运行时依赖', async t => {
  const { app } = await setup(t);
  const cfg = await req(app, 'GET', '/api/config');
  assert.notEqual(cfg.storeDir, cfg.exchangeDir);
  assert.ok(!cfg.storeDir.startsWith(PROGRAM_DIR));
  assert.ok(!cfg.exchangeDir.startsWith(PROGRAM_DIR));
  assert.ok((await stat(cfg.skillPath)).isFile());
  assert.deepEqual((await readdir(cfg.exchangeDir)).sort(), ['.agents', 'inbox', 'outbox']);

  const pkg = JSON.parse(await readFile(path.join(PROGRAM_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.engines?.node, '>=22.0.0');
  assert.equal(pkg.dependencies, undefined);

  for (const dir of ['server', 'templates', 'public']) {
    const files = await readdir(path.join(PROGRAM_DIR, dir));
    for (const file of files) {
      if (!/\.(?:js|html|css|md)$/.test(file)) continue;
      const content = await readFile(path.join(PROGRAM_DIR, dir, file), 'utf8');
      assert.doesNotMatch(content, /\/Users\/[A-Za-z0-9._-]+\//, `发现写死个人路径：${dir}/${file}`);
    }
  }
});

test('V01-02 [硬指标2] 路径A联合验收：改一次字段与权限 → 双页、PRD、ZIP 全链路同源一致', async t => {
  const { app } = await setup(t);
  const before = await req(app, 'GET', `/api/projects/${DEMO}`);
  assert.equal(before.project.fields.contact_phone.required, false);
  assert.equal(before.project.actions.submit_apply.roleAccess.auditor, 'editable');

  await req(app, 'PATCH', `/api/projects/${DEMO}/fields/contact_phone`, {
    expectedSpecRevision: 0,
    patch: { required: true }
  });
  await req(app, 'PATCH', `/api/projects/${DEMO}/actions/submit_apply`, {
    expectedSpecRevision: 1,
    patch: { roleAccess: { auditor: 'hidden' } }
  });

  const after = await req(app, 'GET', `/api/projects/${DEMO}`);
  assert.equal(after.project.specRevision, 2);
  assert.deepEqual(after.pages, before.pages, '改业务规则不得重绘页面 HTML 源码');

  const prdRes = await app.dispatch('GET', `/api/projects/${DEMO}/export?format=prd`);
  const zipRes = await app.dispatch('GET', `/api/projects/${DEMO}/export?format=zip`);
  assert.equal(prdRes.status, 200);
  assert.equal(zipRes.status, 200);

  const prdText = prdRes.body.toString('utf8');
  const entries = unzipEntries(zipRes.body);
  assert.deepEqual(Object.keys(entries).sort(), ['PRD.md', 'index.html']);
  assert.equal(entries['PRD.md'].toString('utf8'), prdText);

  const phoneRow = prdText.split('\n').find(line => line.includes('联系电话 |'));
  const submitRow = prdText.split('\n').find(line => line.includes('确认提交 |'));
  assert.ok(phoneRow, 'PRD 中未找到联系电话规则行');
  assert.ok(submitRow, 'PRD 中未找到确认提交动作行');
  assert.match(phoneRow, /contact\\_phone \| 联系电话 \| 是 \| 11位手机号/);
  assert.match(submitRow, /submit\\_apply \| 确认提交 \|.*\| 可编辑／可执行 \| 隐藏 \|$/);

  const offlineHtml = entries['index.html'].toString('utf8');
  const spec = embeddedProject(offlineHtml);
  assert.equal(spec.specRevision, 2);
  assert.equal(spec.fields.contact_phone.required, true);
  assert.equal(spec.actions.submit_apply.roleAccess.auditor, 'hidden');
  assert.ok(offlineHtml.includes('<template data-page-tpl="page-apply-fill">'));
  assert.ok(offlineHtml.includes('<template data-page-tpl="page-apply-review">'));
  assert.ok(offlineHtml.includes('data-field="contact_phone" data-field-mode="display"'));
});

test('V01-03 [硬指标3] 状态 × 角色 × 必填优先级矩阵（含锁定阻断与只读空必填不误拦）', () => {
  const normal = { id: 'normal', label: '待确认' };
  const locked = { id: 'submitted_locked', label: '已提交锁定', locked: true };
  const phoneRule = { label: '联系电话', required: true, validation: '11位手机号', roleAccess: { patient: 'editable', auditor: 'readonly' } };
  const hiddenRule = { label: '内部备注', required: true, roleAccess: { patient: 'hidden', auditor: 'editable' } };
  const submitAction = { roleAccess: { patient: 'editable', auditor: 'hidden' } };
  const backAction = { roleAccess: { patient: 'editable', auditor: 'editable' } };

  // 1. 锁定态 > 角色权限 > 必填：锁定时患者写动作阻断，但纯导航仍放行
  assert.equal(fieldAccess(phoneRule, 'patient', locked), 'readonly');
  assert.equal(fieldAccess(hiddenRule, 'patient', locked), 'hidden');
  assert.equal(actionDecision(submitAction, 'patient', locked, true).allowed, false);
  assert.equal(actionDecision(backAction, 'patient', locked, false).allowed, true);

  // 2. 财务核查角色隐藏提交动作：展示层与执行层均拒绝
  const auditorSubmit = actionDecision(submitAction, 'auditor', normal, true);
  assert.equal(auditorSubmit.allowed, false);
  assert.equal(auditorSubmit.access, 'hidden');

  // 3. 仅可编辑字段参与必填校验：患者对 hiddenRule 为 hidden，财务对 phoneRule 为 readonly，均不因空值误拦
  assert.notEqual(fieldAccess(hiddenRule, 'patient', normal), 'editable');
  assert.notEqual(fieldAccess(phoneRule, 'auditor', normal), 'editable');
  assert.equal(fieldAccess(phoneRule, 'patient', normal), 'editable');
  assert.equal(validateField(phoneRule, ''), '请填写联系电话');
  assert.equal(validateField(phoneRule, '13800138000'), '');
});

test('V01-04 [硬指标4] WHATWG HTML5 真实 DOM 门禁拦截脚本、外链、未闭合与表格节点逃逸', async t => {
  const { app } = await setup(t);
  const baseline = await req(app, 'GET', `/api/projects/${DEMO}`);
  const task = await req(app, 'POST', '/api/tasks', {
    projectId: DEMO,
    taskType: 'replace-block',
    options: { pageId: FILL, blockId: 'block-contact', instruction: '更新联系方式区块' }
  }, 201);

  const badSnippets = [
    '<section class="mobile-section" data-block="block-contact"><script>alert(1)</script></section>',
    '<section class="mobile-section" data-block="block-contact"><style>body{color:red}</style></section>',
    '<section class="mobile-section" data-block="block-contact"><a href="https://evil.example">外链</a></section>',
    '<section class="mobile-section" data-block="block-contact"><div class="mobile-field" onclick="alert(1)">事件</div></section>',
    '<section class="mobile-section" data-block="block-contact"><div class="mobile-field"><p>未闭合</section>',
    '<section class="mobile-section" data-block="block-contact"><table><div>表格逃逸节点</div></table></section>'
  ];

  for (const html of badSnippets) {
    const res = await app.dispatch('POST', `/api/tasks/${task.taskId}/result`, {
      rawInput: JSON.stringify({ taskId: task.taskId, baseVersion: task.baseVersion, payload: { pageId: FILL, blockId: 'block-contact', html } })
    });
    assert.equal(res.status, 422, `应拦截非法片段：${html}`);
  }
  assert.deepEqual((await req(app, 'GET', `/api/projects/${DEMO}`)).pages, baseline.pages);
  assert.equal((await req(app, 'GET', `/api/projects/${DEMO}/snapshots`)).length, 0);

  // 带客套话与 Markdown 围栏的合法片段应容错提取，且非目标区块源码字节完全不变
  const validHtml = task.readOnlyContext.currentBlockHtml.replace(
    '请填写便于售后人员联系您的号码。',
    '请填写 11 位手机号码（仅用于进度通知）。'
  );
  const wrapped = '好的，已按要求修改该区块如下：\n```json\n' + JSON.stringify({
    taskId: task.taskId,
    baseVersion: task.baseVersion,
    payload: { pageId: FILL, blockId: 'block-contact', html: validHtml }
  }) + '\n```\n请查收。';
  const okRes = await req(app, 'POST', `/api/tasks/${task.taskId}/result`, { rawInput: wrapped });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.changed, true);

  const updated = await req(app, 'GET', `/api/projects/${DEMO}`);
  assert.ok(updated.pages[FILL].includes('请填写 11 位手机号码（仅用于进度通知）。'));
  const faultBefore = baseline.pages[FILL].match(/<!-- @block:start id="block-fault" -->[\s\S]*?<!-- @block:end id="block-fault" -->/)[0];
  const faultAfter = updated.pages[FILL].match(/<!-- @block:start id="block-fault" -->[\s\S]*?<!-- @block:end id="block-fault" -->/)[0];
  assert.equal(digest(faultAfter), digest(faultBefore), '非目标区块源码字节必须 100% 不变');
});

test('V01-05 [硬指标5] 规则指纹拦截旧改块 + outbox 与剪贴板双通道重复投递幂等', async t => {
  const { app } = await setup(t);
  app.startWatcher();
  const events = [];
  app.subscribe(ev => events.push(ev));

  // 同时发出两张局部改块任务：T1 测双通道幂等，T2 测关联规则变更后的冲突拦截
  const t1 = await req(app, 'POST', '/api/tasks', {
    projectId: DEMO,
    taskType: 'replace-block',
    options: { pageId: FILL, blockId: 'block-contact', instruction: '优化电话提示' }
  }, 201);
  const t2 = await req(app, 'POST', '/api/tasks', {
    projectId: DEMO,
    taskType: 'replace-block',
    options: { pageId: FILL, blockId: 'block-fault', instruction: '优化故障说明提示' }
  }, 201);

  await req(app, 'POST', `/api/tasks/${t1.taskId}/publish`, {});
  const t1Html = t1.readOnlyContext.currentBlockHtml.replace('请填写便于售后人员联系您的号码。', '请保持手机畅通。');
  const t1Raw = JSON.stringify({ taskId: t1.taskId, baseVersion: t1.baseVersion, payload: { pageId: FILL, blockId: 'block-contact', html: t1Html } });
  const outbox = app.store.config.outboxDir;
  await writeFile(path.join(outbox, `${t1.taskId}.tmp`), t1Raw);
  await rename(path.join(outbox, `${t1.taskId}.tmp`), path.join(outbox, `${t1.taskId}.result.json`));
  await waitFor(() => events.find(e => e.source === 'outbox' && e.taskId === t1.taskId && e.ok));

  // 同一结果再通过剪贴板投递一次：必须幂等忽略，快照总数保持为 1
  const dup = await req(app, 'POST', `/api/tasks/${t1.taskId}/result`, { rawInput: t1Raw });
  assert.equal(dup.alreadyApplied, true);
  assert.equal((await req(app, 'GET', `/api/projects/${DEMO}/snapshots`)).length, 1);

  // 修改本页关联字段规则（未改动 block-fault 源码），旧的 T2 仍须被 pageRulesHash 拦截
  await req(app, 'PATCH', `/api/projects/${DEMO}/fields/contact_phone`, {
    expectedSpecRevision: 0,
    patch: { required: true }
  });
  const t2Html = t2.readOnlyContext.currentBlockHtml.replace('请简要描述问题', '请详细描述故障现象');
  const staleRes = await app.dispatch('POST', `/api/tasks/${t2.taskId}/result`, {
    rawInput: JSON.stringify({ taskId: t2.taskId, baseVersion: t2.baseVersion, payload: { pageId: FILL, blockId: 'block-fault', html: t2Html } })
  });
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.body.code, 'BLOCK_OR_RULES_CONFLICT');
});

test('V01-06 [硬指标6] 成对快照三方同步恢复：HTML、project.json、PRD 与 ZIP 回到同一旧版', async t => {
  const { app } = await setup(t);
  const v0View = await req(app, 'GET', `/api/projects/${DEMO}`);
  const v0Prd = (await app.dispatch('GET', `/api/projects/${DEMO}/export?format=prd`)).body.toString('utf8');

  const copyRes = await req(app, 'PATCH', `/api/projects/${DEMO}/copy`, {
    pageId: FILL,
    copyId: 'phone-hint',
    text: '变更后的文案 & 说明',
    expectedPageHash: v0View.pageHashes[FILL]
  });
  await req(app, 'PATCH', `/api/projects/${DEMO}/fields/contact_phone`, {
    expectedSpecRevision: 0,
    patch: { required: true }
  });
  const v1Prd = (await app.dispatch('GET', `/api/projects/${DEMO}/export?format=prd`)).body.toString('utf8');
  assert.notEqual(v1Prd, v0Prd);

  // 恢复至首次变更前保存的成对快照
  await req(app, 'POST', `/api/projects/${DEMO}/snapshots/${copyRes.snapshotId}/restore`, { confirm: true });
  const restoredView = await req(app, 'GET', `/api/projects/${DEMO}`);
  const restoredPrd = (await app.dispatch('GET', `/api/projects/${DEMO}/export?format=prd`)).body.toString('utf8');
  const restoredZip = unzipEntries((await app.dispatch('GET', `/api/projects/${DEMO}/export?format=zip`)).body);

  assert.deepEqual(restoredView.project, v0View.project);
  assert.deepEqual(restoredView.pages, v0View.pages);
  assert.equal(restoredPrd, v0Prd);
  assert.equal(restoredZip['PRD.md'].toString('utf8'), v0Prd);
  assert.equal(embeddedProject(restoredZip['index.html'].toString('utf8')).fields.contact_phone.required, false);
});

test('V01-07 [硬指标7] 路径B冷启动：空白 B 端项目 → 起草 → 三材料盲审 → 拍板 → 生成首屏 → 导出', async t => {
  const { app } = await setup(t, false);
  const created = await req(app, 'POST', '/api/projects', {
    title: '设备入库审批',
    viewport: 'desktop',
    rawRequirement: '库管录入设备批次与数量，提交后由主管审核入库。'
  }, 201);
  const id = created.project.id;

  const initTask = await req(app, 'POST', '/api/tasks', { projectId: id, taskType: 'init-draft' }, 201);
  const draftPayload = {
    roles: [{ id: 'keeper', name: '库管员' }, { id: 'lead', name: '仓储主管' }],
    pages: [
      { id: 'inbound-form', title: '入库登记', viewport: 'desktop', states: [{ id: 'normal', label: '待提交' }, { id: 'submitted_locked', label: '已提交锁定', locked: true }] }
    ],
    fields: {
      batch_no: { id: 'batch_no', label: '批次号', required: true, validation: { type: 'minLength', value: 4 }, errorMessage: '批次号至少4位', pages: ['inbound-form'], roleAccess: { keeper: 'editable', lead: 'readonly' } },
      qty: { id: 'qty', label: '入库数量', required: true, validation: { type: 'range', min: 1, max: 9999 }, errorMessage: '数量需在 1-9999 之间', pages: ['inbound-form'], roleAccess: { keeper: 'editable', lead: 'readonly' } }
    },
    actions: {
      submit_inbound: { id: 'submit_inbound', label: '提交入库单', rule: '校验批次号与数量后锁定单据', pages: ['inbound-form'], roleAccess: { keeper: 'editable', lead: 'hidden' } }
    },
    openQuestions: [{ id: 'Q-01', pages: ['inbound-form'], question: '单次最大入库数量上限？', options: ['9999', '不限制'] }]
  };
  await req(app, 'POST', `/api/tasks/${initTask.taskId}/result`, {
    rawInput: '```json\n' + JSON.stringify({ taskId: initTask.taskId, baseVersion: initTask.baseVersion, payload: draftPayload }) + '\n```'
  });

  // 盲审必须严格仅含三项业务材料
  const blindTask = await req(app, 'POST', '/api/tasks', { projectId: id, taskType: 'blind-review', options: { draftTaskId: initTask.taskId } }, 201);
  assert.deepEqual(Object.keys(blindTask.input).sort(), ['confirmedConstraints', 'draftSpec', 'rawRequirement']);
  assert.equal(blindTask.readOnlyContext, undefined);
  await req(app, 'POST', `/api/tasks/${blindTask.taskId}/result`, {
    rawInput: JSON.stringify({
      taskId: blindTask.taskId,
      baseVersion: blindTask.baseVersion,
      payload: { issues: [{ id: 'BR-01', severity: 'high', pages: ['inbound-form'], question: '入库数量是否禁止填 0？', suggestedRule: '入库数量至少为 1' }] }
    })
  });

  // PM 确认初稿并逐条采纳盲审意见
  await req(app, 'POST', `/api/tasks/${initTask.taskId}/approve`, { draftSpec: draftPayload, confirmedConstraints: [] });
  await req(app, 'POST', `/api/tasks/${blindTask.taskId}/issues/BR-01/adopt`, {
    confirmedConstraint: '入库数量至少为 1，禁止 0 入库',
    expectedSpecRevision: 1
  });

  // 生成首个 B 端可交互页面并导出
  const pageTask = await req(app, 'POST', '/api/tasks', { projectId: id, taskType: 'create-page', options: { pageId: 'inbound-form' } }, 201);
  const pageHtml = wrapBlock('form-main', [
    '<section class="desktop-panel" data-block="form-main">',
    '  <h1 data-copy-id="page-title">设备入库登记</h1>',
    '  <div class="desktop-field" data-field="batch_no"><label class="desktop-label" for="f-batch">批次号</label><input id="f-batch" class="desktop-input" type="text"></div>',
    '  <div class="desktop-field" data-field="qty"><label class="desktop-label" for="f-qty">入库数量</label><input id="f-qty" class="desktop-input" type="number"></div>',
    '  <button type="button" class="desktop-primary" data-action="submit_inbound" data-write-action data-submit-form data-set-state="submitted_locked">提交入库单</button>',
    '</section>'
  ].join('\n'));
  const applied = await req(app, 'POST', `/api/tasks/${pageTask.taskId}/result`, {
    rawInput: JSON.stringify({ taskId: pageTask.taskId, baseVersion: pageTask.baseVersion, payload: { pageId: 'inbound-form', html: pageHtml } })
  });
  assert.equal(applied.ok, true);

  const zipRes = await app.dispatch('GET', `/api/projects/${id}/export?format=zip`);
  const entries = unzipEntries(zipRes.body);
  const prd = entries['PRD.md'].toString('utf8');
  const html = entries['index.html'].toString('utf8');
  assert.match(prd, /入库数量至少为 1/);
  assert.ok(html.includes('data-page-tpl="inbound-form"'));
  assert.ok(!html.includes('体外售后'));
});

test('V01-08 [硬指标8 离线包安全基线] 单文档零外链、零存储 API、严格 CSP 与内存草稿传值', async t => {
  const { app } = await setup(t);
  const zipRes = await app.dispatch('GET', `/api/projects/${DEMO}/export?format=zip`);
  const entries = unzipEntries(zipRes.body);
  const html = entries['index.html'].toString('utf8');

  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\b(?:sessionStorage|localStorage)\b/);
  assert.doesNotMatch(html, /\bfetch\s*\(/);
  assert.doesNotMatch(html, /https?:\/\/[^\s"'<>]+/i);
  assert.ok(html.includes('memoryDraft'));
});

test('V01-09 [回归修复] CLI export 与 HTTP 导出执行同等 HTML5 门禁检查', async t => {
  const { app, root } = await setup(t);
  await app.store.writePage(DEMO, FILL, '<section><script>alert(1)</script></section>');
  const outDir = path.join(root, 'cli-export-out');
  await assert.rejects(
    execFileAsync(process.execPath, [path.join(PROGRAM_DIR, 'server/cli.js'), 'export', DEMO, outDir], {
      env: { ...process.env, PROTO_STORE_DIR: app.store.config.storeDir, PROTO_EXCHANGE_DIR: app.store.config.exchangeDir }
    }),
    /HTML_FORBIDDEN_TAG|不允许使用标签/
  );
  await assert.rejects(stat(outDir), { code: 'ENOENT' });
});

test('V01-10 [无 node_modules 副本验证] 剔除 .vendor-build 后的干净副本可独立初始化并导出交付包', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-clean-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cleanProgram = path.join(root, 'program');
  await cp(PROGRAM_DIR, cleanProgram, {
    recursive: true,
    filter: src => !src.includes(`${path.sep}.vendor-build`) && !src.includes(`${path.sep}node_modules`)
  });

  const env = {
    ...process.env,
    PROTO_STORE_DIR: path.join(root, 'store'),
    PROTO_EXCHANGE_DIR: path.join(root, 'exchange')
  };
  await execFileAsync(process.execPath, [path.join(cleanProgram, 'server/cli.js'), 'demo'], { env });
  const deliveryDir = path.join(root, 'delivery');
  await execFileAsync(process.execPath, [path.join(cleanProgram, 'server/cli.js'), 'export', DEMO, deliveryDir], { env });

  const files = (await readdir(deliveryDir)).sort();
  assert.deepEqual(files, ['PRD.md', `${DEMO}.zip`, 'index.html']);
  const entries = unzipEntries(await readFile(path.join(deliveryDir, `${DEMO}.zip`)));
  assert.deepEqual(Object.keys(entries).sort(), ['PRD.md', 'index.html']);
});

test('V01-11 [Skill 直连 CLI 闭环] create → apply-spec → apply-page → replace-block → update-field → export', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pm-proto-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = path.join(PROGRAM_DIR, 'server/cli.js');
  const env = {
    ...process.env,
    PROTO_STORE_DIR: path.join(root, 'store'),
    PROTO_EXCHANGE_DIR: path.join(root, 'exchange')
  };

  await execFileAsync(process.execPath, [cli, 'create', 'skill-demo', '调拨试跑', 'desktop', '运营发起调拨审批'], { env });

  const specFile = path.join(root, 'spec.json');
  await writeFile(specFile, JSON.stringify({
    roles: [{ id: 'ops', name: '运营' }, { id: 'finance', name: '财务' }],
    pages: [{ id: 'apply', title: '调拨申请', viewport: 'desktop', states: [{ id: 'normal', label: '待提交' }] }],
    fields: { note: { id: 'note', label: '加急备注', required: false, pages: ['apply'], roleAccess: { ops: 'editable', finance: 'readonly' } } },
    actions: { submit: { id: 'submit', label: '提交调拨', rule: '校验必填', pages: ['apply'], roleAccess: { ops: 'editable', finance: 'hidden' } } },
    openQuestions: []
  }));
  await execFileAsync(process.execPath, [cli, 'apply-spec', 'skill-demo', specFile], { env });

  // 非法 HTML 必须被门禁拦截
  const badFile = path.join(root, 'bad.html');
  await writeFile(badFile, wrapBlock('b1', '<section data-block="b1"><script>alert(1)</script></section>'));
  await assert.rejects(execFileAsync(process.execPath, [cli, 'apply-page', 'skill-demo', 'apply', badFile], { env }), /HTML_FORBIDDEN_TAG|不允许使用标签/);

  // 合法页面通过门禁写入
  const goodFile = path.join(root, 'good.html');
  await writeFile(goodFile, wrapBlock('block-form', '<section class="desktop-panel" data-block="block-form"><div class="desktop-field" data-field="note"><label class="desktop-label" for="n1">加急备注</label><input id="n1" class="desktop-input" type="text"></div><button type="button" class="desktop-primary" data-action="submit" data-submit-form>提交调拨</button></section>'));
  await execFileAsync(process.execPath, [cli, 'apply-page', 'skill-demo', 'apply', goodFile], { env });

  // 局部 replace-block 与同源 update-field
  const nextBlock = path.join(root, 'next-block.html');
  await writeFile(nextBlock, '<section class="desktop-panel" data-block="block-form"><p class="muted" data-copy-id="tip-1">请如实填写加急原因</p><div class="desktop-field" data-field="note"><label class="desktop-label" for="n1">加急备注</label><input id="n1" class="desktop-input" type="text"></div><button type="button" class="desktop-primary" data-action="submit" data-submit-form>提交调拨</button></section>');
  await execFileAsync(process.execPath, [cli, 'replace-block', 'skill-demo', 'apply', 'block-form', nextBlock], { env });
  await execFileAsync(process.execPath, [cli, 'update-field', 'skill-demo', 'note', '{"required":true}'], { env });

  const outDir = path.join(root, 'out');
  await execFileAsync(process.execPath, [cli, 'export', 'skill-demo', outDir], { env });
  const prd = await readFile(path.join(outDir, 'PRD.md'), 'utf8');
  assert.match(prd, /加急备注 \| 是/);
  const html = await readFile(path.join(outDir, 'index.html'), 'utf8');
  assert.ok(html.includes('请如实填写加急原因'));
});
