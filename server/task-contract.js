import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertId, validateProject } from './project-schema.js';

export const TASK_TYPES = ['init-draft', 'blind-review', 'create-page', 'replace-block'];
export const MAX_RESULT_BYTES = 2 * 1024 * 1024;
export class TaskError extends Error {
  constructor(code, message, status = 422, details = undefined) {
    super(message);
    this.name = 'TaskError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status, details) => { throw new TaskError(code, message, status, details); };
const own = (obj, key) => Object.hasOwn(obj, key);
const isObject = obj => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(obj));
function object(obj, label) {
  if (!isObject(obj)) fail('INVALID_PAYLOAD', label + ' 必须是对象');
}
function keys(obj, required, optional, label) {
  object(obj, label);
  for (const k of required) if (!own(obj, k)) fail('MISSING_PROPERTY', label + ' 缺少 ' + k);
  for (const k of Object.keys(obj)) if (!required.includes(k) && !optional.includes(k)) {
    fail('UNEXPECTED_PROPERTY', label + ' 含不允许的属性 ' + k);
  }
}
function str(value, label, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) fail('INVALID_PAYLOAD', label + ' 必须是' + (allowEmpty ? '字符串' : '非空字符串'));
}
function array(obj, label) {
  if (!Array.isArray(obj)) fail('INVALID_PAYLOAD', label + ' 必须是数组');
}
function id(value, label) {
  try { assertId(value, label); } catch (e) { fail('INVALID_PAYLOAD', e.message); }
}
export const stableJson = value => JSON.stringify(value, (_, item) => {
  if (!isObject(item)) return item;
  const sorted = Object.create(null);
  for (const key of Object.keys(item).sort()) sorted[key] = item[key];
  return sorted;
});
export const digest = value => 'sha256:' + createHash('sha256').update(typeof value === 'string' ? value : stableJson(value), 'utf8').digest('hex');
export const equal = isDeepStrictEqual;

function checkJsonComplexity(value) {
  const stack = [{ value, depth: 0 }];
  let count = 0;
  while (stack.length) {
    const entry = stack.pop();
    if (++count > 100000 || entry.depth > 60) fail('RESULT_TOO_COMPLEX', '回包 JSON 层级或数据项过多');
    if (entry.value !== null && typeof entry.value === 'object') {
      for (const child of Object.values(entry.value)) stack.push({ value: child, depth: entry.depth + 1 });
    }
  }
  return value;
}
function candidatesFromText(raw) {
  const values = [];
  const decode = candidate => {
    let value;
    try { value = JSON.parse(candidate.trim()); } catch { return; }
    if (isObject(value)) values.push(checkJsonComplexity(value));
  };
  decode(raw);
  // Markdown 围栏、寒暄、说明文字均可兼容，绝不执行或自动补全 JSON。
  for (const match of raw.matchAll(/(?:^|\n)[ \t]*\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\x60{3}(?=\s|$)/gi)) decode(match[1]);
  let start = -1, depth = 0, quoted = false, escaped = false;
  for (let index = 0; index < raw.length; index++) {
    const ch = raw[index];
    if (start === -1) {
      if (ch === '{') { start = index; depth = 1; quoted = false; escaped = false; }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      decode(raw.slice(start, index + 1));
      start = -1;
    }
  }
  return values;
}
export function extractTaskResult(rawInput) {
  if (isObject(rawInput)) {
    let json;
    try { json = JSON.stringify(rawInput); } catch { fail('INVALID_JSON', '回包必须为合法 JSON 对象'); }
    if (Buffer.byteLength(json) > MAX_RESULT_BYTES) fail('RESULT_TOO_LARGE', '回包超过 2 MiB');
    const parsed = checkJsonComplexity(JSON.parse(json));
    if (!equal(rawInput, parsed)) fail('INVALID_JSON', '回包必须为可完整序列化的 JSON 对象');
    return parsed;
  }
  if (typeof rawInput !== 'string') fail('INVALID_JSON', '请粘贴包含完整 JSON 对象的客户端回复');
  if (Buffer.byteLength(rawInput) > MAX_RESULT_BYTES) fail('RESULT_TOO_LARGE', '回包超过 2 MiB');
  let direct;
  try { direct = JSON.parse(rawInput.trim()); } catch {}
  if (direct !== undefined) {
    if (!isObject(direct)) fail('INVALID_JSON', '回包顶层必须为 JSON 对象');
    return checkJsonComplexity(direct);
  }
  const values = candidatesFromText(rawInput);
  const envelopes = values.filter(value => own(value, 'taskId') || own(value, 'baseVersion') || own(value, 'payload'));
  const unique = new Map(envelopes.map(value => [stableJson(value), value]));
  if (unique.size > 1) fail('AMBIGUOUS_RESULT', '回复中有多个不同的任务 JSON，请只保留本任务的一个回包');
  if (unique.size === 1) return [...unique.values()][0];
  if (values.length === 1) return values[0]; // 由契约校验明确提示缺失属性
  fail('INVALID_JSON', '无法提取完整任务 JSON，请返回 taskId、baseVersion 与 payload');
}
export function validateEnvelope(result, task) {
  keys(result, ['taskId', 'baseVersion', 'payload'], ['projectId', 'taskType'], '回包');
  if (result.taskId !== task.taskId) fail('TASK_ID_MISMATCH', '回包 taskId 与当前任务不一致');
  if (own(result, 'projectId') && result.projectId !== task.projectId) fail('PROJECT_ID_MISMATCH', '回包项目不一致');
  if (own(result, 'taskType') && result.taskType !== task.taskType) fail('TASK_TYPE_MISMATCH', '回包类型不一致');
  if (!equal(result.baseVersion, task.baseVersion)) fail('BASE_VERSION_MISMATCH', '回包 baseVersion 必须原样返回任务中的版本锚点', 422, {
    expected: task.baseVersion, received: result.baseVersion
  });
  object(result.payload, 'payload');
  return result.payload;
}

export const DRAFT_KEYS = ['roles', 'pages', 'fields', 'actions', 'openQuestions'];
const FIELD_KEYS = ['id', 'label', 'required', 'pages', 'roleAccess'];
const FIELD_OPTIONAL = ['validation', 'errorMessage', 'requiredMessage', 'defaultValue'];
const ACTION_KEYS = ['id', 'label', 'roleAccess'];
const ACTION_OPTIONAL = ['rule', 'pages'];
function checkField(field, label) {
  keys(field, FIELD_KEYS, FIELD_OPTIONAL, label);
  for (const key of ['errorMessage', 'requiredMessage']) if (own(field, key)) str(field[key], label + '.' + key, true);
  if (own(field, 'validation')) {
    const value = field.validation;
    if (typeof value === 'string') str(value, label + '.validation', true);
    else {
      keys(value, ['type'], ['value', 'min', 'max'], label + '.validation');
      str(value.type, label + '.validation.type');
      for (const key of ['value', 'min', 'max']) if (own(value, key) && !Number.isFinite(value[key])) fail('INVALID_PAYLOAD', label + '.validation.' + key + ' 必须为数字');
    }
  }
  if (own(field, 'defaultValue')) {
    const v = field.defaultValue;
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v) &&
      !(Array.isArray(v) && v.every(x => typeof x === 'string'))) fail('INVALID_PAYLOAD', label + '.defaultValue 应为基本值或字符串数组');
  }
}
function validateQuestions(questions, pageIds) {
  array(questions, 'openQuestions');
  const used = new Set();
  for (const question of questions) {
    keys(question, ['id', 'pages', 'question', 'options'], ['suggestedRule'], '待确认问题');
    id(question.id, '待确认问题 ID'); str(question.question, '待确认问题');
    if (used.has(question.id)) fail('INVALID_PAYLOAD', '重复的待确认问题 ID：' + question.id);
    used.add(question.id);
    array(question.pages, '待确认问题 pages');
    if (question.pages.some(page => !pageIds.has(page))) fail('INVALID_PAYLOAD', '待确认问题关联未知页面');
    array(question.options, '待确认问题 options');
    question.options.forEach(option => str(option, '问题选项'));
    if (own(question, 'suggestedRule')) str(question.suggestedRule, '建议规则');
  }
}
// 只允许结构化业务草案，不允许 HTML、样式、程序、额外权限属性混入。
export function validateDraft(payload, baseProject) {
  keys(payload, DRAFT_KEYS, [], '初稿');
  array(payload.roles, 'roles'); array(payload.pages, 'pages');
  for (const role of payload.roles) keys(role, ['id', 'name'], [], '角色');
  for (const page of payload.pages) {
    keys(page, ['id', 'title', 'viewport', 'states'], [], '页面');
    array(page.states, '页面 states');
    for (const state of page.states) keys(state, ['id', 'label'], ['locked'], '状态');
  }
  object(payload.fields, 'fields'); object(payload.actions, 'actions');
  for (const [key, field] of Object.entries(payload.fields)) checkField(field, '字段 ' + key);
  for (const [key, action] of Object.entries(payload.actions)) {
    keys(action, ACTION_KEYS, ACTION_OPTIONAL, '动作 ' + key);
    if (own(action, 'rule')) str(action.rule, '动作规则', true);
  }
  validateQuestions(payload.openQuestions, new Set(payload.pages.map(page => page.id)));
  try { validateProject({ ...baseProject, ...payload }, baseProject.id); }
  catch (e) { fail('INVALID_DRAFT', e.message); }
  if (!payload.pages.length) fail('INVALID_DRAFT', '初稿至少需要声明一个页面');
  return structuredClone(payload);
}
export function draftProjection(project) {
  const pick = (obj, allowed) => Object.fromEntries(allowed.filter(key => own(obj, key)).map(key => [key, structuredClone(obj[key])]));
  return {
    roles: project.roles.map(role => pick(role, ['id', 'name'])),
    pages: project.pages.map(page => ({ ...pick(page, ['id', 'title', 'viewport']), states: page.states.map(state => pick(state, ['id', 'label', 'locked'])) })),
    fields: Object.fromEntries(Object.entries(project.fields).map(([id, field]) => [id, pick(field, [...FIELD_KEYS, ...FIELD_OPTIONAL])])),
    actions: Object.fromEntries(Object.entries(project.actions).map(([id, action]) => [id, pick(action, [...ACTION_KEYS, ...ACTION_OPTIONAL])])),
    openQuestions: project.openQuestions.map(question => typeof question === 'string' ? question : pick(question, ['id','pages','question','options','suggestedRule']))
  };
}
export function validateReview(payload, draftSpec) {
  keys(payload, ['issues'], [], '盲审回包');
  array(payload.issues, 'issues');
  const pageIds = new Set(draftSpec.pages.map(page => page.id));
  const used = new Set();
  for (const issue of payload.issues) {
    keys(issue, ['id', 'severity', 'pages', 'question', 'suggestedRule'], [], '盲审意见');
    id(issue.id, '意见 ID');
    if (used.has(issue.id)) fail('INVALID_REVIEW', '盲审意见 ID 重复：' + issue.id);
    used.add(issue.id);
    if (!['high', 'medium', 'low'].includes(issue.severity)) fail('INVALID_REVIEW', 'severity 必须是 high / medium / low');
    array(issue.pages, '关联页面');
    if (issue.pages.some(page => !pageIds.has(page))) fail('INVALID_REVIEW', '盲审意见关联了草案之外的页面');
    str(issue.question, '盲审问题'); str(issue.suggestedRule, '建议规则');
  }
  return structuredClone(payload.issues);
}
export function validateHtmlPayload(payload, task) {
  const required = task.taskType === 'replace-block' ? ['pageId', 'blockId', 'html'] : ['pageId', 'html'];
  keys(payload, required, [], '页面回包');
  if (payload.pageId !== task.baseVersion.pageId || (task.taskType === 'replace-block' && payload.blockId !== task.baseVersion.blockId)) {
    fail('TARGET_MISMATCH', '回包目标页面或区块与任务不一致');
  }
  str(payload.html, 'html');
  // 兼容 JSON 字符串内额外包了一层 HTML 代码围栏。
  const fenced = /^\s*\x60{3}(?:html)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\x60{3}\s*$/i.exec(payload.html);
  return fenced ? fenced[1] : payload.html;
}
export function pageContext(project, pageId) {
  const pageSpec = project.pages.find(page => page.id === pageId);
  if (!pageSpec) fail('PAGE_NOT_FOUND', '项目未声明页面：' + pageId, 404);
  const boundFields = Object.fromEntries(Object.entries(project.fields).filter(([, field]) => field.pages.includes(pageId)));
  const boundActions = Object.fromEntries(Object.entries(project.actions).filter(([, action]) => !action.pages || action.pages.includes(pageId)));
  return structuredClone({ pageSpec, roles: project.roles, boundFields, boundActions });
}
export function pageRulesHash(project, pageId) {
  return digest(pageContext(project, pageId));
}
