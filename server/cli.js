import { readFile } from 'node:fs/promises';
import { ProjectStore } from './project-store.js';
import { writeDelivery } from './exporter.js';
import { analyzePage, replaceBlock, removeBlockAndPrune, ALLOWED_CLASSES, ALLOWED_TAGS, DECLARATIVE_HOOKS } from './payload-guard.js';
import { validateDraft } from './task-contract.js';

const USAGE = [
  '可用命令：',
  '  init | demo | list',
  '  export <projectId> <新目录>',
  '  create <projectId> <title> <mobile|desktop> <原始需求或@文件路径>',
  '  apply-spec <projectId> <spec.json路径>',
  '  apply-prd <projectId> <prd.json路径>',
  '  apply-page <projectId> <pageId> <page.html路径>',
  '  replace-block <projectId> <pageId> <blockId> <block.html路径>',
  '  remove-block <projectId> <pageId> <blockId> [--keep-rules]',
  '  update-field <projectId> <fieldId> <patchJson>',
  '  update-action <projectId> <actionId> <patchJson>',
  '  inspect <projectId> [pageId]'
].join('\n');

async function readTextArg(arg) {
  if (!arg) return '';
  return arg.startsWith('@') ? readFile(arg.slice(1), 'utf8') : arg;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error(USAGE);
  const store = await ProjectStore.open();

  if (command === 'init') {
    console.log('正式存储区：' + store.config.storeDir);
    console.log('任务交换区：' + store.config.exchangeDir);
    console.log('三区目录初始化完成。');
    return;
  }
  if (command === 'demo') {
    const result = await store.seedDemo();
    console.log('正式存储区：' + store.config.storeDir);
    console.log(result.created ? '售后双页种子已复制到正式存储区。' : '售后项目已存在，未覆盖当前版本。');
    console.log(JSON.stringify({ id: result.project.id, pages: result.project.pages.map(p => p.title), specRevision: result.project.specRevision }, null, 2));
    return;
  }
  if (command === 'list') {
    console.log(JSON.stringify(await store.listProjects(), null, 2));
    return;
  }
  if (command === 'export') {
    const [projectId, outputDir] = args;
    if (!projectId || !outputDir) throw new Error('用法：node server/cli.js export <projectId> <新目录>');
    const state = await store.getProject(projectId);
    for (const [pageId, html] of Object.entries(state.pages)) analyzePage(html, state.project, pageId);
    console.log(JSON.stringify(await writeDelivery(state, outputDir), null, 2));
    return;
  }
  if (command === 'create') {
    const [id, title, viewport = 'desktop', rawArg = ''] = args;
    if (!id || !title) throw new Error('用法：node server/cli.js create <projectId> <title> <mobile|desktop> <原始需求或@文件>');
    const rawRequirement = await readTextArg(rawArg);
    const created = await store.createProject({ id, title, viewport, rawRequirement });
    console.log(JSON.stringify({ ok: true, id: created.project.id, title: created.project.title, viewport: created.project.viewport }, null, 2));
    return;
  }
  if (command === 'apply-spec') {
    const [projectId, specFile] = args;
    if (!projectId || !specFile) throw new Error('用法：node server/cli.js apply-spec <projectId> <spec.json路径>');
    const raw = JSON.parse(await readFile(specFile, 'utf8'));
    const constraints = Array.isArray(raw.confirmedConstraints) ? raw.confirmedConstraints : undefined;
    const draftInput = {
      roles: raw.roles,
      pages: raw.pages,
      fields: raw.fields,
      actions: raw.actions,
      openQuestions: raw.openQuestions ?? []
    };
    const result = await store.mutateProject(projectId, 'Skill 写入同源业务规格', ({ project }) => {
      const validated = validateDraft(draftInput, project);
      Object.assign(project, validated);
      if (constraints) project.confirmedConstraints = constraints;
      if (raw.prd !== undefined) project.prd = raw.prd;
    });
    console.log(JSON.stringify({
      ok: true,
      projectId,
      specRevision: result.project.specRevision,
      pages: result.project.pages.map(p => p.id),
      snapshotId: result.snapshotId
    }, null, 2));
    return;
  }
  if (command === 'apply-prd') {
    const [projectId, prdFile] = args;
    if (!projectId || !prdFile) throw new Error('用法：node server/cli.js apply-prd <projectId> <prd.json路径>');
    const rawPrd = JSON.parse(await readFile(prdFile, 'utf8'));
    const result = await store.mutateProject(projectId, 'Skill 更新同源 PRD 文档内容', ({ project }) => {
      const prev = project.prd && typeof project.prd === 'object' ? structuredClone(project.prd) : {};
      const next = { ...prev, ...rawPrd };
      if (prev.pageSpecs || rawPrd.pageSpecs) {
        next.pageSpecs = { ...(prev.pageSpecs || {}), ...(rawPrd.pageSpecs || {}) };
      }
      project.prd = next;
    });
    console.log(JSON.stringify({
      ok: true,
      projectId,
      specRevision: result.project.specRevision,
      snapshotId: result.snapshotId
    }, null, 2));
    return;
  }
  if (command === 'apply-page') {
    const [projectId, pageId, htmlFile] = args;
    if (!projectId || !pageId || !htmlFile) throw new Error('用法：node server/cli.js apply-page <projectId> <pageId> <page.html路径>');
    const html = await readFile(htmlFile, 'utf8');
    const result = await store.mutateProject(projectId, 'Skill 写入页面：' + pageId, state => {
      analyzePage(html, state.project, pageId);
      state.pages[pageId] = html;
    });
    const analysis = analyzePage(result.pages[pageId], result.project, pageId);
    console.log(JSON.stringify({
      ok: true,
      projectId,
      pageId,
      blocks: [...analysis.blocks.keys()],
      snapshotId: result.snapshotId
    }, null, 2));
    return;
  }
  if (command === 'replace-block') {
    const [projectId, pageId, blockId, blockFile] = args;
    if (!projectId || !pageId || !blockId || !blockFile) throw new Error('用法：node server/cli.js replace-block <projectId> <pageId> <blockId> <block.html路径>');
    const candidate = await readFile(blockFile, 'utf8');
    const result = await store.mutateProject(projectId, `Skill 局部修改：${pageId}/${blockId}`, state => {
      if (!Object.hasOwn(state.pages, pageId)) throw new Error('目标页面尚未生成：' + pageId);
      state.pages[pageId] = replaceBlock(state.pages[pageId], candidate, state.project, pageId, blockId);
    });
    console.log(JSON.stringify({ ok: true, projectId, pageId, blockId, snapshotId: result.snapshotId }, null, 2));
    return;
  }
  if (command === 'remove-block') {
    const [projectId, pageId, blockId, ...flags] = args;
    if (!projectId || !pageId || !blockId) throw new Error('用法：node server/cli.js remove-block <projectId> <pageId> <blockId> [--keep-rules]');
    const pruneRules = !flags.includes('--keep-rules');
    let summary = null;
    const result = await store.mutateProject(projectId, `Skill 删除区块：${pageId}/${blockId}`, state => {
      summary = removeBlockAndPrune(state, pageId, blockId, { pruneRules });
    });
    console.log(JSON.stringify({
      ok: true,
      projectId,
      pageId,
      removedBlockId: blockId,
      remainingBlocks: summary.remainingBlocks,
      prunedFields: summary.prunedFields,
      prunedActions: summary.prunedActions,
      unlinkedFields: summary.unlinkedFields,
      unlinkedActions: summary.unlinkedActions,
      specRevision: result.project.specRevision,
      snapshotId: result.snapshotId
    }, null, 2));
    return;
  }
  if (command === 'update-field' || command === 'update-action') {
    const [projectId, ruleId, patchStr] = args;
    if (!projectId || !ruleId || !patchStr) throw new Error(`用法：node server/cli.js ${command} <projectId> <ruleId> <patchJson>`);
    const patch = JSON.parse(patchStr);
    const result = command === 'update-field'
      ? await store.updateField(projectId, ruleId, patch)
      : await store.updateAction(projectId, ruleId, patch);
    console.log(JSON.stringify({ ok: true, projectId, ruleId, specRevision: result.project.specRevision, snapshotId: result.snapshotId }, null, 2));
    return;
  }
  if (command === 'inspect') {
    const [projectId, pageId] = args;
    if (!projectId) throw new Error('用法：node server/cli.js inspect <projectId> [pageId]');
    const state = await store.getProject(projectId);
    const out = {
      project: state.project,
      generatedPages: Object.keys(state.pages),
      allowedClasses: ALLOWED_CLASSES,
      allowedTags: ALLOWED_TAGS,
      declarativeHooks: DECLARATIVE_HOOKS
    };
    if (pageId && Object.hasOwn(state.pages, pageId)) {
      const analysis = analyzePage(state.pages[pageId], state.project, pageId);
      out.pageBlocks = Object.fromEntries([...analysis.blocks.entries()].map(([k, v]) => [k, v.source]));
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  throw new Error(USAGE);
}

main().catch(error => {
  console.error(error.code ? `[${error.code}] ${error.message}` : error.message);
  process.exitCode = 1;
});
