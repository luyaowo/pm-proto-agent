/* 纯声明式原型运行时：工作台画布与离线查看器共用。无持久化、无网络、无业务提交。 */
(function (global) {
  'use strict';
  const ACCESS = new Set(['editable', 'readonly', 'hidden']);
  const CONTROL = 'input,select,textarea';
  const INTERACTIVE = '[data-action],[data-submit-form],[data-write-action],[data-goto-page],[data-open-modal],[data-close-modal],[data-set-state]';
  const own = (object, key) => object != null && Object.prototype.hasOwnProperty.call(object, key);
  const lookup = (object, key) => own(object, key) ? object[key] : undefined;
  const clone = value => Array.isArray(value) ? value.slice() : value;

  function roleAccess(rule, roleId) {
    const access = lookup(rule?.roleAccess, roleId);
    return ACCESS.has(access) ? access : 'hidden';
  }
  function isPageLocked(state) {
    return !!state && (state.locked === true || state.id === 'submitted_locked');
  }
  function fieldAccess(rule, roleId, state) {
    const access = roleAccess(rule, roleId);
    // lock 永远阻断编辑；隐藏权限仍保留其可见性限制。
    return isPageLocked(state) && access !== 'hidden' ? 'readonly' : access;
  }
  function actionDecision(rule, roleId, state, writes, bound = true) {
    const access = bound ? roleAccess(rule, roleId) : (writes ? 'hidden' : 'editable');
    if (isPageLocked(state) && writes) {
      return { allowed: false, access: access === 'hidden' ? 'hidden' : 'readonly', reason: '当前单据已提交锁定' };
    }
    if (access !== 'editable') {
      return { allowed: false, access, reason: access === 'readonly' ? '当前角色仅可查看' : '当前角色无此操作权限' };
    }
    return { allowed: true, access, reason: '' };
  }
  function empty(value) {
    return value == null || value === false || (typeof value === 'string' && !value.trim()) ||
      (Array.isArray(value) && value.length === 0);
  }
  function displayValue(value) {
    if (empty(value)) return '—';
    return Array.isArray(value) ? value.join('、') : value === true ? '是' : String(value);
  }
  function validateField(rule, value) {
    if (empty(value)) return rule.required ? (rule.requiredMessage || ('请填写' + rule.label)) : '';
    const validation = rule.validation;
    if (!validation || validation === '无') return '';
    const spec = typeof validation === 'string' ? (
      ['11位手机号', '手机号', 'phone-cn'].includes(validation) ? { type: 'phone-cn' } :
      ['邮箱', 'email'].includes(validation) ? { type: 'email' } :
      ['数字', 'number'].includes(validation) ? { type: 'number' } :
      ['整数', 'integer'].includes(validation) ? { type: 'integer' } :
      { type: validation }
    ) : validation;
    const text = String(value).trim();
    let valid;
    switch (spec.type) {
      case 'phone-cn': valid = /^1[3-9]\d{9}$/.test(text); break;
      case 'email': valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text); break;
      case 'number': valid = /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text) && Number.isFinite(Number(text)); break;
      case 'integer': valid = /^[-+]?\d+$/.test(text) && Number.isSafeInteger(Number(text)); break;
      case 'length':
        valid = Number.isInteger(spec.value) && spec.value >= 0 && [...text].length === spec.value;
        break;
      case 'minLength':
        valid = Number.isInteger(spec.value) && spec.value >= 0 && [...text].length >= spec.value;
        break;
      case 'maxLength':
        valid = Number.isInteger(spec.value) && spec.value >= 0 && [...text].length <= spec.value;
        break;
      case 'range':
        valid = /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text) && Number.isFinite(Number(text)) &&
          (spec.min == null || Number.isFinite(spec.min) && Number(text) >= spec.min) &&
          (spec.max == null || Number.isFinite(spec.max) && Number(text) <= spec.max);
        break;
      default: return '该字段尚未配置可执行的格式校验：' + rule.label;
    }
    return valid ? '' : (rule.errorMessage || rule.label + '格式不正确');
  }

  function readControls(controls) {
    const input = controls[0];
    if (!input) return '';
    if (input.type === 'radio') return controls.find(item => item.checked)?.value ?? '';
    if (input.type === 'checkbox') return controls.length === 1 ? input.checked :
      controls.filter(item => item.checked).map(item => item.value);
    if (input.tagName === 'SELECT' && input.multiple) return [...input.selectedOptions].map(item => item.value);
    return input.type === 'file' ? '' : input.value;
  }
  function writeControls(controls, value) {
    const input = controls[0];
    if (!input) return;
    if (input.type === 'radio') {
      controls.forEach(item => { item.checked = String(value ?? '') === item.value; });
    } else if (input.type === 'checkbox') {
      controls.forEach(item => { item.checked = controls.length === 1 ? value === true : Array.isArray(value) && value.includes(item.value); });
    } else if (input.tagName === 'SELECT' && input.multiple) {
      [...input.options].forEach(option => { option.selected = Array.isArray(value) && value.includes(option.value); });
    } else if (input.type !== 'file') {
      input.value = value == null ? '' : String(value);
    }
  }

  function createRuntime({ root, project: initialProject, templates: initialTemplates, initialPageId, initialRoleId,
    initialDraft = {}, onChange = () => {}, onMessage = () => {}, onAction = () => {}, onOverflow = () => {} }) {
    if (!root || !initialProject) throw new Error('缺少原型容器或项目数据');
    const doc = root.ownerDocument;
    let project = initialProject;
    let templates = initialTemplates;
    let currentPageId = initialPageId;
    let currentRoleId = initialRoleId;
    const memoryDraft = Object.create(null);
    Object.entries(initialDraft).forEach(([id, value]) => {
      if (own(project.fields, id)) memoryDraft[id] = clone(value);
    });
    const pageStates = Object.create(null);
    let groups = [];
    let destroyed = false;
    let raf = null;
    const view = doc.defaultView;
    const pageById = id => project.pages.find(page => page.id === id);
    const hasPage = id => !!pageById(id) && own(templates, id);
    const currentPage = () => pageById(currentPageId);
    const currentState = () => {
      const page = currentPage();
      return page?.states.find(state => state.id === pageStates[page.id]) || page?.states[0] || null;
    };
    const info = () => ({
      pageId: currentPageId, roleId: currentRoleId ?? null, stateId: currentState()?.id ?? null,
      locked: isPageLocked(currentState()),
      draft: Object.fromEntries(Object.entries(memoryDraft).map(([key, value]) => [key, clone(value)]))
    });
    const notify = () => onChange(info());

    function availablePage() {
      return project.pages.find(page => hasPage(page.id))?.id;
    }
    if (!hasPage(currentPageId)) currentPageId = availablePage();
    if (!project.roles.some(role => role.id === currentRoleId)) currentRoleId = project.roles[0]?.id ?? null;
    for (const [id, rule] of Object.entries(project.fields)) {
      if (!own(memoryDraft, id) && own(rule, 'defaultValue')) memoryDraft[id] = clone(rule.defaultValue);
    }

    function visible(node) {
      return !node.closest('[hidden],dialog:not([open])');
    }
    function groupEditable(group) {
      return visible(group.node) && fieldAccess(group.rule, currentRoleId, currentState()) === 'editable';
    }
    function saveInputs() {
      for (const group of groups) {
        if (!group.display && group.controls.length && groupEditable(group)) {
          memoryDraft[group.id] = clone(readControls(group.controls));
        }
      }
    }
    function clearError(group) {
      group.error.hidden = true;
      group.error.textContent = '';
      for (const control of group.controls) control.removeAttribute('aria-invalid');
    }
    function setError(group, error) {
      group.error.hidden = false;
      group.error.textContent = error;
      for (const control of group.controls) control.setAttribute('aria-invalid', 'true');
    }
    function validateCurrentPage() {
      saveInputs();
      let first = null;
      for (const group of groups) {
        clearError(group);
        // 核对展示态也使用共享草稿进行校验；真实只读/隐藏字段不参与。
        if (!groupEditable(group)) continue;
        const error = validateField(group.rule, memoryDraft[group.id]);
        if (error) {
          setError(group, error);
          first ||= group;
        }
      }
      if (first) {
        first.controls.find(control => !control.disabled && !control.hidden)?.focus();
        first.node.scrollIntoView?.({ block: 'nearest' });
        scheduleOverflow();
        return false;
      }
      return true;
    }

    function stateVisibility() {
      const id = currentState()?.id || '';
      for (const node of root.querySelectorAll('[data-show-states],[data-hide-states]')) {
        const show = (node.getAttribute('data-show-states') || '').split(/[\s,]+/).filter(Boolean);
        const hide = (node.getAttribute('data-hide-states') || '').split(/[\s,]+/).filter(Boolean);
        if ((show.length && !show.includes(id)) || hide.includes(id)) node.hidden = true;
      }
    }
    function bindField(original) {
      let node = original;
      let id = original.getAttribute('data-field');
      // 兼容简单输入控件直接绑定；正式模板推荐使用字段行容器。
      if (original.matches(CONTROL)) {
        node = doc.createElement('div');
        node.className = currentPage()?.viewport === 'mobile' ? 'mobile-field' : 'desktop-field';
        node.setAttribute('data-field', id);
        if (original.hidden) node.hidden = true;
        original.replaceWith(node);
        original.removeAttribute('data-field');
        node.append(original);
      }
      const rule = lookup(project.fields, id);
      if (!rule || !rule.pages.includes(currentPageId)) {
        node.hidden = true;
        node.querySelectorAll(CONTROL).forEach(control => { control.disabled = true; });
        return;
      }
      const display = node.getAttribute('data-field-mode') === 'display';
      const controls = [...node.querySelectorAll(CONTROL)].filter(control => control.closest('[data-field]') === node);
      const access = fieldAccess(rule, currentRoleId, currentState());
      if (access === 'hidden') node.hidden = true;
      const editable = access === 'editable';
      const active = editable && visible(node);
      let label = node.querySelector('[data-field-label],.mobile-label,.desktop-label,label');
      if (!label) {
        label = doc.createElement('span');
        label.className = currentPage()?.viewport === 'mobile' ? 'mobile-label' : 'desktop-label';
        node.prepend(label);
      }
      label.textContent = rule.label;
      const marker = doc.createElement('span');
      marker.className = display ? 'field-required-badge' : 'field-required';
      marker.textContent = display ? '必填核验' : '*';
      marker.setAttribute('aria-label', '必填');
      if (editable && rule.required) label.append(marker);
      if (display) {
        let output = node.querySelector('[data-field-value]');
        if (!output) {
          output = doc.createElement('span');
          output.setAttribute('data-field-value', '');
          output.className = 'mobile-value';
          node.append(output);
        }
        output.textContent = displayValue(memoryDraft[id]);
        controls.forEach(control => { control.disabled = true; control.hidden = true; });
      } else if (access === 'readonly') {
        controls.forEach(control => { control.disabled = true; control.hidden = true; });
        const output = doc.createElement('span');
        output.className = 'field-readonly';
        output.setAttribute('data-field-value', '');
        output.textContent = displayValue(memoryDraft[id]);
        node.append(output);
      } else {
        if (!own(memoryDraft, id) && editable && controls.length) memoryDraft[id] = clone(readControls(controls));
        writeControls(controls, memoryDraft[id]);
        for (const control of controls) {
          control.disabled = !active;
          control.required = active && rule.required && !(control.type === 'checkbox' && controls.length > 1);
          control.setAttribute('aria-required', String(active && rule.required));
        }
      }
      const error = doc.createElement('div');
      error.className = 'field-error';
      error.hidden = true;
      error.setAttribute('role', 'alert');
      node.append(error);
      groups.push({ node, id, rule, controls, display, error });
    }
    function actionRule(node) {
      return lookup(project.actions, node.getAttribute('data-action'));
    }
    function writes(node) {
      return node.hasAttribute('data-submit-form') || node.hasAttribute('data-write-action') || node.hasAttribute('data-set-state');
    }
    function decision(node) {
      const rule = actionRule(node);
      const bound = node.hasAttribute('data-action');
      if (bound && (!rule || (rule.pages && !rule.pages.includes(currentPageId)))) {
        return { allowed: false, access: 'hidden', reason: '当前页面未声明此动作' };
      }
      return actionDecision(rule, currentRoleId, currentState(), writes(node), bound);
    }
    function bindActions() {
      for (const node of root.querySelectorAll(INTERACTIVE)) {
        const result = decision(node);
        const rule = actionRule(node);
        if (rule) {
          const label = node.querySelector('[data-action-label]');
          if (label) label.textContent = rule.label;
          else if (!node.children.length) node.textContent = rule.label;
        }
        if (result.access === 'hidden') node.hidden = true;
        if (!result.allowed) {
          if ('disabled' in node) node.disabled = true;
          node.setAttribute('aria-disabled', 'true');
          node.setAttribute('title', result.reason);
          node.tabIndex = -1;
        }
        if (node.tagName === 'BUTTON') node.type = 'button';
      }
      if (isPageLocked(currentState())) {
        // 包括未绑定字段的输入控件，全部在锁定态禁用。
        root.querySelectorAll(CONTROL).forEach(control => { control.disabled = true; });
      }
    }

    function scheduleOverflow() {
      if (!view?.requestAnimationFrame) return;
      if (raf !== null) view.cancelAnimationFrame(raf);
      raf = view.requestAnimationFrame(() => {
        raf = null;
        if (destroyed) return;
        const width = root.clientWidth;
        const scrollWidth = root.scrollWidth;
        onOverflow({ overflow: scrollWidth > width + 1, width, scrollWidth });
      });
    }
    const observer = view?.ResizeObserver ? new view.ResizeObserver(scheduleOverflow) : null;
    observer?.observe(root);

    function render() {
      if (destroyed) return;
      groups = [];
      const page = currentPage();
      const template = lookup(templates, currentPageId);
      root.replaceChildren();
      root.setAttribute('data-viewport', page?.viewport || project.viewport || 'mobile');
      root.setAttribute('data-page-id', currentPageId || '');
      root.setAttribute('data-page-state', currentState()?.id || '');
      if (!page || !template) {
        const placeholder = doc.createElement('p');
        placeholder.textContent = '此页面尚未生成原型。';
        placeholder.className = 'muted';
        root.append(placeholder);
        notify();
        return;
      }
      if (typeof template === 'string') {
        const inert = doc.createElement('template');
        inert.innerHTML = template;
        root.append(inert.content.cloneNode(true));
      } else {
        root.append(template.content.cloneNode(true));
      }
      stateVisibility();
      for (const modal of root.querySelectorAll('[data-modal]:not(dialog)')) modal.hidden = true;
      for (const node of [...root.querySelectorAll('[data-field]')]) bindField(node);
      bindActions();
      for (const node of root.querySelectorAll('.truncate')) {
        if (!node.hasAttribute('title')) node.setAttribute('title', node.textContent.trim());
      }
      notify();
      scheduleOverflow();
    }

    function setPage(id) {
      if (!hasPage(id)) { onMessage('目标页面尚未生成', 'warning'); return false; }
      saveInputs();
      currentPageId = id;
      render();
      return true;
    }
    function setRole(id) {
      if (!project.roles.some(role => role.id === id)) return false;
      saveInputs();
      currentRoleId = id;
      render();
      return true;
    }
    function setState(id, scope = 'page') {
      if (!currentPage()?.states.some(state => state.id === id)) {
        onMessage('当前页面未声明该状态', 'warning'); return false;
      }
      saveInputs();
      if (scope === 'project') {
        for (const page of project.pages) if (page.states.some(state => state.id === id)) pageStates[page.id] = id;
      } else {
        pageStates[currentPageId] = id;
      }
      render();
      return true;
    }
    function findModal(id) {
      return [...root.querySelectorAll('dialog,[data-modal]')].find(node => node.id === id || node.getAttribute('data-modal') === id);
    }
    function toggleModal(id, show) {
      const modal = findModal(id);
      if (!modal) { onMessage('当前页面未声明该弹窗', 'warning'); return false; }
      if (!show) saveInputs();
      if (modal.tagName === 'DIALOG') {
        if (show && !modal.open) { modal.hidden = false; modal.showModal?.(); }
        else if (!show && modal.open) modal.close?.();
      } else {
        modal.hidden = !show;
      }
      // 弹窗内的字段恢复当前角色/状态权限后才允许编辑。
      for (const group of groups.filter(group => modal.contains(group.node))) {
        const editable = !group.display && groupEditable(group);
        for (const control of group.controls) {
          control.disabled = !editable;
          control.required = editable && group.rule.required && !(control.type === 'checkbox' && group.controls.length > 1);
          control.setAttribute('aria-required', String(editable && group.rule.required));
        }
      }
      scheduleOverflow();
      return true;
    }
    function triggerAction(node) {
      if (destroyed || !node || !root.contains(node) || !node.matches(INTERACTIVE)) return false;
      // 运行时重新计算权限，不依赖 disabled/display 等呈现层状态。
      const permission = decision(node);
      if (!permission.allowed) { onMessage(permission.reason, 'warning'); return false; }
      if (!visible(node) || node.disabled || node.getAttribute('aria-disabled') === 'true') {
        onMessage('当前操作不可用', 'warning'); return false;
      }
      if (node.hasAttribute('data-submit-form') && !validateCurrentPage()) {
        onMessage('请检查表单中的提示', 'warning'); return false;
      }
      const targetPage = node.getAttribute('data-goto-page');
      const targetState = node.getAttribute('data-set-state');
      const open = node.getAttribute('data-open-modal');
      const close = node.getAttribute('data-close-modal');
      if (targetPage && !hasPage(targetPage)) {
        onMessage('目标页面尚未生成', 'warning'); return false;
      }
      if (targetState && !currentPage()?.states.some(state => state.id === targetState)) {
        onMessage('当前页面未声明该状态', 'warning'); return false;
      }
      if ((open && !findModal(open)) || (close && !findModal(close))) {
        onMessage('当前页面未声明该弹窗', 'warning'); return false;
      }
      const actionId = node.getAttribute('data-action');
      const rule = actionRule(node);
      saveInputs();
      if (targetState) setState(targetState, node.getAttribute('data-set-state-scope') === 'project' ? 'project' : 'page');
      if (targetPage) setPage(targetPage);
      if (open) toggleModal(open, true);
      if (close) toggleModal(close, false);
      if (actionId) onAction({ actionId, ...info() });
      if (!targetPage && !open && !close && rule) onMessage('已触发：' + rule.label + '（仅原型演示）', 'success');
      else onMessage('', 'info');
      return true;
    }
    function handleClick(event) {
      const node = event.target.closest?.(INTERACTIVE);
      if (!node || !root.contains(node)) return;
      event.preventDefault();
      event.stopPropagation();
      triggerAction(node);
    }
    function handleSubmit(event) {
      event.preventDefault();
      event.stopPropagation();
      const node = event.submitter?.matches(INTERACTIVE) ? event.submitter : event.target.querySelector('[data-submit-form]');
      if (node) triggerAction(node);
    }
    function handleInput(event) {
      const group = groups.find(group => group.controls.includes(event.target));
      if (!group || group.display) return;
      if (!groupEditable(group)) {
        writeControls(group.controls, memoryDraft[group.id]);
        return;
      }
      memoryDraft[group.id] = clone(readControls(group.controls));
      if (!group.error.hidden) {
        const error = validateField(group.rule, memoryDraft[group.id]);
        if (error) setError(group, error); else clearError(group);
      }
      notify();
      scheduleOverflow();
    }

    root.addEventListener('click', handleClick, true);
    root.addEventListener('submit', handleSubmit, true);
    root.addEventListener('input', handleInput, true);
    root.addEventListener('change', handleInput, true);

    function updateProject(nextProject, nextTemplates = templates) {
      saveInputs();
      project = nextProject;
      templates = nextTemplates;
      if (!project.roles.some(role => role.id === currentRoleId)) currentRoleId = project.roles[0]?.id ?? null;
      if (!hasPage(currentPageId)) currentPageId = availablePage();
      for (const id of Object.keys(memoryDraft)) if (!own(project.fields, id)) delete memoryDraft[id];
      for (const [id, rule] of Object.entries(project.fields)) {
        if (!own(memoryDraft, id) && own(rule, 'defaultValue')) memoryDraft[id] = clone(rule.defaultValue);
      }
      render();
    }
    function destroy() {
      destroyed = true;
      observer?.disconnect();
      if (raf !== null) view.cancelAnimationFrame(raf);
      root.removeEventListener('click', handleClick, true);
      root.removeEventListener('submit', handleSubmit, true);
      root.removeEventListener('input', handleInput, true);
      root.removeEventListener('change', handleInput, true);
    }
    render();
    return { setPage, setRole, setState, updateProject, validateCurrentPage, triggerAction, getState: info, destroy };
  }

  global.ProtoRuntime = Object.freeze({ createRuntime, roleAccess, isPageLocked, fieldAccess, actionDecision, validateField, displayValue });
})(globalThis);
