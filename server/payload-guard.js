// 标准 WHATWG 解析由随仓 parse5 提供。这里仅做源码边界、真实 DOM 与声明式白名单校验。
import { readFileSync } from 'node:fs';
import { parseFragment } from './vendor/parse5-bundle.js';
import { assertId } from './project-schema.js';
import { fail, digest, pageContext, equal } from './task-contract.js';

const css = readFileSync(new URL('../templates/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
export const ALLOWED_CLASSES = Object.freeze([...new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(match => match[1]))].sort());
const classSet = new Set(ALLOWED_CLASSES);
export const DECLARATIVE_HOOKS = Object.freeze([
  'data-block', 'data-copy-id', 'data-field', 'data-field-mode', 'data-field-label', 'data-field-value',
  'data-action', 'data-action-label', 'data-submit-form', 'data-write-action', 'data-goto-page',
  'data-open-modal', 'data-close-modal', 'data-modal', 'data-set-state', 'data-set-state-scope',
  'data-show-states', 'data-hide-states'
]);
const hooks = new Set(DECLARATIVE_HOOKS);
export const ALLOWED_TAGS = Object.freeze('section header footer main article aside nav div span p h1 h2 h3 h4 h5 h6 strong em b i small mark code pre br hr ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td form label input textarea select option optgroup button a dialog fieldset legend details summary img'.split(' '));
const tagSet = new Set(ALLOWED_TAGS);
const voidTags = new Set(['br', 'hr', 'input', 'img', 'col']);
const impliedTags = new Set(['tbody', 'colgroup']);
const copyTextTags = new Set('span p div label small strong em h1 h2 h3 h4 h5 h6 button li dt dd'.split(' '));
const globalAttrs = new Set(['id', 'class', 'title', 'role', 'hidden', 'tabindex']);
const tagAttrs = {
  a: ['href'], img: ['src', 'alt', 'width', 'height'],
  input: ['type', 'name', 'value', 'placeholder', 'inputmode', 'autocomplete', 'min', 'max', 'step', 'minlength', 'maxlength', 'checked', 'disabled', 'readonly'],
  textarea: ['name', 'placeholder', 'rows', 'cols', 'maxlength', 'minlength', 'disabled', 'readonly'],
  select: ['name', 'multiple', 'disabled', 'size'],
  option: ['value', 'selected', 'disabled', 'label'], optgroup: ['label', 'disabled'],
  button: ['type', 'name', 'value', 'disabled'], label: ['for'],
  th: ['scope', 'colspan', 'rowspan'], td: ['colspan', 'rowspan'], col: ['span'], colgroup: ['span'],
  ol: ['start', 'reversed'], li: ['value'], details: ['open'], dialog: ['open'], fieldset: ['disabled']
};
const inputTypes = new Set(['text','tel','email','number','date','time','datetime-local','month','week','checkbox','radio','search','range','color','url']);
const own = (obj, key) => Object.hasOwn(obj, key);
const attrs = node => Object.fromEntries((node.attrs || []).map(attr => [attr.name, attr.value]));
const children = node => node.childNodes || [];
const isElement = n => !!n.tagName;
const isWhitespace = n => n.nodeName === '#text' && !n.value.trim();
const ancestor = (parent, node) => {
  for (let p = node.parentNode; p; p = p.parentNode) if (p === parent) return true;
  return false;
};
function guardId(value, label) {
  try { assertId(value, label); } catch (e) { fail('HTML_INVALID_ID', e.message); }
}
function location(node) {
  return node.sourceCodeLocation;
}
function allNodes(root) {
  const result = [], stack = [{ node: root, depth: 0 }];
  while (stack.length) {
    const {node, depth} = stack.pop();
    if (depth > 80 || result.length > 12000) fail('HTML_TOO_COMPLEX', 'HTML 结构层级或节点数过大');
    if (node !== root) result.push(node);
    const list = children(node);
    for (let i = list.length - 1; i >= 0; i--) stack.push({ node: list[i], depth: depth + 1 });
  }
  return result;
}
function validateSourceStructure(html, nodes) {
  // 解析器纠错不能悄悄改变源码归属：使用真实节点位置和真实父子关系比对，
  // 允许浏览器正常隐式生成 tbody/colgroup，但显式元素必须完整闭合。
  const positioned = [], spans = [];
  for (const node of nodes) {
    const loc = location(node);
    if (isElement(node)) {
      if (!loc) {
        if (!impliedTags.has(node.tagName)) fail('HTML_DOM_RESTRUCTURED', '浏览器隐式生成了非预期节点：' + node.tagName);
        continue;
      }
      if (!loc.startTag || (!voidTags.has(node.tagName) && !loc.endTag)) {
        fail('HTML_DOM_RESTRUCTURED', '元素缺少明确闭合或被浏览器隐式结束：<' + node.tagName + '>');
      }
      spans.push(loc.startTag);
      if (loc.endTag) spans.push(loc.endTag);
    } else if (loc) spans.push(loc);
    if (loc) positioned.push({ node, loc });
  }
  positioned.sort((a,b) => a.loc.startOffset - b.loc.startOffset || b.loc.endOffset - a.loc.endOffset);
  const stack = [];
  for (const item of positioned) {
    while (stack.length && item.loc.startOffset >= stack.at(-1).loc.endOffset) stack.pop();
    if (stack.length) {
      const parent = stack.at(-1);
      if (item.loc.endOffset > parent.loc.endOffset || item.loc.startOffset === parent.loc.startOffset ||
          !ancestor(parent.node, item.node)) {
        fail('HTML_DOM_RESTRUCTURED', 'HTML5 解析后节点归属与源码不一致（请检查表格或隐式闭合）：' + item.node.nodeName);
      }
    }
    if (isElement(item.node) && !voidTags.has(item.node.tagName)) stack.push(item);
  }
  // 检查解析器忽略的非空源码（如多余闭合标签、文档级标签）。
  spans.sort((a,b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
  let cursor = 0;
  for (const span of spans) {
    if (span.startOffset > cursor && html.slice(cursor, span.startOffset).trim()) {
      fail('HTML_DOM_RESTRUCTURED', '存在未被浏览器保留的 HTML 源码');
    }
    cursor = Math.max(cursor, span.endOffset);
  }
  if (html.slice(cursor).trim()) fail('HTML_DOM_RESTRUCTURED', '存在未被浏览器保留的 HTML 源码');
}
function validateAttributes(node, context, project, pageId, ids, copies) {
  const tag = node.tagName;
  if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !tagSet.has(tag)) fail('HTML_FORBIDDEN_TAG', '不允许使用标签 <' + tag + '>');
  const a = attrs(node);
  for (const attr of node.attrs || []) {
    const {name, value} = attr;
    if (attr.namespace || /^on/i.test(name) || name === 'style') fail('HTML_FORBIDDEN_ATTR', '不允许属性 ' + name);
    if (!globalAttrs.has(name) && !/^aria-[a-z][a-z-]*$/.test(name) && !hooks.has(name) && !(tagAttrs[tag] || []).includes(name)) {
      fail('HTML_FORBIDDEN_ATTR', '不在属性白名单：' + tag + '.' + name);
    }
    if (name === 'href') {
      if (!/^#[A-Za-z0-9_-]*$/.test(value)) fail('HTML_EXTERNAL_URL', '仅允许当前页锚点，不允许外部跳转');
    } else if (name === 'src') {
      if (tag !== 'img' || !/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)) {
        fail('HTML_EXTERNAL_URL', '图片仅允许内嵌静态光栅数据，不允许外链');
      }
    } else if (/(?:https?:\/\/|^\/\/)/i.test(value)) {
      fail('HTML_EXTERNAL_URL', '不允许外链属性：' + name);
    }
  }
  if (own(a, 'class')) for (const cls of a.class.split(/\s+/).filter(Boolean)) {
    if (!classSet.has(cls)) fail('HTML_UNKNOWN_CLASS', '不在官方样式类名清单：' + cls);
  }
  if (own(a, 'id')) {
    guardId(a.id, 'DOM ID');
    if (ids.has(a.id)) fail('HTML_DUPLICATE_ID', 'DOM ID 重复：' + a.id);
    ids.add(a.id);
  }
  if (own(a, 'data-copy-id')) {
    guardId(a['data-copy-id'], '文案 ID');
    if (copies.has(a['data-copy-id'])) fail('HTML_DUPLICATE_COPY', '文案 ID 重复：' + a['data-copy-id']);
    copies.add(a['data-copy-id']);
    if (!copyTextTags.has(tag) || children(node).some(child => child.nodeName !== '#text')) fail('HTML_COPY_NOT_TEXT', 'data-copy-id 必须绑定纯文本叶节点');
  }
  if (own(a, 'data-field') && !own(context.boundFields, a['data-field'])) fail('HTML_UNKNOWN_FIELD', '字段未在本页声明：' + a['data-field']);
  if (own(a, 'data-action') && !own(context.boundActions, a['data-action'])) fail('HTML_UNKNOWN_ACTION', '动作未在本页声明：' + a['data-action']);
  if (own(a, 'data-field-mode') && (!own(a, 'data-field') || !['input', 'display'].includes(a['data-field-mode']))) {
    fail('HTML_INVALID_HOOK', 'data-field-mode 必须绑定字段，并为 input 或 display');
  }
  if (own(a, 'data-goto-page') && !project.pages.some(page => page.id === a['data-goto-page'])) fail('HTML_UNKNOWN_PAGE', '导航目标未声明：' + a['data-goto-page']);
  const states = new Set(context.pageSpec.states.map(state => state.id));
  if (own(a, 'data-set-state') && !states.has(a['data-set-state'])) fail('HTML_UNKNOWN_STATE', '动作目标状态未声明');
  if (own(a, 'data-set-state-scope') && (!own(a, 'data-set-state') || !['page', 'project'].includes(a['data-set-state-scope']))) {
    fail('HTML_INVALID_HOOK', 'data-set-state-scope 必须为 page 或 project');
  }
  for (const attr of ['data-show-states', 'data-hide-states']) if (own(a, attr)) {
    if (a[attr].split(/[\s,]+/).filter(Boolean).some(state => !states.has(state))) fail('HTML_UNKNOWN_STATE', '状态显隐引用未声明状态');
  }
  if (['data-submit-form','data-write-action','data-set-state'].some(hook => own(a, hook)) && !own(a, 'data-action')) {
    fail('HTML_UNKNOWN_ACTION', '写操作必须声明 data-action');
  }
  if (tag === 'input' && own(a, 'type') && !inputTypes.has(a.type.toLowerCase())) fail('HTML_FORBIDDEN_CONTROL', '不支持的输入类型：' + a.type);
  if (tag === 'button' && own(a, 'type') && a.type.toLowerCase() !== 'button') fail('HTML_FORBIDDEN_CONTROL', '按钮 type 必须为 button');
  if (['input','textarea','select'].includes(tag)) {
    let field = node;
    while (field && !own(attrs(field), 'data-field')) field = field.parentNode;
    if (!field) fail('HTML_UNBOUND_CONTROL', '输入控件必须关联已声明 data-field');
  }
  if (tag === 'button' && !['data-action', 'data-goto-page', 'data-open-modal', 'data-close-modal'].some(hook => own(a, hook))) {
    fail('HTML_UNBOUND_CONTROL', '按钮必须关联已声明动作或导航／弹窗操作');
  }
}
function collectBlocks(html, nodes) {
  const markers = [];
  for (const node of nodes) if (node.nodeName === '#comment' && /@block:/.test(node.data)) {
    const match = /^\s*@block:(start|end)\s+id="([A-Za-z0-9_-]+)"\s*$/.exec(node.data);
    if (!match) fail('BLOCK_BAD_MARKER', '区块注释格式错误，必须为 @block:start/end id="xxx"');
    guardId(match[2], '区块 ID');
    markers.push({ type: match[1], id: match[2], node, loc: location(node) });
  }
  markers.sort((a, b) => a.loc.startOffset - b.loc.startOffset);
  const blocks = new Map();
  let active = null;
  for (const marker of markers) {
    if (marker.type === 'start') {
      if (active || blocks.has(marker.id)) fail('BLOCK_DUPLICATE_OR_NESTED', '区块注释不能重叠、嵌套或重复：' + marker.id);
      active = marker;
      continue;
    }
    if (!active || active.id !== marker.id) fail('BLOCK_UNBALANCED', '区块注释未成对：' + marker.id);
    if (active.node.parentNode !== marker.node.parentNode) fail('HTML_DOM_RESTRUCTURED', '区块起止注释被浏览器分到不同父级：' + marker.id);
    const parent = active.node.parentNode;
    const list = children(parent);
    const from = list.indexOf(active.node), to = list.indexOf(marker.node);
    const between = list.slice(from + 1, to).filter(node => !isWhitespace(node));
    if (to <= from || between.length !== 1 || !isElement(between[0]) || attrs(between[0])['data-block'] !== marker.id) {
      fail('BLOCK_ROOT_MISMATCH', '每对注释之间必须有且仅有一个对应 data-block 根节点：' + marker.id);
    }
    const root = between[0], loc = location(root);
    const start = active.loc.endOffset, end = marker.loc.startOffset;
    if (!loc || loc.startOffset < start || loc.endOffset > end ||
        html.slice(start, loc.startOffset).trim() || html.slice(loc.endOffset, end).trim()) {
      fail('HTML_DOM_RESTRUCTURED', '区块根节点源码越过注释边界：' + marker.id);
    }
    const source = html.slice(start, end);
    blocks.set(marker.id, { id: marker.id, parent, root, startNode: active.node, endNode: marker.node, start, end, source, hash: digest(source) });
    active = null;
  }
  if (active) fail('BLOCK_UNBALANCED', '未找到区块结束注释：' + active.id);
  if (!blocks.size) fail('BLOCK_REQUIRED', '页面至少需要一对区块注释与对应 data-block');
  const blockRoots = new Set([...blocks.values()].map(block => block.root));
  const wrapperAncestors = new Set();
  for (const root of blockRoots) for (let parent = root.parentNode; parent; parent = parent.parentNode) wrapperAncestors.add(parent);
  const insideBlock = node => {
    for (let parent = node.parentNode; parent; parent = parent.parentNode) if (blockRoots.has(parent)) return true;
    return false;
  };
  for (const node of nodes.filter(isElement)) {
    const a = attrs(node);
    if (own(a, 'data-block') && !blockRoots.has(node)) fail('BLOCK_UNMARKED', 'data-block 缺少唯一成对注释：' + a['data-block']);
    if (blockRoots.has(node)) continue;
    // 页面可有布局父容器；有效业务内容必须在某个区块中。
    if (!wrapperAncestors.has(node) && !insideBlock(node)) fail('BLOCK_UNMARKED', '区块之外存在未受控元素：<' + node.tagName + '>');
  }
  for (const node of nodes.filter(node => node.nodeName === '#text' && node.value.trim())) {
    if (!insideBlock(node)) fail('BLOCK_UNMARKED', '区块之外存在未受控文案');
  }
  return blocks;
}
export function analyzePage(html, project, pageId) {
  if (typeof html !== 'string' || !html.trim()) fail('HTML_EMPTY', '页面 HTML 不能为空');
  if (Buffer.byteLength(html) > 2 * 1024 * 1024) fail('HTML_TOO_LARGE', '页面 HTML 超过 2 MiB');
  const context = pageContext(project, pageId);
  const errors = [];
  const root = parseFragment(html, { sourceCodeLocationInfo: true, onParseError: error => errors.push(error) });
  if (errors.length) fail('HTML_PARSE_ERROR', 'HTML5 解析错误：' + errors[0].code, 422, { line: errors[0].startLine, column: errors[0].startCol });
  const nodes = allNodes(root), ids = new Set(), copies = new Set();
  for (const node of nodes.filter(isElement)) validateAttributes(node, context, project, pageId, ids, copies);
  validateSourceStructure(html, nodes);
  const modalIds = new Set();
  for (const node of nodes.filter(isElement)) {
    const a = attrs(node);
    if (node.tagName === 'dialog' && a.id) modalIds.add(a.id);
    if (own(a, 'data-modal')) {
      if (a['data-modal']) { guardId(a['data-modal'], '弹窗 ID'); modalIds.add(a['data-modal']); }
      if (a.id) modalIds.add(a.id);
    }
  }
  for (const node of nodes.filter(isElement)) {
    const a = attrs(node);
    for (const hook of ['data-open-modal', 'data-close-modal']) {
      if (own(a, hook) && !modalIds.has(a[hook])) fail('HTML_UNKNOWN_MODAL', '弹窗目标未声明：' + a[hook]);
    }
  }
  const blocks = collectBlocks(html, nodes);
  return { root, blocks };
}
function outsideSignature(root, target) {
  function visit(node) {
    if (node.nodeName === '#text') return ['text', node.value];
    if (node.nodeName === '#comment') return ['comment', node.data];
    const result = [];
    const list = children(node);
    for (let i = 0; i < list.length; i++) {
      const child = list[i];
      if (child === target.startNode) {
        result.push(visit(child), ['target', target.id], visit(target.endNode));
        i = list.indexOf(target.endNode);
      } else result.push(visit(child));
    }
    const attributes = [...(node.attrs || [])].map(a => [a.name, a.value]).sort(([a], [b]) => a.localeCompare(b));
    return [node.nodeName, attributes, result];
  }
  return visit(root);
}
export function getBlock(html, project, pageId, blockId) {
  const analysis = analyzePage(html, project, pageId);
  const target = analysis.blocks.get(blockId);
  if (!target) fail('BLOCK_NOT_FOUND', '找不到目标区块：' + blockId, 404);
  return { analysis, target };
}
export function replaceBlock(html, candidateBlock, project, pageId, blockId) {
  const { analysis: before, target } = getBlock(html, project, pageId, blockId);
  if (typeof candidateBlock !== 'string' || !candidateBlock.trim()) fail('HTML_EMPTY', '候选区块不能为空');
  const leading = /^\s*/.exec(target.source)[0];
  const trailing = /\s*$/.exec(target.source)[0];
  const merged = html.slice(0, target.start) + leading + candidateBlock.trim() + trailing + html.slice(target.end);
  const after = analyzePage(merged, project, pageId);
  const newTarget = after.blocks.get(blockId);
  if (!newTarget || !equal([...before.blocks.keys()], [...after.blocks.keys()]) ||
      !equal(outsideSignature(before.root, target), outsideSignature(after.root, newTarget))) {
    fail('BLOCK_DOM_CHANGED', '非目标区块的真实 DOM 结构、父级或顺序发生变化');
  }
  // 返回源文件拼接结果，而不是 parse5 序列化，非目标区块字节级不变。
  return merged;
}
export function removeBlock(html, project, pageId, blockId) {
  const { analysis: before, target } = getBlock(html, project, pageId, blockId);
  if (before.blocks.size <= 1) fail('BLOCK_LAST_REQUIRED', '页面至少保留一个区块，不能删除最后一个区块', 422);
  const startLoc = location(target.startNode);
  const endLoc = location(target.endNode);
  if (!startLoc || !endLoc) fail('HTML_PARSE_ERROR', '无法定位目标区块注释边界');
  let cutStart = startLoc.startOffset;
  let cutEnd = endLoc.endOffset;
  // 若起始注释位于行首缩进之后，连同行首空白一并移除，避免残留空行。
  const lineStart = html.lastIndexOf('\n', cutStart - 1) + 1;
  if (!html.slice(lineStart, cutStart).trim()) cutStart = lineStart;
  const trailingNewline = /^[ \t]*\r?\n/.exec(html.slice(cutEnd));
  if (trailingNewline) cutEnd += trailingNewline[0].length;
  const merged = html.slice(0, cutStart) + html.slice(cutEnd);
  const after = analyzePage(merged, project, pageId);
  const expectedKeys = [...before.blocks.keys()].filter(k => k !== blockId);
  if (!equal(expectedKeys, [...after.blocks.keys()])) {
    fail('BLOCK_DOM_CHANGED', '删除区块后剩余区块列表或顺序异常');
  }
  for (const key of expectedKeys) {
    if (before.blocks.get(key).source !== after.blocks.get(key)?.source) {
      fail('BLOCK_DOM_CHANGED', '删除目标区块影响了其他区块源码：' + key);
    }
  }
  return merged;
}
export function collectRuleRefs(html) {
  const fields = new Set(), actions = new Set();
  if (typeof html !== 'string' || !html.trim()) return { fields, actions };
  const root = parseFragment(html);
  for (const node of allNodes(root).filter(isElement)) {
    const a = attrs(node);
    if (own(a, 'data-field') && a['data-field']) fields.add(a['data-field']);
    if (own(a, 'data-action') && a['data-action']) actions.add(a['data-action']);
  }
  return { fields, actions };
}
export function removeBlockAndPrune(state, pageId, blockId, { pruneRules = true } = {}) {
  if (!own(state.pages, pageId)) fail('PAGE_NOT_FOUND', '目标页面尚未生成：' + pageId, 404);
  const beforeHtml = state.pages[pageId];
  const { target } = getBlock(beforeHtml, state.project, pageId, blockId);
  const removedRefs = collectRuleRefs(target.source);
  const nextHtml = removeBlock(beforeHtml, state.project, pageId, blockId);
  state.pages[pageId] = nextHtml;
  const prunedFields = [], prunedActions = [], unlinkedFields = [], unlinkedActions = [];
  if (pruneRules) {
    const remainingRefs = collectRuleRefs(nextHtml);
    const otherPageRefs = Object.entries(state.pages)
      .filter(([id]) => id !== pageId)
      .map(([, html]) => collectRuleRefs(html));
    const usedElsewhere = (kind, id) => otherPageRefs.some(ref => ref[kind].has(id));
    for (const fid of removedRefs.fields) {
      if (remainingRefs.fields.has(fid) || !own(state.project.fields, fid)) continue;
      const rule = state.project.fields[fid];
      if (!rule.pages.includes(pageId)) continue;
      rule.pages = rule.pages.filter(id => id !== pageId);
      if (!rule.pages.length && !usedElsewhere('fields', fid)) {
        delete state.project.fields[fid];
        prunedFields.push(fid);
      } else {
        unlinkedFields.push(fid);
      }
    }
    for (const aid of removedRefs.actions) {
      if (remainingRefs.actions.has(aid) || !own(state.project.actions, aid)) continue;
      const rule = state.project.actions[aid];
      if (!Array.isArray(rule.pages) || !rule.pages.includes(pageId)) continue;
      rule.pages = rule.pages.filter(id => id !== pageId);
      if (!rule.pages.length && !usedElsewhere('actions', aid)) {
        delete state.project.actions[aid];
        prunedActions.push(aid);
      } else {
        unlinkedActions.push(aid);
      }
    }
    analyzePage(state.pages[pageId], state.project, pageId);
  }
  const remainingBlocks = [...analyzePage(state.pages[pageId], state.project, pageId).blocks.keys()];
  return { html: nextHtml, remainingBlocks, prunedFields, prunedActions, unlinkedFields, unlinkedActions };
}
