import { assertId } from './project-schema.js';

const TEXT_TAGS = new Set(['span', 'p', 'div', 'label', 'small', 'strong', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'button', 'li', 'dt', 'dd']);
const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

export function escapeHtmlText(text) {
  if (typeof text !== 'string') throw new Error('文案必须是字符串');
  return text.replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

// 仅定位明确的 data-copy-id 纯文本叶节点，不重新序列化 HTML。
// 这不是 HTML5 门禁；候选结构解析、净化与整页校验将在里程碑 3 独立实现。
export function replaceCopyText(html, copyId, text) {
  assertId(copyId, '文案 ID');
  const escaped = escapeHtmlText(text);
  if (typeof html !== 'string') throw new Error('页面源码必须是字符串');
  const tags = /<!--[\s\S]*?-->|<![^>]*>|<\/?[A-Za-z][A-Za-z0-9:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
  const matches = [];
  let rawEnd = -1;
  for (const token of html.matchAll(tags)) {
    if (token.index < rawEnd) continue;
    // 这一轮仅从真实起始标签识别属性；跳过注释、声明、闭合标签。
    const start = /^<([A-Za-z][A-Za-z0-9:-]*)\b/.exec(token[0]);
    if (!start) continue;
    const tagName = start[1].toLowerCase();
    const attributes = token[0].slice(start[0].length, -1);
    const attributePattern = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
    const ids = [...attributes.matchAll(attributePattern)]
      .filter(attr => attr[1].toLowerCase() === 'data-copy-id')
      .map(attr => attr[2] ?? attr[3] ?? attr[4]);
    // 忽略 textarea 等元素中的字面标签，避免误定位其中的字符串。
    if (RAW_TAGS.has(tagName)) {
      const close = new RegExp('</' + tagName + '\\s*>', 'ig');
      close.lastIndex = token.index + token[0].length;
      const found = close.exec(html);
      if (!found) throw new Error('原始文本元素缺少闭合标签');
      rawEnd = found.index + found[0].length;
    } else if (tagName === 'plaintext') {
      rawEnd = html.length;
    }
    if (!ids.includes(copyId)) continue;
    if (ids.length !== 1) throw new Error(`文案 ID 属性重复：${copyId}`);
    if (!TEXT_TAGS.has(tagName) || token[0].endsWith('/>')) {
      throw new Error(`文案 ${copyId} 必须挂载于普通文本元素`);
    }
    const contentStart = token.index + token[0].length;
    const closing = new RegExp('^([^<]*)</' + tagName + '\\s*>', 'i').exec(html.slice(contentStart));
    if (!closing) throw new Error(`文案 ${copyId} 含子元素或缺少明确闭合标签，不允许精确回写`);
    matches.push({ start: contentStart, end: contentStart + closing[1].length });
  }
  if (matches.length !== 1) {
    throw new Error(matches.length === 0 ? `找不到文案 ID：${copyId}` : `文案 ID 重复：${copyId}`);
  }
  const { start, end } = matches[0];
  return html.slice(0, start) + escaped + html.slice(end);
}
