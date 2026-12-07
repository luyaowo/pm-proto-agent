(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  /* ---------- 1. Scroll Progress Hairline & Staggered Reveal ---------- */
  const progressBar = $('scroll-progress-bar');
  let rafPending = false;
  function updateScrollProgress() {
    rafPending = false;
    const doc = document.documentElement;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    if (progressBar) progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  }
  window.addEventListener('scroll', () => {
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(updateScrollProgress);
    }
  }, { passive: true });
  updateScrollProgress();

  const revealEls = [...document.querySelectorAll('[data-reveal]')];
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      }
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(el => io.observe(el));
  } else {
    revealEls.forEach(el => el.classList.add('is-in'));
  }

  /* ---------- 2. Hero Interactive Workbench Specimen ---------- */
  const spTabs = [...document.querySelectorAll('.sp-tab')];
  const spBoard = $('sp-board-view');
  const spPrd = $('sp-prd-view');
  spTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const view = tab.dataset.spView;
      spTabs.forEach(t => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      spBoard.hidden = view !== 'board';
      spPrd.hidden = view !== 'prd';
    });
  });

  const miniProto = $('hero-mini-proto');
  const miniScopeBar = $('mini-scope-bar');
  const miniPrompt = $('mini-pin-prompt');
  const specimenStatus = $('specimen-status');
  const specimenCounter = $('specimen-pin-counter');
  const tableCard = $('mp-table-card');
  const tableEl = miniProto?.querySelector('.mp-table');
  let pinCount = 1;
  let currentPickLabel = '表格第 4 列「小计（元）」（整列）';

  function clearMiniPick() {
    miniProto.querySelectorAll('.is-col-selected').forEach(n => n.classList.remove('is-col-selected'));
    miniProto.querySelectorAll('.is-row-selected').forEach(n => n.classList.remove('is-row-selected'));
    miniProto.querySelectorAll('.is-picked').forEach(n => n.classList.remove('is-picked'));
    tableCard.classList.remove('is-table-selected');
  }

  function highlightColumn(colIndex, colName) {
    clearMiniPick();
    tableEl.querySelectorAll('tr').forEach(row => {
      row.children[colIndex]?.classList.add('is-col-selected');
    });
    currentPickLabel = `表格第 ${colIndex + 1} 列「${colName}」（整列）`;
    miniPrompt.textContent = `改「${currentPickLabel}」…`;
    miniScopeBar.hidden = false;
    setScopeActive('col', `第 ${colIndex + 1} 列（整列）`);
    specimenStatus.textContent = `已定位整列：第 ${colIndex + 1} 列「${colName}」`;
  }

  function setScopeActive(scope, colText) {
    miniScopeBar.querySelectorAll('.ms-btn').forEach(btn => {
      if (btn.dataset.ms === 'col' && colText) btn.textContent = colText;
      btn.classList.toggle('active', btn.dataset.ms === scope);
    });
  }

  let activeColIdx = 3;
  let activeColName = '小计（元）';

  miniProto?.addEventListener('click', event => {
    const scopeBtn = event.target.closest('.ms-btn');
    if (scopeBtn) {
      const sc = scopeBtn.dataset.ms;
      if (sc === 'col') {
        highlightColumn(activeColIdx, activeColName);
      } else if (sc === 'tr') {
        clearMiniPick();
        tableEl.querySelector('tbody tr:nth-child(2)')?.classList.add('is-row-selected');
        currentPickLabel = '表格第 2 行（整行）';
        miniPrompt.textContent = `改「${currentPickLabel}」…`;
        setScopeActive('tr');
        specimenStatus.textContent = '已切换为整行选区：表格第 2 行';
      } else if (sc === 'table') {
        clearMiniPick();
        tableCard.classList.add('is-table-selected');
        currentPickLabel = '整个返利明细表格';
        miniPrompt.textContent = `改「${currentPickLabel}」…`;
        setScopeActive('table');
        specimenStatus.textContent = '已切换为整表选区：返利明细（DMS 同步）';
      } else if (sc === 'td') {
        clearMiniPick();
        const cell = tableEl.querySelector(`tbody tr:nth-child(2) td:nth-child(${activeColIdx + 1})`);
        cell?.classList.add('is-col-selected');
        currentPickLabel = `第 2 行 · 「${activeColName}」单元格`;
        miniPrompt.textContent = `改「${currentPickLabel}」…`;
        setScopeActive('td');
        specimenStatus.textContent = `已聚焦单个单元格：${currentPickLabel}`;
      }
      return;
    }

    const th = event.target.closest('th[data-pick]');
    if (th) {
      activeColIdx = th.cellIndex;
      activeColName = th.textContent.trim();
      highlightColumn(activeColIdx, activeColName);
      return;
    }

    const td = event.target.closest('td');
    if (td && tableEl.contains(td)) {
      activeColIdx = td.cellIndex;
      activeColName = tableEl.querySelector(`thead th:nth-child(${activeColIdx + 1})`)?.textContent.trim() || '列';
      clearMiniPick();
      td.classList.add('is-col-selected');
      currentPickLabel = `表格单元格（${td.textContent.trim()}）`;
      miniPrompt.textContent = `改「${currentPickLabel}」…`;
      miniScopeBar.hidden = false;
      setScopeActive('td', `第 ${activeColIdx + 1} 列`);
      specimenStatus.textContent = '已选定单元格，可在上方工具栏切换行、列或整表粒度';
      return;
    }

    const amountEl = event.target.closest('[data-pick="amount"]');
    if (amountEl) {
      clearMiniPick();
      amountEl.classList.add('is-picked');
      miniScopeBar.hidden = true;
      currentPickLabel = '字段「申报返利总额」(amount)';
      miniPrompt.textContent = `改「${currentPickLabel}」…`;
      specimenStatus.textContent = '已选定字段控件，显示盒模型内边距（16px）';
      return;
    }

    const submitEl = event.target.closest('[data-pick="submit"]');
    if (submitEl) {
      clearMiniPick();
      submitEl.classList.add('is-picked');
      miniScopeBar.hidden = true;
      currentPickLabel = '动作按钮「提交财务审批」(submit)';
      miniPrompt.textContent = `改「${currentPickLabel}」…`;
      specimenStatus.textContent = '已选定动作控件「提交财务审批」';
    }
  });

  // Initial specimen state shows table scope bar on col 4
  if (miniScopeBar) miniScopeBar.hidden = false;

  $('mini-pin-go')?.addEventListener('click', e => {
    e.stopPropagation();
    pinCount += 1;
    if (specimenCounter) specimenCounter.innerHTML = `待发批注 <b lang="en">${pinCount}</b>`;
    specimenStatus.textContent = `已登记第 ${pinCount} 条批注：${currentPickLabel}`;
  });

  /* ---------- 3. Live Single-Source Sync Console ---------- */
  const syncState = {
    role: 'rm',
    pageState: 'draft',
    required: true,
    roleAccess: { rm: 'editable', fin: 'hidden' },
    rev: 11
  };

  const roleBtns = [...document.querySelectorAll('[data-demo-role]')];
  const stateBtns = [...document.querySelectorAll('[data-demo-state]')];
  const reqToggle = $('demo-req-toggle');
  const accessSelect = $('demo-access-select');
  const stateBadge = $('demo-state-badge');
  const amountWrap = $('demo-amount-wrap');
  const amountInput = $('demo-amount-input');
  const reqStar = $('demo-req-star');
  const fieldMsg = $('demo-field-msg');
  const hiddenNotice = $('demo-hidden-notice');
  const submitBtn = $('demo-submit-btn');
  const approveBtn = $('demo-approve-btn');
  const runtimeToast = $('demo-runtime-toast');
  const demoRev = $('demo-rev');
  const prdRow = $('demo-prd-row');
  const prdReq = $('demo-prd-req');
  const prdRm = $('demo-prd-rm');
  const prdFin = $('demo-prd-fin');
  const prdAc = $('demo-prd-ac');
  const actionTag = $('demo-action-tag');

  function accessBadgeHtml(val) {
    if (val === 'editable') return '<span class="t-ok">可编辑</span>';
    if (val === 'readonly') return '<span class="t-ro">只读</span>';
    return '<span class="t-hide">隐藏</span>';
  }

  function pulseSync() {
    if (!prdRow) return;
    prdRow.classList.remove('flash-sync');
    void prdRow.offsetWidth;
    prdRow.classList.add('flash-sync');
  }

  function renderSyncDemo(bumpRev = false) {
    if (bumpRev) {
      syncState.rev += 1;
      pulseSync();
    }
    const role = syncState.role;
    const locked = syncState.pageState === 'locked';
    const access = syncState.roleAccess[role];

    roleBtns.forEach(b => {
      const on = b.dataset.demoRole === role;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    stateBtns.forEach(b => {
      const on = b.dataset.demoState === syncState.pageState;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });

    reqToggle.classList.toggle('active', syncState.required);
    reqToggle.setAttribute('aria-pressed', String(syncState.required));
    accessSelect.value = access;
    actionTag.textContent = locked ? '锁定态禁用' : (role === 'fin' ? '当前角色可执行' : '仅财务可执行');

    // Middle Prototype Preview
    stateBadge.textContent = locked ? '已通过锁定' : '草稿填写';
    stateBadge.classList.toggle('locked', locked);
    const isHidden = access === 'hidden';
    amountWrap.hidden = isHidden;
    hiddenNotice.hidden = !isHidden;
    reqStar.hidden = !syncState.required;
    amountInput.disabled = locked || access !== 'editable';

    submitBtn.hidden = role !== 'rm';
    submitBtn.disabled = locked;
    approveBtn.hidden = role !== 'fin';
    approveBtn.disabled = locked;

    fieldMsg.classList.remove('error');
    fieldMsg.textContent = locked
      ? '整单已锁定，所有字段强制只读且不可再提交'
      : '数值范围 0.01 - 50,000,000，须与 DMS 明细合计一致';

    // Right Synced PRD
    demoRev.textContent = `specRevision: v${syncState.rev}`;
    prdReq.innerHTML = syncState.required ? '<span class="t-req">是</span>' : '<span class="t-opt">否</span>';
    prdRm.innerHTML = accessBadgeHtml(syncState.roleAccess.rm);
    prdFin.innerHTML = accessBadgeHtml(syncState.roleAccess.fin);

    const roleName = role === 'rm' ? '区域经理' : '财务审核';
    const accessCn = access === 'editable' ? '可编辑' : (access === 'readonly' ? '只读' : '隐藏');
    if (locked) {
      prdAc.textContent = `1. 单据置为「已通过锁定」后，锁定态优先于角色权限：「区域经理」与「财务审核」均降级为只读且不可执行写操作。`;
    } else if (access === 'hidden') {
      prdAc.textContent = `1. 「${roleName}」对「申报返利总额」权限配置为隐藏，界面不渲染该控件，提交校验阶段同步豁免不可见字段。`;
    } else {
      prdAc.textContent = `1. 在「草稿填写」状态下，「${roleName}」对「申报返利总额」权限为${accessCn}（${syncState.required ? '必填' : '选填'}）；${syncState.required ? '留空或金额 ≤ 0 时提交将在原位给出校验拦截提示。' : '允许留空提交；若填写则须满足合法数值区间。'}`;
    }
  }

  roleBtns.forEach(btn => btn.addEventListener('click', () => {
    syncState.role = btn.dataset.demoRole;
    runtimeToast.className = 'sp-runtime-toast';
    runtimeToast.textContent = `已切换预览角色：${syncState.role === 'rm' ? '区域经理' : '财务审核'}`;
    renderSyncDemo(false);
  }));
  stateBtns.forEach(btn => btn.addEventListener('click', () => {
    syncState.pageState = btn.dataset.demoState;
    runtimeToast.className = 'sp-runtime-toast';
    runtimeToast.textContent = syncState.pageState === 'locked'
      ? '已切至锁定态：字段与写操作已自动拦截'
      : '已恢复草稿填写状态';
    renderSyncDemo(false);
  }));
  reqToggle?.addEventListener('click', () => {
    syncState.required = !syncState.required;
    renderSyncDemo(true);
  });
  accessSelect?.addEventListener('change', () => {
    syncState.roleAccess[syncState.role] = accessSelect.value;
    renderSyncDemo(true);
  });

  submitBtn?.addEventListener('click', () => {
    if (syncState.pageState === 'locked') {
      runtimeToast.className = 'sp-runtime-toast bad';
      runtimeToast.textContent = '已拦截：当前单据已锁定，禁止写操作';
      return;
    }
    const raw = amountInput.value.trim();
    const num = Number(raw);
    if (syncState.roleAccess.rm === 'editable') {
      if (syncState.required && !raw) {
        fieldMsg.classList.add('error');
        fieldMsg.textContent = '申报返利总额为必填项，请填写金额';
        runtimeToast.className = 'sp-runtime-toast bad';
        runtimeToast.textContent = '校验未通过：必填字段「申报返利总额」为空';
        return;
      }
      if (raw && (!Number.isFinite(num) || num < 0.01 || num > 50000000)) {
        fieldMsg.classList.add('error');
        fieldMsg.textContent = '申报返利总额必须大于 0 元，且不超过 5000 万元';
        runtimeToast.className = 'sp-runtime-toast bad';
        runtimeToast.textContent = '校验未通过：金额超出合法范围';
        return;
      }
    }
    fieldMsg.classList.remove('error');
    runtimeToast.className = 'sp-runtime-toast ok';
    runtimeToast.textContent = '校验通过：单据已流转至待财务审核（仅前端内存演示）';
  });

  approveBtn?.addEventListener('click', () => {
    syncState.pageState = 'locked';
    renderSyncDemo(false);
    runtimeToast.className = 'sp-runtime-toast ok';
    runtimeToast.textContent = '审批已通过：整单已自动进入锁定态';
  });

  renderSyncDemo(false);

  /* ---------- 4. Scroll-Choreographed Sticky Workflow ---------- */
  const wfSteps = [...document.querySelectorAll('.wf-step')];
  const wsScenes = [...document.querySelectorAll('.ws-scene')];
  const wsDots = [...document.querySelectorAll('.ws-dot')];
  const wsLabel = $('ws-step-label');
  const WF_LABELS = [
    '01 / 规格建模',
    '02 / 画板标注',
    '03 / 受控写回',
    '04 / 离线归档'
  ];
  let activeWf = 0;

  function setActiveWorkflow(idx) {
    if (idx === activeWf) return;
    activeWf = idx;
    wfSteps.forEach((s, i) => s.classList.toggle('active', i === idx));
    wsScenes.forEach((sc, i) => sc.classList.toggle('active', i === idx));
    wsDots.forEach((d, i) => d.classList.toggle('active', i === idx));
    if (wsLabel) wsLabel.textContent = WF_LABELS[idx] || '';
  }

  wfSteps.forEach((step, idx) => {
    step.addEventListener('click', () => setActiveWorkflow(idx));
  });

  let wfRaf = false;
  function syncWorkflowOnScroll() {
    wfRaf = false;
    const anchor = window.innerHeight * 0.42;
    let bestIdx = activeWf;
    let bestDist = Infinity;
    wfSteps.forEach((step, idx) => {
      const r = step.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) return;
      const center = (r.top + r.bottom) / 2;
      const dist = Math.abs(center - anchor);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    setActiveWorkflow(bestIdx);
  }
  window.addEventListener('scroll', () => {
    if (!wfRaf) {
      wfRaf = true;
      requestAnimationFrame(syncWorkflowOnScroll);
    }
  }, { passive: true });

  /* ---------- 5. Interactive 5-Tier Blast Radius Matrix ---------- */
  const TIERS = {
    L1: {
      badge: 'L1 · 规格层变更',
      title: '修订必填约束、格式校验、提示文案或角色权限',
      desc: '不修改任何页面 HTML 源码，仅更新 project.json 中对应字段或动作节点；关联页面的交互行为与需求文档随之同步派生。',
      cli: `pm-proto update-field dealer-rebate-recon amount '{"required":true}'`,
      htmlScope: '0 字节（HTML 源码只读）',
      prdSync: '由规格文件自动派生',
      guard: 'Schema 校验 + 变更前成对快照'
    },
    L2: {
      badge: 'L2 · 区块级切片替换',
      title: '调整局部文案、表头列结构、字段排布或网格布局',
      desc: '先通过 inspect 核验目标区块当前内容，将同一区块的多条批注合并为单次 replace-block。服务端按源码偏移执行局部切片替换，其余区块字节保持原样。',
      cli: 'pm-proto replace-block dealer-rebate-recon page-create block-detail /tmp/block.html',
      htmlScope: '限定于目标 data-block 区间',
      prdSync: '经 apply-prd 同步更新本页模块说明',
      guard: 'parse5 DOM 校验 + 规则版本冲突检测'
    },
    L3: {
      badge: 'L3 · 无损移除区块',
      title: '删除冗余界面模块并自动清理孤立规则',
      desc: '按标注边界精确移除目标区块源码，默认清理仅在该区块内引用的孤立字段与动作（跨页共享项予以保留），同时阻止删除页面末位区块或破坏弹窗引用关系。',
      cli: 'pm-proto remove-block dealer-rebate-recon page-create block-extra',
      htmlScope: '仅移除目标区块起止区间',
      prdSync: '自动剔除孤立字段条目并保留共享字段',
      guard: '成对快照备份，⌘Z 可同步还原区块与规则'
    },
    L4: {
      badge: 'L4 · 页面级编排',
      title: '在既有页面中新增顶层区块或调整模块顺序',
      desc: '先读取并原样保留未涉及区块的原始 HTML 片段，按新布局组装后经 apply-page 统一校验写回，防止未改动区块发生非预期改写。',
      cli: 'pm-proto apply-page dealer-rebate-recon page-create /tmp/page-create.html',
      htmlScope: '限定于当前单页文件',
      prdSync: '自动重新提取页面跳转与弹窗映射',
      guard: '拦截未声明绑定、外部资源与 DOM 结构异常'
    },
    L5: {
      badge: 'L5 · 架构初始化与扩页',
      title: '新建项目、新增独立页面或重构角色状态机',
      desc: '先经 apply-spec 确立角色、状态流转、字段权限与七章 PRD 骨架，再逐页生成合规 HTML。支持规格设计与界面实现由不同模型分工完成。',
      cli: 'pm-proto create my-app "审批台" desktop @req.txt && pm-proto apply-spec my-app spec.json',
      htmlScope: '生成新增页面文件',
      prdSync: '输出完整七章需求文档与验收条件',
      guard: '每次写回自动留存快照，支持版本追溯'
    }
  };

  const tierBtns = [...document.querySelectorAll('.tier-btn')];
  tierBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const data = TIERS[btn.dataset.tier];
      if (!data) return;
      tierBtns.forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      $('td-badge').textContent = data.badge;
      $('td-title').textContent = data.title;
      $('td-desc').textContent = data.desc;
      $('td-cli').textContent = data.cli;
      $('td-html-scope').textContent = data.htmlScope;
      $('td-prd-sync').textContent = data.prdSync;
      $('td-guard').textContent = data.guard;
    });
  });

  /* ---------- 6. Mac 1-Click Install Mode Switch & Copy ---------- */
  const INSTALL_SNIPPETS = {
    ai: '请帮我从 GitHub 安装并启动 PM 工作台：运行 git clone https://github.com/luyaowo/pm-proto-agent.git && cd pm-proto-agent && bash 启动工作台.command，确认安装完成后告诉我怎么打开。',
    cmd: 'git clone https://github.com/luyaowo/pm-proto-agent.git && cd pm-proto-agent && bash 启动工作台.command'
  };
  const imBtns = [...document.querySelectorAll('.im-btn')];
  const installCode = $('install-code');
  const copyInstallBtn = $('copy-install-btn');
  let copyTimer = null;

  imBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.im;
      imBtns.forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      if (installCode) installCode.textContent = INSTALL_SNIPPETS[mode] || '';
    });
  });

  copyInstallBtn?.addEventListener('click', async () => {
    const text = installCode?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      copyInstallBtn.textContent = '已复制';
    } catch {
      const sel = window.getSelection?.();
      if (sel && installCode) {
        const range = document.createRange();
        range.selectNodeContents(installCode);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      copyInstallBtn.textContent = '已选中，按 ⌘C';
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copyInstallBtn.textContent = '复制指令'; }, 2200);
  });
})();
