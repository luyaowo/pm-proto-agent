import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PROGRAM_DIR } from './config.js';
import { validateState } from './project-schema.js';
import { escapeHtmlText } from './copy-edit.js';
import { createZip } from './zip.js';

const templatesDir = path.join(PROGRAM_DIR, 'templates');
const ACCESS = { editable: '可编辑／可执行', readonly: '只读／禁用', hidden: '隐藏' };
const text = value => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
const md = value => text(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\x60*_~\[\]#]/g, '\\$&').replace(/\r?\n/g, '<br>');
const cell = value => md(value) || '—';
const mdTable = (columns, rows) => [
  '| ' + columns.join(' | ') + ' |',
  '| ' + columns.map(() => '---').join(' | ') + ' |',
  ...rows.map(row => '| ' + row.map(cell).join(' | ') + ' |')
].join('\n');
const accessLabel = value => ACCESS[value] || '隐藏（未授权）';
export function formatValidationLabel(val) {
  if (!val) return '无';
  if (typeof val === 'string') return ({ 'phone-cn': '11位手机号', email: '邮箱', number: '数字', integer: '整数' }[val] || val);
  if (val.type === 'phone-cn') return '11位手机号';
  if (val.type === 'email') return '邮箱';
  if (val.type === 'number') return '数字';
  if (val.type === 'integer') return '整数';
  if (val.type === 'minLength') return '至少 ' + val.value + ' 个字符';
  if (val.type === 'maxLength') return '最多 ' + val.value + ' 个字符';
  if (val.type === 'length') return '固定 ' + val.value + ' 个字符';
  if (val.type === 'range') return '数值范围 ' + (val.min ?? '不限') + ' - ' + (val.max ?? '不限');
  return text(val);
}

const viewportLabel = vp => vp === 'mobile' ? '移动端（375px）' : '桌面端（1440px）';
function extractHtmlNav(html, pageNames) {
  if (typeof html !== 'string' || !html) return [];
  const seen = new Set(), items = [];
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrStr = m[1] || '';
    const label = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const gotoMatch = /data-goto-page="([A-Za-z0-9_-]+)"/.exec(attrStr);
    if (gotoMatch) {
      const targetId = gotoMatch[1];
      const key = 'goto:' + targetId + ':' + label;
      if (!seen.has(key)) {
        seen.add(key);
        const targetName = pageNames[targetId] ? `${pageNames[targetId]}（${targetId}）` : targetId;
        items.push(`点击「${label || '导航按钮'}」→ 跳转至 ${targetName}`);
      }
    }
    const modalMatch = /data-open-modal="([A-Za-z0-9_-]+)"/.exec(attrStr);
    if (modalMatch) {
      const mid = modalMatch[1];
      const key = 'modal:' + mid + ':' + label;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(`点击「${label || '弹窗按钮'}」→ 打开弹窗（${mid}）`);
      }
    }
  }
  return items;
}

export function buildPrd(state) {
  validateState(state);
  const { project, pages } = state;
  const prd = project.prd && typeof project.prd === 'object' ? project.prd : {};
  const pageNames = Object.fromEntries(project.pages.map(page => [page.id, page.title]));
  const roles = project.roles.map(role => role.name + '（' + role.id + '）');
  const constraints = project.confirmedConstraints.map(item => '- ' + md(item));
  const generatedCount = project.pages.filter(p => Object.hasOwn(pages, p.id)).length;

  const lines = [
    '# ' + md(project.title) + ' · 产品需求文档（PRD）',
    '',
    '> 本文与交互原型由同一份项目规则（`project.json`）实时同源生成，修改字段校验或角色权限后原型与文档自动同步。',
    '',
    mdTable(['项目名称', '项目 ID', '需求版本', '目标端', '页面覆盖'], [[
      project.title,
      project.id,
      'v' + project.specRevision,
      viewportLabel(project.viewport),
      `${project.pages.length} 页（已生成 ${generatedCount} 页）`
    ]]),
    '',
    '## 1. 需求背景与项目目标',
    '',
    '### 1.1 需求背景',
    '',
    md(prd.background?.trim() || project.rawRequirement) || '尚未填写。',
    ''
  ];

  if (prd.goals?.length) {
    lines.push('### 1.2 项目目标', '', ...prd.goals.map(g => '- ' + md(g)), '');
  }
  if (prd.inScope?.length || prd.outOfScope?.length) {
    lines.push('### 1.3 需求范围', '');
    if (prd.inScope?.length) lines.push('- 本期包含：' + prd.inScope.map(md).join('；'));
    if (prd.outOfScope?.length) lines.push('- 本期不做：' + prd.outOfScope.map(md).join('；'));
    lines.push('');
  }

  lines.push(
    '## 2. 业务角色与页面总览',
    '',
    '### 2.1 角色清单',
    '',
    ...(roles.length ? roles.map(role => '- ' + md(role)) : ['- 尚未定义角色。']),
    '',
    '### 2.2 页面与状态总览',
    '',
    mdTable(['页面 ID', '页面名称', '目标端', '页面状态', '原型状态'], project.pages.map(page => [
      page.id, page.title, viewportLabel(page.viewport),
      page.states.map(s => s.label + '（' + s.id + (s.locked || s.id === 'submitted_locked' ? '，锁定' : '') + '）').join('、'),
      Object.hasOwn(pages, page.id) ? '已生成' : '尚未生成'
    ])),
    '',
    '## 3. 核心业务流程与状态流转',
    ''
  );

  if (prd.businessFlows?.length) {
    prd.businessFlows.forEach((flow, idx) => {
      lines.push(`### 3.${idx + 1} ` + md(flow.title), '');
      flow.steps.forEach((step, sIdx) => lines.push(`${sIdx + 1}. ` + md(step)));
      lines.push('');
    });
  } else {
    const autoSteps = [];
    for (const pg of project.pages) {
      const navs = extractHtmlNav(pages[pg.id], pageNames);
      const stateSummary = pg.states.map(s => s.label + (s.locked || s.id === 'submitted_locked' ? '[锁定]' : '')).join(' → ');
      autoSteps.push(`进入「${pg.title}」（状态：${stateSummary || '默认'}）${navs.length ? '：' + navs.join('；') : ''}`);
    }
    if (autoSteps.length) {
      autoSteps.forEach((step, idx) => lines.push(`${idx + 1}. ` + md(step)));
      lines.push('');
    } else {
      lines.push('- 尚未定义页面流转。', '');
    }
  }

  lines.push(
    '## 4. 核心业务规则与约束',
    '',
    '### 4.1 已确认业务约束',
    '',
    ...(constraints.length ? constraints : ['- 尚无已确认约束。']),
    ''
  );
  if (prd.businessRules?.length) {
    lines.push('### 4.2 业务计算与流转规则', '', ...prd.businessRules.map(r => '- ' + md(r)), '');
  }
  lines.push(
    '### 4.3 通用交互执行原则',
    '',
    '- 页面锁定优先于角色权限与必填校验；锁定时禁止写操作，仍可进行有权限的纯导航。',
    '- 隐藏动作不展示；只读动作禁用。运行时再次判断权限，拒绝未授权操作。',
    '- 只校验当前页面、状态下拥有编辑权限的可见字段；跨页核对时按相同字段 ID 传递本次试填值。',
    '- 必填或格式校验失败时内联提示，保留已填写内容；离线原型仅在内存中演示，不提交真实业务数据。',
    '',
    '## 5. 页面功能详述（逐页同源）',
    ''
  );

  const allFields = Object.values(project.fields);
  const allActions = Object.values(project.actions);

  if (!project.pages.length) {
    lines.push('- 尚未规划页面。', '');
  } else {
    project.pages.forEach((pg, idx) => {
      const pSpec = prd.pageSpecs?.[pg.id] || {};
      const pageFields = allFields.filter(f => f.pages.includes(pg.id));
      const pageActions = allActions.filter(a => Array.isArray(a.pages) && a.pages.includes(pg.id));
      const navs = extractHtmlNav(pages[pg.id], pageNames);
      const stateText = pg.states.map(s => s.label + '（' + s.id + (s.locked || s.id === 'submitted_locked' ? '，整页锁定' : '') + '）').join('、');

      lines.push(`### 5.${idx + 1} ${md(pg.title)}（${md(pg.id)} · ${viewportLabel(pg.viewport)}）`, '');
      if (pSpec.purpose?.trim()) lines.push('- 页面定位：' + md(pSpec.purpose.trim()));
      lines.push('- 页面状态：' + md(stateText || '默认'));
      if (navs.length) lines.push('- 页面跳转与弹窗：' + navs.map(md).join('；'));
      lines.push('');

      if (pSpec.modules?.length) {
        lines.push('#### 模块与功能说明', '', ...pSpec.modules.map(m => '- ' + md(m)), '');
      }
      if (pSpec.interactions?.length) {
        lines.push('#### 交互说明', '', ...pSpec.interactions.map(it => '- ' + md(it)), '');
      }
      if (pSpec.edgeCases?.length) {
        lines.push('#### 异常与边界处理', '', ...pSpec.edgeCases.map(ec => '- ' + md(ec)), '');
      }

      lines.push('#### 本页字段规则与角色权限（同源）', '');
      if (pageFields.length) {
        lines.push(mdTable(
          ['字段 ID', '字段', '必填', '格式校验', '报错提示', ...project.roles.map(role => md(role.name))],
          pageFields.map(field => [
            field.id, field.label, field.required ? '是' : '否', formatValidationLabel(field.validation),
            [field.required ? (field.requiredMessage || '请填写' + field.label) : '', field.errorMessage].filter(Boolean).join('；') || '—',
            ...project.roles.map(role => accessLabel(field.roleAccess[role.id]))
          ])
        ), '');
      } else {
        lines.push('- 本页无表单输入字段。', '');
      }

      lines.push('#### 本页动作规则与角色权限（同源）', '');
      if (pageActions.length) {
        lines.push(mdTable(
          ['动作 ID', '操作', '执行规则', ...project.roles.map(role => md(role.name))],
          pageActions.map(action => [
            action.id, action.label, action.rule || '—',
            ...project.roles.map(role => accessLabel(action.roleAccess[role.id]))
          ])
        ), '');
      } else {
        lines.push('- 本页无独立业务动作。', '');
      }
    });
  }

  const globalActions = allActions.filter(a => !Array.isArray(a.pages));
  if (globalActions.length) {
    lines.push(
      `### 5.${project.pages.length + 1} 全局共用动作与权限（同源）`,
      '',
      mdTable(
        ['动作 ID', '操作', '执行规则', ...project.roles.map(role => md(role.name))],
        globalActions.map(action => [
          action.id, action.label, action.rule || '—',
          ...project.roles.map(role => accessLabel(action.roleAccess[role.id]))
        ])
      ),
      ''
    );
  }

  lines.push('## 6. 验收标准（QA 测试清单）', '');
  if (prd.acceptanceCriteria?.length) {
    prd.acceptanceCriteria.forEach((ac, idx) => lines.push(`${idx + 1}. ` + md(ac)));
    lines.push('');
  } else {
    const autoCriteria = [];
    for (const c of project.confirmedConstraints) autoCriteria.push('【业务约束】' + c);
    for (const f of allFields.filter(item => item.required)) {
      autoCriteria.push(`【字段校验】「${f.label}」为必填项${f.validation ? '（' + formatValidationLabel(f.validation) + '）' : ''}，空值或非法格式须阻断提交并内联提示`);
    }
    const lockedPages = project.pages.filter(p => p.states.some(s => s.locked || s.id === 'submitted_locked'));
    for (const lp of lockedPages) {
      autoCriteria.push(`【状态锁定】「${lp.title}」进入锁定态后，所有写操作禁用且字段只读`);
    }
    if (autoCriteria.length) {
      autoCriteria.forEach((ac, idx) => lines.push(`${idx + 1}. ` + md(ac)));
      lines.push('');
    } else {
      lines.push('- 尚未补充验收标准。', '');
    }
  }

  lines.push('## 7. 待确认问题', '');
  if (!project.openQuestions.length) lines.push('- 无。');
  else for (const question of project.openQuestions) {
    if (typeof question === 'string') { lines.push('- ' + md(question)); continue; }
    lines.push('- ' + md(question.id || '') + ' ' + md(question.question || question.title || question));
    if (Array.isArray(question.pages) && question.pages.length) {
      lines.push('  - 关联页面：' + md(question.pages.map(id => (pageNames[id] || id) + '（' + id + '）').join('、')));
    }
    if (Array.isArray(question.options) && question.options.length) lines.push('  - 选项：' + md(question.options.join(' / ')));
    if (question.suggestedRule) lines.push('  - 建议规则：' + md(question.suggestedRule));
  }
  return lines.join('\n') + '\n';
}

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
export async function buildOfflineHtml(state) {
  validateState(state);
  const { project, pages } = state;
  const generated = project.pages.filter(page => Object.hasOwn(pages, page.id));
  if (!generated.length) throw new Error('尚未生成任何页面，不能导出离线原型');
  const [shell, tokens, runtime] = await Promise.all(['offline-shell.html', 'tokens.css', 'proto-runtime.js']
    .map(file => readFile(path.join(templatesDir, file), 'utf8')));
  const pageTemplates = generated.map(page => {
    const html = pages[page.id];
    // M2 仅接收可信本地源码，禁止内嵌 template 改写查看器边界；
    // 完整 HTML5 结构门禁与净化将在 M3 接入，不在此实施自研 HTML 解析。
    if (/<\/?template(?:\s|>)/i.test(html)) throw new Error('页面源码不能包含 template 标签：' + page.id);
    return '<template data-page-tpl="' + page.id + '">\n' + html + '\n</template>';
  }).join('\n');
  const parts = {
    NONCE: randomBytes(18).toString('base64'),
    TITLE: escapeHtmlText(project.title),
    TOKENS: tokens, RUNTIME: runtime,
    PAGE_TEMPLATES: pageTemplates, PROJECT_DATA: jsonForScript(project)
  };
  return shell.replace(/@@([A-Z_]+)@@/g, (match, key) => {
    if (!Object.hasOwn(parts, key)) throw new Error('离线外壳缺少模板变量：' + key);
    return parts[key];
  });
}
export async function buildDelivery(state) {
  const html = await buildOfflineHtml(state);
  const prd = buildPrd(state);
  return { html, prd, zip: createZip({ 'index.html': html, 'PRD.md': prd }) };
}
export async function writeDelivery(state, outputDir) {
  const { html, prd, zip } = await buildDelivery(state);
  const dir = path.resolve(outputDir);
  const files = { 'index.html': html, 'PRD.md': prd, [state.project.id + '.zip']: zip };
  await mkdir(path.dirname(dir), { recursive: true });
  // 输出到新目录，不覆盖历史交付件。
  await mkdir(dir);
  const created = [];
  try {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(dir, file);
      await writeFile(target, content, { flag: 'wx' });
      created.push(target);
    }
  } catch (error) {
    for (const file of created) await rm(file, { force: true });
    throw error;
  }
  return { directory: dir, htmlPath: path.join(dir, 'index.html'), prdPath: path.join(dir, 'PRD.md'), zipPath: path.join(dir, state.project.id + '.zip') };
}
