import { isDeepStrictEqual } from 'node:util';

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const ACCESS = new Set(['hidden', 'readonly', 'editable']);

export function assertId(value, label = 'ID') {
  if (typeof value !== 'string' || !ID_PATTERN.test(value) ||
      ['__proto__', 'prototype', 'constructor'].includes(value)) {
    throw new Error(`${label} 不合法：${String(value)}`);
  }
  return value;
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(`${label} 必须是对象`);
  }
}
function array(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label} 必须是数组`);
}
function string(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} 不能为空`);
}
function uniqueIds(items, label) {
  array(items, label);
  const ids = new Set();
  for (const item of items) {
    object(item, label);
    assertId(item.id, label + '.id');
    if (ids.has(item.id)) throw new Error(`${label} ID 重复：${item.id}`);
    ids.add(item.id);
  }
  return ids;
}

function stringList(value, label) {
  array(value, label);
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) throw new Error(`${label} 中的每一项都必须是非空文本`);
  }
}

export function validatePrd(prd, pageIds) {
  if (prd === undefined || prd === null) return;
  object(prd, 'prd');
  const allowedKeys = new Set(['background', 'goals', 'inScope', 'outOfScope', 'businessFlows', 'businessRules', 'pageSpecs', 'acceptanceCriteria']);
  for (const key of Object.keys(prd)) {
    if (!allowedKeys.has(key)) throw new Error(`prd 包含不支持的字段：${key}`);
  }
  if (prd.background !== undefined && typeof prd.background !== 'string') throw new Error('prd.background 必须是文本');
  for (const listKey of ['goals', 'inScope', 'outOfScope', 'businessRules', 'acceptanceCriteria']) {
    if (prd[listKey] !== undefined) stringList(prd[listKey], `prd.${listKey}`);
  }
  if (prd.businessFlows !== undefined) {
    array(prd.businessFlows, 'prd.businessFlows');
    for (const flow of prd.businessFlows) {
      object(flow, 'prd.businessFlows[]');
      string(flow.title, 'prd.businessFlows[].title');
      stringList(flow.steps, 'prd.businessFlows[].steps');
    }
  }
  if (prd.pageSpecs !== undefined) {
    object(prd.pageSpecs, 'prd.pageSpecs');
    for (const [pageId, spec] of Object.entries(prd.pageSpecs)) {
      assertId(pageId, 'prd.pageSpecs 页面 ID');
      if (pageIds && !pageIds.has(pageId)) throw new Error(`prd.pageSpecs 引用了不存在的页面：${pageId}`);
      object(spec, `prd.pageSpecs.${pageId}`);
      if (spec.purpose !== undefined && typeof spec.purpose !== 'string') throw new Error(`prd.pageSpecs.${pageId}.purpose 必须是文本`);
      for (const listKey of ['modules', 'interactions', 'edgeCases']) {
        if (spec[listKey] !== undefined) stringList(spec[listKey], `prd.pageSpecs.${pageId}.${listKey}`);
      }
    }
  }
}

export function validateProject(project, expectedId = project?.id) {
  object(project, 'project.json');
  assertId(project.id, '项目 ID');
  if (project.id !== expectedId) throw new Error('项目 ID 与目录不一致');
  string(project.title, '项目名称');
  if (!['mobile', 'desktop'].includes(project.viewport)) throw new Error('项目 viewport 必须为 mobile 或 desktop');
  if (!Number.isSafeInteger(project.specRevision) || project.specRevision < 0) throw new Error('specRevision 必须是非负整数');
  if (typeof project.rawRequirement !== 'string') throw new Error('rawRequirement 必须是文本');
  array(project.confirmedConstraints, 'confirmedConstraints');
  array(project.openQuestions, 'openQuestions');
  const roleIds = uniqueIds(project.roles, 'roles');
  for (const role of project.roles) string(role.name, '角色名称');
  const pageIds = uniqueIds(project.pages, 'pages');
  for (const page of project.pages) {
    string(page.title, '页面标题');
    if (!['mobile', 'desktop'].includes(page.viewport)) throw new Error(`页面 ${page.id} viewport 不合法`);
    uniqueIds(page.states, `页面 ${page.id} states`);
    for (const state of page.states) {
      string(state.label, '状态名称');
      if (state.locked !== undefined && typeof state.locked !== 'boolean') throw new Error('locked 必须是布尔值');
    }
  }

  for (const [kind, collection] of [['fields', project.fields], ['actions', project.actions]]) {
    object(collection, kind);
    for (const [id, rule] of Object.entries(collection)) {
      assertId(id, kind + ' ID');
      object(rule, kind + '.' + id);
      if (rule.id !== id) throw new Error(`${kind}.${id} ID 不一致`);
      string(rule.label, `${kind}.${id}.label`);
      if (kind === 'fields' && typeof rule.required !== 'boolean') throw new Error(`${id}.required 必须是布尔值`);
      if (kind === 'fields' || rule.pages !== undefined) {
        array(rule.pages, `${id}.pages`);
        for (const pageId of rule.pages) {
          if (!pageIds.has(pageId)) throw new Error(`${id} 绑定的页面不存在：${pageId}`);
        }
      }
      object(rule.roleAccess, `${id}.roleAccess`);
      for (const [roleId, access] of Object.entries(rule.roleAccess)) {
        if (!roleIds.has(roleId) || !ACCESS.has(access)) throw new Error(`${id} 的角色权限不合法：${roleId}=${access}`);
      }
    }
  }
  if (project.prd !== undefined) validatePrd(project.prd, pageIds);
  return project;
}

export function validateState(state, expectedId = state?.project?.id) {
  object(state, '项目状态');
  validateProject(state.project, expectedId);
  object(state.pages, '页面源码集合');
  const declared = new Set(state.project.pages.map(page => page.id));
  for (const [id, html] of Object.entries(state.pages)) {
    assertId(id, '页面 ID');
    if (!declared.has(id)) throw new Error(`页面未在 project.json 声明：${id}`);
    if (typeof html !== 'string' || !html.trim()) throw new Error(`页面源码为空：${id}`);
  }
  // 未生成 HTML 的已声明页面是合法的，支持冷启动流程。
  return state;
}

export function emptyProject({ id, title, viewport = 'mobile', rawRequirement = '' }) {
  return validateProject({
    id, title, viewport, specRevision: 0, rawRequirement,
    confirmedConstraints: [], roles: [], pages: [], fields: {},
    actions: {}, openQuestions: []
  });
}

export function sameState(a, b) {
  return isDeepStrictEqual(a, b);
}
