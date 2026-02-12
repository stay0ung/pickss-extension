/**
 * Design QA Tool - Side Panel (v4)
 *
 * v4: SearchSelect 자동완성, 이전 값 기억, 에픽 선택, 스마트 타이틀
 */
(function () {
  'use strict';

  // ── State ──
  let elData = null;
  let treeNodes = []; // [{depth, tag, cls, sel, props, expanded, checked:{}, notes:{}, customNoteActive:false, customNoteText:''}]
  let titleOverrides = {}; // { 'nodeIdx:propKey': 'custom title', 'nodeIdx:_custom': 'custom title' }
  let activeTabId = null;
  let screenshotDataUrl = null;
  let jiraMode = 'multi'; // 'multi' = 개별 티켓, 'single' = 하나의 티켓

  // SearchSelect instances
  let ssProject, ssType, ssPriority, ssUser, ssEpic;
  let _ssInited = false;
  // Epic pagination state
  let _epicPk = '', _epicNextStart = 0, _epicTotal = 0;

  const CAT_COLORS = {
    padding:'#4CAF50', margin:'#FF9800', border:'#CDBD25', layout:'#2196F3',
    spacing:'#9C27B0', background:'#42A5F5', shadow:'#607D8B', size:'#00BCD4',
    typography:'#E91E63', color:'#F44336',
  };
  const CAT_KO = {
    layout:'레이아웃', spacing:'간격', size:'크기', padding:'패딩', margin:'마진',
    border:'테두리', typography:'타이포그래피', color:'색상', background:'배경', shadow:'효과',
  };

  // ═══════════════════════════════════════════════════
  // SearchSelect — reusable autocomplete dropdown
  // ═══════════════════════════════════════════════════
  class SearchSelect {
    constructor(el, opts = {}) {
      this.el = el;
      this.placeholder = opts.placeholder || '선택';
      this.freeText = opts.freeText || false;
      this.emptyMsg = opts.emptyMsg || '결과 없음';
      this.onSelect = opts.onSelect || (() => {});
      this._onInput = opts.onInput || null;
      this._onLoadMore = opts.onLoadMore || null;
      this.items = [];
      this.filtered = [];
      this.selected = null;
      this.hiIdx = -1;
      this._isOpen = false;
      this._loading = false;
      this._searching = false;
      this._loadingMore = false;
      this._hasMore = false;
      this._build();
    }
    _build() {
      this.el.innerHTML = `<input type="text" class="ss-input" placeholder="${this.placeholder}" autocomplete="off"><div class="ss-arrow">▾</div><div class="ss-dropdown"></div>`;
      this.inp = this.el.querySelector('.ss-input');
      this.dd = this.el.querySelector('.ss-dropdown');
      this._composing = false; // IME 조합 중 플래그
      this.inp.addEventListener('focus', () => this._open());
      this.inp.addEventListener('input', () => this._filter());
      this.inp.addEventListener('keydown', e => this._key(e));
      this.inp.addEventListener('blur', () => setTimeout(() => this._close(), 180));
      this.inp.addEventListener('compositionstart', () => { this._composing = true; });
      this.inp.addEventListener('compositionend', () => { this._composing = false; });
      this.el.querySelector('.ss-arrow').addEventListener('click', () => this.inp.focus());
      // 무한 스크롤
      this.dd.addEventListener('scroll', () => {
        if (!this._hasMore || this._loadingMore || !this._onLoadMore) return;
        const { scrollTop, scrollHeight, clientHeight } = this.dd;
        if (scrollTop + clientHeight >= scrollHeight - 30) {
          this._loadingMore = true;
          this._renderLoadingMore();
          this._onLoadMore();
        }
      });
    }
    setLoading(v) {
      this._loading = v;
      if (this._isOpen) this._render();
    }
    setItems(items) {
      this.items = items || [];
      this.filtered = this.items;
      this._loading = false;
      if (this.selected && !this.items.find(i => i.value === this.selected.value)) this.selected = null;
      if (this._isOpen) this._render();
    }
    appendItems(items, hasMore) {
      const existing = new Set(this.items.map(i => i.value));
      const newOnly = (items || []).filter(i => !existing.has(i.value));
      this.items = [...this.items, ...newOnly];
      this._hasMore = !!hasMore;
      this._loadingMore = false;
      // 현재 필터 적용
      const q = this.inp.value.toLowerCase();
      this.filtered = q ? this.items.filter(i => i.label.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)) : this.items;
      if (this._isOpen) this._render();
    }
    setHasMore(v) { this._hasMore = v; }
    doneLoadingMore() { this._loadingMore = false; }
    getValue() {
      if (this.selected) return this.selected.value;
      if (this.freeText) return this.inp.value.trim();
      return '';
    }
    getLabel() { return this.selected?.label || this.inp.value.trim(); }
    setValue(val) {
      const it = this.items.find(i => i.value === val);
      if (it) { this.selected = it; this.inp.value = it.label; }
      else if (this.freeText && val) { this.selected = null; this.inp.value = val; }
    }
    clear() { this.selected = null; this.inp.value = ''; }
    _open() {
      if (this.selected) { this.inp.value = this.selected.label; this.inp.select(); }
      this.filtered = this.items;
      this.hiIdx = -1;
      this._isOpen = true;
      this._render();
      this.dd.classList.add('open');
      this._positionDD();
    }
    _close() {
      this._isOpen = false;
      this._searching = false;
      this.dd.classList.remove('open');
      // 입력값이 비어있으면 선택 해제
      if (!this.inp.value.trim()) {
        if (this.selected) {
          this.selected = null;
          this.onSelect(null); // 선택 해제 알림
        }
        this.inp.value = '';
      } else if (this.selected) {
        this.inp.value = this.selected.label;
      } else if (!this.freeText) {
        this.inp.value = '';
      }
      this.hiIdx = -1;
    }
    _positionDD() {
      const r = this.inp.getBoundingClientRect();
      this.dd.style.top = r.bottom + 2 + 'px';
      this.dd.style.left = r.left + 'px';
      this.dd.style.width = r.width + 'px';
    }
    _filter() {
      const q = this.inp.value.toLowerCase();
      this.filtered = q ? this.items.filter(i => i.label.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)) : this.items;
      // 검색어가 있을 때만 첫 번째 항목 하이라이트, 빈 값이면 -1
      this.hiIdx = (q && this.filtered.length) ? 0 : -1;
      // onInput 핸들러가 있고 로컬 결과 없으면 → "검색 중" 표시 (결과없음 깜빡임 방지)
      if (!this.filtered.length && q.length >= 2 && this._onInput) this._searching = true;
      this._render();
      if (!this._isOpen) { this._isOpen = true; this.dd.classList.add('open'); this._positionDD(); }
      if (this._onInput) this._onInput(this.inp.value);
    }
    _render() {
      if (this._loading) { this.dd.innerHTML = '<div class="ss-loading">로딩 중…</div>'; return; }
      if (this._searching) { this.dd.innerHTML = '<div class="ss-loading">🔍 API에서 검색 중…</div>'; return; }
      if (!this.filtered.length) { this.dd.innerHTML = `<div class="ss-empty">${this.emptyMsg}</div>`; return; }
      let html = this.filtered.map((it, i) =>
        `<div class="ss-item${i===this.hiIdx?' hi':''}${this.selected?.value===it.value?' sel':''}" data-i="${i}">${esc(it.label)}</div>`
      ).join('');
      if (this._loadingMore) html += '<div class="ss-loading-more">불러오는 중…</div>';
      else if (this._hasMore) html += '<div class="ss-loading-more" style="color:#aaa">↓ 스크롤하여 더 보기</div>';
      this.dd.innerHTML = html;
      this.dd.querySelectorAll('.ss-item').forEach(el => {
        el.addEventListener('mousedown', e => { e.preventDefault(); this._pick(this.filtered[+el.dataset.i]); });
      });
      if (this.hiIdx >= 0) { const hi = this.dd.querySelector('.hi'); if (hi) hi.scrollIntoView({ block:'nearest' }); }
    }
    _renderLoadingMore() {
      const exist = this.dd.querySelector('.ss-loading-more');
      if (exist) { exist.textContent = '불러오는 중…'; exist.style.color = ''; }
      else this.dd.insertAdjacentHTML('beforeend', '<div class="ss-loading-more">불러오는 중…</div>');
    }
    _pick(it) { 
      this.selected = it; 
      this.inp.value = it.label; // 먼저 값 설정
      this._close(); 
      this.onSelect(it); 
    }
    _key(e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.hiIdx = Math.min(this.hiIdx+1, this.filtered.length-1); this._render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.hiIdx = Math.max(this.hiIdx-1, 0); this._render(); }
      else if (e.key === 'Enter') { 
        e.preventDefault(); 
        // IME 조합 중이면 무시 (한글 중복 입력 방지)
        if (this._composing || e.isComposing) return;
        // 입력값이 비어있으면 선택 해제
        if (!this.inp.value.trim()) {
          this.selected = null;
          this._close();
          this.onSelect(null);
          return;
        }
        if (this.hiIdx >= 0 && this.filtered[this.hiIdx]) {
          this._pick(this.filtered[this.hiIdx]); 
        }
      }
      else if (e.key === 'Escape') { this._close(); this.inp.blur(); }
    }
  }

  // ═══════════════════════════════════════════════════
  // Init
  // ═══════════════════════════════════════════════════
  const panelPort = chrome.runtime.connect({ name: 'dq-panel' });

  function init() { bindUI(); listenResults(); show('v-start'); }

  function notifyTabId() {
    try { panelPort.postMessage({ type: 'PANEL_TAB_ID', tabId: activeTabId }); } catch(e) {}
  }

  function toContent(action, data = {}) {
    if (!activeTabId) return;
    chrome.runtime.sendMessage({ type:'TO_CONTENT', payload:{ tabId:activeTabId, action, data } }).catch(()=>{});
  }

  function listenResults() {
    chrome.runtime.onMessage.addListener(msg => {
      if (msg.type !== 'DQ_RESULT') return;
      switch (msg.action) {
        case 'ACTIVATED': show('v-inspect'); break;
        case 'DEACTIVATED': show('v-start'); break;
        case 'ELEMENT_SELECTED': onElementSelected(msg.data); break;
      }
    });
  }

  // ═══════════════════════════════════════════════════
  // UI Binding
  // ═══════════════════════════════════════════════════
  function bindUI() {
    $('btn-activate').onclick = async () => {
      $('btn-activate').disabled = true;
      $('btn-activate').textContent = '주입 중…';
      try {
        const res = await chrome.runtime.sendMessage({ type:'INJECT_AND_ACTIVATE' });
        if (res?.ok) { activeTabId = res.tabId; notifyTabId(); show('v-inspect'); }
        else { alert('실패: '+(res?.error||'오류')); show('v-start'); }
      } catch(e) { alert('오류: '+e.message); }
      $('btn-activate').disabled = false;
      $('btn-activate').textContent = '인스펙션 시작';
    };
    $('btn-jira').onclick = async () => {
      $('btn-jira').disabled = true; $('btn-jira').textContent = '캡처 중…';
      await captureScreenshot();
      $('btn-jira').disabled = false; $('btn-jira').textContent = 'Jira 티켓 생성';
      show('v-jira'); enterJiraView();
    };
    $('btn-back').onclick = () => show('v-props');
    $('btn-submit').onclick = submitTickets;
    $('btn-reset').onclick = () => {
      toContent('CLEAR_ALL');
      chrome.runtime.sendMessage({ type:'INJECT_AND_ACTIVATE' }).then(r => { if (r?.ok) { activeTabId = r.tabId; notifyTabId(); } });
      elData = null; treeNodes = []; titleOverrides = {}; screenshotDataUrl = null;
      show('v-inspect');
    };
    $('btn-settings').onclick = () => chrome.runtime.openOptionsPage();
  }

  // ═══════════════════════════════════════════════════
  // View switch
  // ═══════════════════════════════════════════════════
  function show(id) { document.querySelectorAll('.view').forEach(v => v.classList.remove('active')); $(id)?.classList.add('active'); }

  // ═══════════════════════════════════════════════════
  // Element selected — build tree
  // ═══════════════════════════════════════════════════
  function onElementSelected(data) {
    elData = data;
    titleOverrides = {};

    // Build tree nodes: ancestors (reversed so outermost first) + selected element + children
    treeNodes = [];
    if (data.ancestors?.length) {
      const reversed = [...data.ancestors].reverse();
      for (const anc of reversed) {
        treeNodes.push({
          depth: anc.depth, tag: anc.tag, cls: anc.cls, sel: anc.sel,
          props: null, expanded: false, checked: {}, notes: {},
          customNoteActive: false, customNoteText: '',
        });
      }
    }
    // Selected element (depth 0) — auto-expanded
    treeNodes.push({
      depth: 0, tag: data.tag, cls: data.cls, sel: data.selector,
      props: data.props, expanded: true, checked: {}, notes: {},
      customNoteActive: false, customNoteText: '',
    });
    // Children (childIdx 0, 1, 2...)
    if (data.children?.length) {
      for (const child of data.children) {
        treeNodes.push({
          depth: -1, childIdx: child.childIdx, tag: child.tag, cls: child.cls, sel: child.sel,
          props: null, expanded: false, checked: {}, notes: {},
          customNoteActive: false, customNoteText: '',
        });
      }
    }

    renderPath(data);
    renderTree();
    updateFooter();
    show('v-props');
  }

  function renderPath(data) {
    const pathEl = $('el-path'); pathEl.innerHTML = '';
    if (data.path?.length) {
      data.path.forEach((item, i) => {
        if (i > 0) { const s = document.createElement('span'); s.className = 'path-sep'; s.textContent = ' › '; pathEl.appendChild(s); }
        const span = document.createElement('span');
        span.className = 'path-item' + (i === data.path.length-1 ? ' current' : '');
        span.textContent = item.cls?.length ? `${item.tag}.${item.cls[0]}` : item.tag;
        span.title = item.sel;
        if (i < data.path.length-1) { span.style.cursor = 'pointer'; span.onclick = () => { for (let s=0; s<data.path.length-1-i; s++) toContent('GO_PARENT'); }; }
        pathEl.appendChild(span);
      });
    }
    $('el-sel').textContent = data.selector;
  }

  // ═══════════════════════════════════════════════════
  // Tree-based property rendering
  // ═══════════════════════════════════════════════════
  function renderTree() {
    const list = $('prop-list'); list.innerHTML = '';
    treeNodes.forEach((node, idx) => {
      const isChild = node.childIdx !== undefined;
      const isSelected = node.depth === 0 && !isChild;
      const isAncestor = node.depth > 0;
      const section = document.createElement('div');
      section.className = 'tree-node' + (node.expanded ? ' expanded' : '') + (isSelected ? ' current' : '') + (isChild ? ' child' : '');

      // Header
      const header = document.createElement('div');
      header.className = 'tree-node-hdr';
      const displayName = node.cls?.length ? `${node.tag}.${node.cls[0]}` : node.tag;
      const truncName = displayName.length > 35 ? displayName.slice(0, 32) + '…' : displayName;
      const label = isSelected ? '선택' : isChild ? '하위' : '상위';
      const badgeCls = isSelected ? 'sel' : isChild ? 'child' : 'anc';
      const chkCnt = Object.keys(node.checked).length + (node.customNoteActive && node.customNoteText.trim() ? 1 : 0);

      header.innerHTML = `<span class="tree-arrow">${node.expanded ? '▾' : '▸'}</span>`
        + `<span class="tree-tag" title="${esc(node.sel)}">${esc(truncName)}</span>`
        + `<span class="tree-badge tree-badge-${badgeCls}">${label}</span>`
        + (chkCnt > 0 ? `<span class="tree-chk-cnt">${chkCnt}</span>` : '');
      header.onclick = () => toggleNode(idx);
      // 트리 노드 hover → 해당 요소 영역 오버레이 표시
      if (isChild) {
        header.onmouseenter = () => toContent('HOVER_NODE', { childIdx: node.childIdx });
        header.onmouseleave = () => toContent('HOVER_NODE', { depth: -1 });
      } else {
        header.onmouseenter = () => toContent('HOVER_NODE', { depth: node.depth });
        header.onmouseleave = () => toContent('HOVER_NODE', { depth: -1 });
      }
      section.appendChild(header);

      // Body (collapsible)
      if (node.expanded) {
        const body = document.createElement('div');
        body.className = 'tree-node-body';
        if (node.props) {
          renderNodeProps(body, node, idx);
        } else {
          body.innerHTML = '<div class="tree-loading">CSS 속성 로딩 중…</div>';
        }
        section.appendChild(body);
      }

      list.appendChild(section);
    });
  }

  function renderNodeProps(container, node, nodeIdx) {
    const groups = {};
    (node.props || []).forEach(p => (groups[p.cat] = groups[p.cat] || []).push(p));
    const order = ['layout','spacing','size','padding','margin','border','typography','color','background','shadow'];
    order.forEach(cat => {
      if (!groups[cat]?.length) return;
      const hdr = document.createElement('div'); hdr.className = 'cat-hdr'; hdr.textContent = CAT_KO[cat]||cat; container.appendChild(hdr);
      groups[cat].forEach(p => container.appendChild(makePropItem(p, CAT_COLORS[cat]||'#3B82F6', nodeIdx)));
    });

    // Custom note (per node)
    const noteArea = document.createElement('div'); noteArea.className = 'custom-note-area';
    noteArea.innerHTML = `<div class="custom-note-toggle ${node.customNoteActive?'checked':''}"><div class="prop-chk custom-chk"><svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 6l3 3 5-5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/></svg></div><span class="custom-note-label">✏️ 직접 입력</span><span class="custom-note-hint">속성 외 요청사항을 자유롭게 작성</span></div><div class="custom-note-box" style="display:${node.customNoteActive?'':'none'}"><textarea class="custom-note-input" placeholder="예: 이 영역에 아이콘을 추가해주세요" rows="3">${esc(node.customNoteText||'')}</textarea></div>`;
    const toggle = noteArea.querySelector('.custom-note-toggle');
    const box = noteArea.querySelector('.custom-note-box');
    const input = noteArea.querySelector('.custom-note-input');
    toggle.onclick = () => {
      node.customNoteActive = !node.customNoteActive;
      toggle.classList.toggle('checked', node.customNoteActive);
      box.style.display = node.customNoteActive ? '' : 'none';
      if (node.customNoteActive) setTimeout(() => input.focus(), 30);
      else { node.customNoteText = ''; input.value = ''; }
      // 페이지에 직접 입력 포커스 표시/해제
      const nodeMsg = node.childIdx !== undefined ? { childIdx: node.childIdx } : { depth: node.depth };
      toContent(node.customNoteActive ? 'FOCUS_NODE' : 'UNFOCUS_NODE', nodeMsg);
      updateFooter(); updateTreeBadge(nodeIdx);
    };
    input.oninput = e => { node.customNoteText = e.target.value; updateFooter(); };
    container.appendChild(noteArea);
    // 이미 활성화된 상태로 렌더링되면 포커스 복원
    if (node.customNoteActive) {
      const nodeMsg = node.childIdx !== undefined ? { childIdx: node.childIdx } : { depth: node.depth };
      toContent('FOCUS_NODE', nodeMsg);
    }
  }

  async function toggleNode(idx) {
    const node = treeNodes[idx];
    if (node.expanded) {
      node.expanded = false;
    } else {
      node.expanded = true;
      // Lazy load CSS if not loaded
      if (!node.props && activeTabId) {
        const isChild = node.childIdx !== undefined;
        const isAncestor = node.depth > 0;
        if (isChild) {
          try {
            const r = await chrome.runtime.sendMessage({ type:'READ_CHILD_CSS', payload:{ tabId:activeTabId, childIdx: node.childIdx } });
            node.props = r?.success ? r.props : [];
          } catch(e) { node.props = []; }
        } else if (isAncestor) {
          try {
            const r = await chrome.runtime.sendMessage({ type:'READ_ANCESTOR_CSS', payload:{ tabId:activeTabId, depth: node.depth } });
            node.props = r?.success ? r.props : [];
          } catch(e) { node.props = []; }
        }
      }
    }
    renderTree();
  }

  function updateTreeBadge(nodeIdx) {
    // Update checked count badge in tree header (lightweight)
    const headers = $('prop-list')?.querySelectorAll('.tree-node-hdr');
    if (!headers?.[nodeIdx]) return;
    const node = treeNodes[nodeIdx];
    const cnt = Object.keys(node.checked).length + (node.customNoteActive && node.customNoteText.trim() ? 1 : 0);
    const existing = headers[nodeIdx].querySelector('.tree-chk-cnt');
    if (cnt > 0) {
      if (existing) existing.textContent = cnt;
      else {
        const span = document.createElement('span');
        span.className = 'tree-chk-cnt'; span.textContent = cnt;
        headers[nodeIdx].appendChild(span);
      }
    } else if (existing) existing.remove();
  }

  function nodeComponentName(node) {
    if (node.cls?.length) return parseClasses(node.cls);
    return node.tag || '';
  }

  function makePropItem(prop, color, nodeIdx) {
    const node = treeNodes[nodeIdx];
    const wrap = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'prop-row' + (node.checked[prop.key] ? ' checked' : '');
    row.style.setProperty('--c', color);

    const isColorProp = ['color','fill','stroke','background-color'].includes(prop.key);
    const dotColor = isColorProp && prop.comp && prop.comp !== 'none' ? prop.comp : null;
    const hasToken = !!prop.token;

    // Build mixed range text (replaces raw value)
    let mixedText = '';
    if (prop.childVals?.length) {
      const allVals = [prop.val, ...prop.childVals];
      const nums = allVals.map(v => parseFloat(v)).filter(n => !isNaN(n));
      if (nums.length >= 2) {
        const mn = Math.min(...nums), mx = Math.max(...nums);
        mixedText = `혼합 ${mn}~${mx}`;
      } else {
        mixedText = '혼합';
      }
    }

    let valHtml;
    if (mixedText) {
      // token + mixed range (no raw value)
      valHtml = hasToken
        ? `<span class="prop-token">${esc(prop.token)}</span><span class="prop-raw">${esc(mixedText)}</span>`
        : `${esc(prop.val)} <span class="prop-raw">${esc(mixedText)}</span>`;
    } else {
      valHtml = hasToken
        ? `<span class="prop-token">${esc(prop.token)}</span><span class="prop-raw">${esc(prop.val)}</span>`
        : esc(prop.val);
    }
    const dotStyle = dotColor ? ` style="background:${dotColor};opacity:1;width:9px;height:9px;border:1px solid rgba(0,0,0,0.15)"` : '';

    row.innerHTML = `<div class="prop-chk"><svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 6l3 3 5-5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/></svg></div><span class="prop-k">${esc(prop.dk||prop.key)}</span><span class="prop-v" title="${esc(prop.comp)}">${valHtml}</span><div class="prop-dot"${dotStyle}></div>`;

    // Hover/check overlays for all tree nodes (depth/child-aware)
    const nodeMsg = node.childIdx !== undefined
      ? { depth: 0, childIdx: node.childIdx }
      : { depth: node.depth };
    row.onmouseenter = () => toContent('HOVER_PROP', { key:prop.key, ...nodeMsg });
    row.onmouseleave = () => toContent('HOVER_PROP', { key:null, ...nodeMsg });

    row.onclick = e => {
      e.stopPropagation();
      if (node.checked[prop.key]) {
        delete node.checked[prop.key]; delete node.notes[prop.key];
        row.classList.remove('checked');
        toContent('UNCHECK_PROP', { key:prop.key, ...nodeMsg });
        const inp = wrap.querySelector('.change-box'); if (inp) inp.remove();
      } else {
        node.checked[prop.key] = true; row.classList.add('checked');
        toContent('CHECK_PROP', { key:prop.key, ...nodeMsg });
        const box = document.createElement('div'); box.className = 'change-box';
        box.innerHTML = `<span class="arrow">↳</span><input type="text" class="change-inp" placeholder="변경해야 할 값 입력" data-k="${prop.key}">`;
        const input = box.querySelector('input');
        input.oninput = ev => { node.notes[prop.key] = ev.target.value; updateFooter(); };
        input.onclick = ev => ev.stopPropagation();
        wrap.appendChild(box);
        setTimeout(() => input.focus(), 30);
      }
      updateFooter(); updateTreeBadge(nodeIdx);
    };
    wrap.appendChild(row);

    // Child variation hint (below the row)
    if (prop.childVals?.length) {
      const hint = document.createElement('div');
      hint.className = 'prop-child-hint';
      hint.textContent = `↳ 하위: ${prop.childVals.join(', ')}`;
      wrap.appendChild(hint);
    }

    // Restore change box if already checked (e.g. after re-render from toggle)
    if (node.checked[prop.key]) {
      const box = document.createElement('div'); box.className = 'change-box';
      box.innerHTML = `<span class="arrow">↳</span><input type="text" class="change-inp" placeholder="변경해야 할 값 입력" data-k="${prop.key}" value="${esc(node.notes[prop.key]||'')}">`;
      const input = box.querySelector('input');
      input.oninput = ev => { node.notes[prop.key] = ev.target.value; updateFooter(); };
      input.onclick = ev => ev.stopPropagation();
      wrap.appendChild(box);
    }

    return wrap;
  }

  function updateFooter() {
    let cnt = 0; let allNotesOk = true;
    treeNodes.forEach(node => {
      const propKeys = Object.keys(node.checked);
      cnt += propKeys.length;
      if (node.customNoteActive && node.customNoteText.trim()) cnt++;
      if (!propKeys.every(k => node.notes[k]?.trim())) allNotesOk = false;
      if (node.customNoteActive && !node.customNoteText.trim()) allNotesOk = false;
    });
    const countEl = $('chk-count'); const btn = $('btn-jira');
    if (cnt > 0) { countEl.textContent = `${cnt}개 선택 → ${cnt}개 Jira 티켓`; countEl.style.display = ''; }
    else { countEl.style.display = 'none'; }
    btn.disabled = cnt === 0;
  }

  // ═══════════════════════════════════════════════════
  // Screenshot Capture
  // ═══════════════════════════════════════════════════
  async function captureScreenshot() {
    try {
      if (!activeTabId) return;
      const result = await chrome.runtime.sendMessage({ type:'CAPTURE_ELEMENT', payload:{ tabId:activeTabId } });
      if (!result?.dataUrl) { screenshotDataUrl = null; return; }
      const { dataUrl, bounds } = result;
      const dpr = bounds.dpr || 1;
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
      const elW = bounds.width * dpr, elH = bounds.height * dpr;
      const minPad = 120 * dpr;
      const dynPad = Math.max(minPad, Math.min(elW, elH) * 1.5);
      const pad = Math.min(dynPad, 300 * dpr);
      const sx = Math.max(0, Math.round(bounds.x*dpr - pad));
      const sy = Math.max(0, Math.round(bounds.y*dpr - pad));
      const sw = Math.min(Math.round(elW + pad*2), img.width - sx);
      const sh = Math.min(Math.round(elH + pad*2), img.height - sy);
      const maxW = 800; let fW = sw, fH = sh;
      if (sw > maxW) { fW = maxW; fH = Math.round(sh*maxW/sw); }
      const c = document.createElement('canvas'); c.width = fW; c.height = fH;
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, fW, fH);
      screenshotDataUrl = c.toDataURL('image/png');
    } catch (e) { screenshotDataUrl = null; }
  }

  // ═══════════════════════════════════════════════════
  // Jira View — SearchSelect 초기화 + 이전 값 복원
  // ═══════════════════════════════════════════════════
  function initSearchSelects() {
    if (_ssInited) return;
    _ssInited = true;

    let _projDebounce;
    ssProject = new SearchSelect($('ss-proj'), {
      placeholder: '프로젝트 검색 또는 키 입력',
      freeText: true,
      onSelect: it => onProjectChange(it.value),
      onInput: () => {
        clearTimeout(_projDebounce);
        _projDebounce = setTimeout(() => {
          const v = ssProject.getValue();
          if (v && v.length >= 2 && !ssProject.selected) onProjectChange(v);
        }, 700);
      },
    });
    // 상위 이슈: 무한 스크롤 + 실시간 검색
    let _epicDebounce;

    ssEpic = new SearchSelect($('ss-epic'), {
      placeholder: '상위 이슈 검색 (선택사항)',
      freeText: true,
      emptyMsg: '이슈키 또는 제목으로 검색',
      onInput: (q) => {
        clearTimeout(_epicDebounce);
        if (!q || q.length < 1) return;
        _epicDebounce = setTimeout(() => epicSearch(q), 150);
      },
      onLoadMore: () => epicLoadMore(),
    });
    ssType = new SearchSelect($('ss-type'), { placeholder: '이슈 유형 선택' });
    ssPriority = new SearchSelect($('ss-pri'), { placeholder: '우선순위 선택' });
    let _userDebounce;
    ssUser = new SearchSelect($('ss-user'), {
      placeholder: '담당자 검색 (선택사항)',
      onInput: (q) => {
        clearTimeout(_userDebounce);
        if (!q || q.length < 1) return;
        _userDebounce = setTimeout(() => userSearch(q), 300);
      },
    });

    // 우선순위는 enterJiraView에서 API 로드
  }

  async function loadPriorities() {
    try {
      ssPriority.setLoading(true);
      const r = await chrome.runtime.sendMessage({ type: 'JIRA_GET_PRIORITIES' });
      if (r?.success && r.priorities?.length) {
        ssPriority.setItems(r.priorities.map(p => ({ value: p.name, label: p.name })));
        // 기본값: "Medium" 또는 "보통" 또는 3번째 항목 (보통 중간)
        const medium = r.priorities.find(p => /medium|보통|중간/i.test(p.name));
        if (medium) ssPriority.setValue(medium.name);
        else if (r.priorities.length >= 3) ssPriority.setValue(r.priorities[2].name);
      } else {
        // 폴백: 영문 기본값
        ssPriority.setItems([
          { value:'Highest', label:'Highest' },
          { value:'High', label:'High' },
          { value:'Medium', label:'Medium' },
          { value:'Low', label:'Low' },
          { value:'Lowest', label:'Lowest' },
        ]);
        ssPriority.setValue('Medium');
      }
    } catch(e) {
      ssPriority.setItems([
        { value:'Highest', label:'Highest' },
        { value:'High', label:'High' },
        { value:'Medium', label:'Medium' },
        { value:'Low', label:'Low' },
        { value:'Lowest', label:'Lowest' },
      ]);
      ssPriority.setValue('Medium');
    }
  }

  async function onProjectChange(pk) {
    if (!pk) return;
    // 에픽은 lazy loading - 사용자가 검색할 때만 로드
    ssEpic.setItems([]);
    ssEpic.setValue('');
    _epicPk = pk;
    _epicNextStart = 0;
    _epicTotal = 0;
    // 이슈 유형과 사용자만 동시 로딩
    await Promise.all([loadIssueTypes(pk), loadUsers(pk)]);
  }

  async function enterJiraView() {
    initSearchSelects();
    renderPreview();
    let cnt = 0;
    treeNodes.forEach(node => {
      cnt += Object.keys(node.checked).length;
      if (node.customNoteActive && node.customNoteText.trim()) cnt++;
    });
    $('badge').textContent = cnt + '건';
    updateJiraStatus(cnt);

    // Mode toggle
    $('mode-multi').onclick = () => { jiraMode = 'multi'; updateModeUI(cnt); };
    $('mode-single').onclick = () => { jiraMode = 'single'; updateModeUI(cnt); };
    updateModeUI(cnt);

    // 프로젝트 + 우선순위 동시 로딩
    await Promise.all([loadProjects(), loadPriorities()]);

    // 이전 값 복원
    try {
      const { dqLastJira: saved } = await chrome.storage.local.get('dqLastJira');
      if (saved?.projectValue) {
        ssProject.setValue(saved.projectValue);
        await onProjectChange(saved.projectValue);
        if (saved.typeValue) ssType.setValue(saved.typeValue);
        if (saved.priorityValue) ssPriority.setValue(saved.priorityValue);
        if (saved.userValue) ssUser.setValue(saved.userValue);
        if (saved.epicValue) ssEpic.setValue(saved.epicValue);
      }
    } catch(e) { console.warn('[DQ] restore failed:', e); }
  }

  function updateModeUI(cnt) {
    $('mode-multi').className = 'mode-btn' + (jiraMode === 'multi' ? ' active' : '');
    $('mode-single').className = 'mode-btn' + (jiraMode === 'single' ? ' active' : '');
    $('single-title-row').style.display = jiraMode === 'single' ? '' : 'none';
    if (jiraMode === 'single' && !$('single-title').value) {
      // Auto-generate title from first tree node
      const firstNode = treeNodes.find(n => Object.keys(n.checked).length || (n.customNoteActive && n.customNoteText.trim()));
      $('single-title').value = firstNode ? `[PiCkSS] ${nodeComponentName(firstNode)} 수정 요청` : 'PiCkSS 수정 요청';
    }
    updateJiraStatus(cnt);
    renderPreview();
  }

  function updateJiraStatus(cnt) {
    if (!cnt) cnt = 0;
    if (jiraMode === 'single') {
      $('j-status').textContent = `${cnt}개 항목 → 1개 티켓`;
    } else {
      $('j-status').textContent = `${cnt}개 티켓 · 동일 설정 적용`;
    }
    $('j-status').className = 'j-status';
  }

  function saveJiraSettings() {
    chrome.storage.local.set({ dqLastJira: {
      projectValue: ssProject.getValue(),
      typeValue: ssType.getValue(),
      priorityValue: ssPriority.getValue(),
      userValue: ssUser.getValue(),
      epicValue: ssEpic.getValue(),
    }});
  }

  function renderPreview() {
    const el = $('tkt-preview'); el.innerHTML = '';

    if (jiraMode === 'single') {
      // Single ticket mode: show one card with table of all items
      const rows = [];
      treeNodes.forEach((node, nodeIdx) => {
        const propKeys = Object.keys(node.checked);
        const hasCustom = node.customNoteActive && node.customNoteText.trim();
        if (!propKeys.length && !hasCustom) return;
        const comp = nodeComponentName(node);
        const isAncestor = node.depth > 0;
        const isChild = node.childIdx !== undefined;
        const label = isAncestor ? '상위' : isChild ? '하위' : '선택';
        const color = isAncestor ? '#E65100' : isChild ? '#2E7D32' : '#2563EB';

        propKeys.forEach(pk => {
          const p = node.props?.find(x => x.key === pk);
          if (!p) return;
          const note = node.notes[pk] || '변경 필요';
          const tokenName = p.token || '';
          const curText = tokenName ? `${tokenName} (${p.comp||p.val})` : `${p.dk||p.key}: ${p.val}`;
          rows.push({ label, color, curText, note, propKey: pk });
        });
        if (hasCustom) {
          rows.push({ label, color, curText: '직접 입력', note: node.customNoteText.trim(), propKey: '_custom' });
        }
      });

      if (rows.length) {
        const card = document.createElement('div'); card.className = 'tkt-item tkt-single-card';
        card.style.borderLeftColor = '#3B82F6'; card.style.borderLeftWidth = '3px';
        let tableHtml = `<table class="tkt-table"><thead><tr><th></th><th>현재</th><th>변경</th></tr></thead><tbody>`;
        rows.forEach(r => {
          tableHtml += `<tr><td><span style="color:${r.color};font-size:9px;font-weight:700">${esc(r.label)}</span></td><td>${esc(r.curText)}</td><td>${esc(r.note)}</td></tr>`;
        });
        tableHtml += '</tbody></table>';
        card.innerHTML = `<div class="tkt-title" style="margin-bottom:8px">📋 ${rows.length}개 항목</div>${tableHtml}`;
        el.appendChild(card);
      }
      return;
    }

    // Multi ticket mode (existing)
    treeNodes.forEach((node, nodeIdx) => {
      const propKeys = Object.keys(node.checked);
      const hasCustom = node.customNoteActive && node.customNoteText.trim();
      if (!propKeys.length && !hasCustom) return;

      const comp = nodeComponentName(node);
      const isAncestor = node.depth > 0;
      const isChild = node.childIdx !== undefined;
      const isSelected = node.depth === 0 && !isChild;

      propKeys.forEach(pk => {
        const p = node.props?.find(x => x.key === pk);
        if (!p) return;
        const note = node.notes[pk] || '변경 필요';
        const tKey = `${nodeIdx}:${pk}`;
        const autoTitle = tktTitle(comp, pk, p, note);
        const title = titleOverrides[tKey] || autoTitle;
        const d = document.createElement('div'); d.className = 'tkt-item';
        if (isAncestor) { d.style.borderLeftColor = '#FF9800'; d.style.borderLeftWidth = '3px'; }
        else if (isChild) { d.style.borderLeftColor = '#4CAF50'; d.style.borderLeftWidth = '3px'; }
        else if (isSelected) { d.style.borderLeftColor = '#3B82F6'; d.style.borderLeftWidth = '3px'; }
        const prefix = isAncestor ? `<span class="tkt-anc-badge">상위</span> `
          : isChild ? `<span class="tkt-child-badge">하위</span> `
          : isSelected ? `<span class="tkt-sel-badge">선택</span> ` : '';
        d.innerHTML = `<div class="tkt-title-row"><div class="tkt-title">${prefix}${esc(title)}</div><button class="tkt-edit-btn" title="제목 수정">✎</button></div><div class="tkt-meta"><span class="tkt-tag">${p.dk||p.key}: ${p.val}</span><span class="tkt-tag">→ ${note}</span></div>`;
        d.dataset.tkey = tKey;
        d.style.cursor = 'pointer';
        // 박스 전체 클릭해도 편집 가능
        d.onclick = () => startTitleEdit(d, tKey, title);
        // Edit button handler (버블링 방지)
        d.querySelector('.tkt-edit-btn').onclick = (e) => {
          e.stopPropagation();
          startTitleEdit(d, tKey, title);
        };
        el.appendChild(d);
      });

      if (hasCustom) {
        const tKey = `${nodeIdx}:_custom`;
        const autoTitle = customNoteTitle(comp, node.customNoteText.trim());
        const title = titleOverrides[tKey] || autoTitle;
        const d = document.createElement('div'); d.className = 'tkt-item';
        d.style.borderLeftColor = '#8B5CF6'; d.style.borderLeftWidth = '3px';
        const prefix = isAncestor ? `<span class="tkt-anc-badge">상위</span> `
          : isChild ? `<span class="tkt-child-badge">하위</span> `
          : isSelected ? `<span class="tkt-sel-badge">선택</span> ` : '';
        d.innerHTML = `<div class="tkt-title-row"><div class="tkt-title">${prefix}✏️ ${esc(title)}</div><button class="tkt-edit-btn" title="제목 수정">✎</button></div><div class="tkt-meta"><span class="tkt-tag">직접 입력</span></div>`;
        d.dataset.tkey = tKey;
        d.style.cursor = 'pointer';
        // 박스 전체 클릭해도 편집 가능
        d.onclick = () => startTitleEdit(d, tKey, title);
        d.querySelector('.tkt-edit-btn').onclick = (e) => {
          e.stopPropagation();
          startTitleEdit(d, tKey, title);
        };
        el.appendChild(d);
      }
    });
  }

  function startTitleEdit(container, tKey, currentTitle) {
    // 이미 수정 중이면 무시
    if (container.querySelector('.tkt-title-input')) return;
    
    const titleRow = container.querySelector('.tkt-title-row');
    // 기존 prefix (상위/하위/선택 뱃지) 보존
    const prefixEl = titleRow.querySelector('.tkt-anc-badge, .tkt-child-badge, .tkt-sel-badge');
    const prefixHTML = prefixEl ? prefixEl.outerHTML + ' ' : '';
    const isCustom = tKey.endsWith(':_custom');
    
    titleRow.innerHTML = `<input class="tkt-title-input" type="text" value="${esc(currentTitle)}" data-tkey="${esc(tKey)}"><button class="tkt-save-btn">✓</button>`;
    const inp = titleRow.querySelector('.tkt-title-input');
    inp.focus(); inp.select();
    
    const finishEdit = (newTitle) => {
      // 이 항목만 업데이트 (전체 렌더링 X)
      titleRow.innerHTML = `<div class="tkt-title">${prefixHTML}${isCustom ? '✏️ ' : ''}${esc(newTitle)}</div><button class="tkt-edit-btn" title="제목 수정">✎</button>`;
      // 이벤트 다시 연결
      container.onclick = () => startTitleEdit(container, tKey, newTitle);
      titleRow.querySelector('.tkt-edit-btn').onclick = (e) => { e.stopPropagation(); startTitleEdit(container, tKey, newTitle); };
    };
    
    const save = () => {
      const v = inp.value.trim();
      if (v) {
        titleOverrides[tKey] = v;
        finishEdit(v);
      } else {
        finishEdit(currentTitle);
      }
    };
    
    const cancel = () => {
      finishEdit(titleOverrides[tKey] || currentTitle);
    };
    
    titleRow.querySelector('.tkt-save-btn').onclick = (e) => { e.stopPropagation(); save(); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel(); };
    inp.onclick = (e) => e.stopPropagation();
  }

  // ═══════════════════════════════════════════════════
  // Smart Title — 요소 경로에서 의미있는 컴포넌트명 추출
  // ═══════════════════════════════════════════════════
  function extractComponentName(path) {
    if (!path?.length) return '';

    // 마지막 요소의 클래스들에서 추출 시도
    const target = path[path.length - 1];
    const classes = target.cls || [];
    if (!classes.length) {
      // 클래스가 없으면 부모 체인 역순으로 탐색
      for (let i = path.length - 2; i >= 0; i--) {
        if (path[i].cls?.length) return parseClasses(path[i].cls);
      }
      return target.tag || '';
    }
    return parseClasses(classes);
  }

  function parseClasses(classes) {
    const candidates = classes.map(cls => {
      // 1. CSS Modules: "file-name_exportNameCSS__hash123" or "file-name_exportName__hash"
      let clean = cls.replace(/__[a-z0-9]{4,}$/i, '');

      // 2. 파일명_export 분리
      const underIdx = clean.indexOf('_');
      let name;
      if (underIdx > 0) {
        // 파일명 부분이 더 구체적일 수 있음 (widget-section-header vs widgetSectionHeaderCSS)
        const filePart = clean.substring(0, underIdx);
        const exportPart = clean.substring(underIdx + 1).replace(/CSS$/i, '');
        // 더 구체적인 것 선택 (kebab-case 파일명 vs camelCase export)
        name = filePart.includes('-') ? filePart : exportPart || filePart;
      } else {
        name = clean.replace(/CSS$/i, '');
      }

      // 3. BEM: block__element--modifier → block
      if (name.includes('__')) name = name.split('__')[0];
      if (name.includes('--')) name = name.split('--')[0];

      return name;
    }).filter(n => n && n.length > 1);

    if (!candidates.length) return '';

    // 가장 구체적인 이름 (가장 긴 것)
    const best = candidates.sort((a, b) => b.length - a.length)[0];

    // kebab-case / camelCase → 읽기 좋은 형태
    return best
      .replace(/[-_]/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
  }

  function tktTitle(comp, propKey, p, note) {
    const prop = p.dk || propKey;
    const change = note || '변경 필요';
    let title = comp ? `${comp}의 ${prop} ${change}` : `${prop} ${change}`;
    if (title.length > 250) title = title.substring(0, 247) + '…';
    return title;
  }

  function customNoteTitle(comp, text) {
    const firstLine = text.split('\n')[0].trim();
    // 일반 티켓과 동일 형식: "{컴포넌트}의 {내용}"
    let title = comp ? `${comp}의 ${firstLine}` : firstLine;
    if (title.length > 250) title = title.substring(0, 247) + '…';
    return title;
  }

  // ═══════════════════════════════════════════════════
  // Jira data loaders
  // ═══════════════════════════════════════════════════
  async function loadProjects() {
    try {
      const r = await chrome.runtime.sendMessage({ type:'JIRA_GET_PROJECTS' });
      if (r?.success) {
        ssProject.setItems(r.projects.map(p => ({ value:p.key, label:`${p.key} — ${p.name}` })));
      }
    } catch(e) {}
  }

  async function loadIssueTypes(pk) {
    try {
      ssType.setLoading(true);
      const r = await chrome.runtime.sendMessage({ type:'JIRA_GET_ISSUE_TYPES', payload:{ projectKey:pk } });
      if (r?.success && r.issueTypes?.length) {
        ssType.setItems(r.issueTypes.map(t => ({ value:t.id, label:t.name })));
      } else {
        ssType.setItems([]);
      }
    } catch(e) { ssType.setItems([]); }
  }

  async function loadUsers(pk) {
    try {
      const r = await chrome.runtime.sendMessage({ type:'JIRA_GET_USERS', payload:{ projectKey:pk } });
      if (r?.success) {
        ssUser.setItems(r.users.map(u => ({ value:u.accountId, label:u.displayName })));
      }
    } catch(e) {}
  }

  async function userSearch(q) {
    const pk = ssProject.getValue();
    if (!pk) return;
    if (!q || q.trim().length < 1) return;
    try {
      ssUser._searching = true;
      if (ssUser._isOpen) ssUser._render();
      const r = await chrome.runtime.sendMessage({
        type: 'JIRA_GET_USERS',
        payload: { projectKey: pk, query: q.trim() },
      });
      ssUser._searching = false;
      if (r?.success && r.users?.length) {
        const existing = new Set(ssUser.items.map(i => i.value));
        const newItems = r.users
          .filter(u => !existing.has(u.accountId))
          .map(u => ({ value: u.accountId, label: u.displayName }));
        if (newItems.length) ssUser.items = [...ssUser.items, ...newItems];
        const cur = ssUser.inp.value.toLowerCase();
        ssUser.filtered = cur
          ? ssUser.items.filter(i => i.label.toLowerCase().includes(cur) || i.value.toLowerCase().includes(cur))
          : ssUser.items;
        ssUser.hiIdx = ssUser.filtered.length ? 0 : -1;
      }
      if (document.activeElement === ssUser.inp) {
        ssUser._isOpen = true;
        ssUser.dd.classList.add('open');
        ssUser._positionDD();
        ssUser._render();
      }
    } catch(e) {
      ssUser._searching = false;
    }
  }

  async function loadEpics(pk) {
    _epicPk = pk;
    _epicNextStart = 0;
    _epicTotal = 0;
    try {
      ssEpic.setLoading(true);
      const r = await chrome.runtime.sendMessage({ type:'JIRA_SEARCH_EPICS', payload:{ projectKey:pk, startAt:0 } });
      if (r?.success && r.issues?.length) {
        const items = r.issues.map(i => ({
          value: i.key,
          label: i.type ? `[${i.type}] ${i.key} — ${i.summary}` : `${i.key} — ${i.summary}`,
        }));
        ssEpic.setItems(items);
        _epicTotal = r.total || 0;
        _epicNextStart = r.issues.length;
        ssEpic.setHasMore(_epicNextStart < _epicTotal);
      } else {
        ssEpic.setItems([]);
      }
    } catch(e) {
      console.error('[DQ-SP] loadEpics error:', e);
      ssEpic.setItems([]);
    }
  }

  async function epicLoadMore() {
    if (_epicNextStart >= _epicTotal || !_epicPk) {
      ssEpic.doneLoadingMore();
      return;
    }
    try {
      const r = await chrome.runtime.sendMessage({
        type:'JIRA_SEARCH_EPICS',
        payload:{ projectKey:_epicPk, startAt:_epicNextStart },
      });
      if (r?.success && r.issues?.length) {
        const items = r.issues.map(i => ({
          value: i.key,
          label: i.type ? `[${i.type}] ${i.key} — ${i.summary}` : `${i.key} — ${i.summary}`,
        }));
        _epicNextStart += r.issues.length;
        _epicTotal = r.total || _epicTotal;
        ssEpic.appendItems(items, _epicNextStart < _epicTotal);
      } else {
        ssEpic.setHasMore(false);
        ssEpic.doneLoadingMore();
      }
    } catch(e) {
      ssEpic.doneLoadingMore();
    }
  }

  async function epicSearch(q) {
    const pk = ssProject.getValue();
    if (!pk) return; // 프로젝트 미선택 시 검색 안 함
    if (!q || q.trim().length < 1) return; // 최소 1글자
    try {
      ssEpic._searching = true;
      if (ssEpic._isOpen) ssEpic._render();

      const r = await chrome.runtime.sendMessage({
        type: 'JIRA_SEARCH_ISSUES',
        payload: { projectKey: pk, query: q },
      });

      ssEpic._searching = false;

      if (!r) {
        if (ssEpic._isOpen) ssEpic._render();
        return;
      }

      if (r?.success && r.issues?.length) {
        const existing = new Set(ssEpic.items.map(i => i.value));
        const newItems = r.issues
          .filter(i => !existing.has(i.key))
          .map(i => ({
            value: i.key,
            label: i.type ? `[${i.type}] ${i.key} — ${i.summary}` : `${i.key} — ${i.summary}`,
          }));
        if (newItems.length) ssEpic.items = [...newItems, ...ssEpic.items];
        const cur = ssEpic.inp.value.toLowerCase();
        ssEpic.filtered = cur
          ? ssEpic.items.filter(i => i.label.toLowerCase().includes(cur) || i.value.toLowerCase().includes(cur))
          : ssEpic.items;
        ssEpic.hiIdx = ssEpic.filtered.length ? 0 : -1;
      }

      if (document.activeElement === ssEpic.inp) {
        ssEpic._isOpen = true;
        ssEpic.dd.classList.add('open');
        ssEpic._positionDD();
        ssEpic._render();
      }
    } catch(e) {
      ssEpic._searching = false;
      if (ssEpic._isOpen) ssEpic._render();
    }
  }

  // ═══════════════════════════════════════════════════
  // Crop helper
  // ═══════════════════════════════════════════════════
  function cropImage(dataUrl, bounds) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const dpr = bounds.dpr || 1;
        const elW = bounds.width * dpr;
        const elH = bounds.height * dpr;
        // 작은 요소일수록 패딩 크게: 최소 120px, 요소 크기의 1.5배까지
        const minPad = 120 * dpr;
        const dynPad = Math.max(minPad, Math.min(elW, elH) * 1.5);
        const pad = Math.min(dynPad, 300 * dpr); // 최대 300px

        const sx = Math.max(0, bounds.x*dpr - pad);
        const sy = Math.max(0, bounds.y*dpr - pad);
        const sw = Math.min(img.width - sx, elW + pad*2);
        const sh = Math.min(img.height - sy, elH + pad*2);
        const c = document.createElement('canvas'); c.width = sw; c.height = sh;
        c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  // ═══════════════════════════════════════════════════
  // Submit Tickets
  // ═══════════════════════════════════════════════════
  async function submitTickets() {
    const st = $('j-status');
    const btn = $('btn-submit');
    const pk = ssProject.getValue();
    if (!pk) { st.textContent = '프로젝트를 선택해주세요'; st.className = 'j-status err'; return; }
    const typeId = ssType.getValue();
    if (!typeId) { st.textContent = '이슈 유형을 선택해주세요'; st.className = 'j-status err'; return; }

    btn.disabled = true;
    st.textContent = '티켓 생성 중…'; st.className = 'j-status loading';
    saveJiraSettings();

    const pri = ssPriority.getValue();
    const userId = ssUser.getValue();
    const epicKey = ssEpic.getValue();
    const results = [];

    // Count total tickets across all nodes
    let totalCount = 0;
    treeNodes.forEach(node => {
      totalCount += Object.keys(node.checked).length;
      if (node.customNoteActive && node.customNoteText.trim()) totalCount++;
    });

    // ── Single ticket mode ──
    if (jiraMode === 'single') {
      const singleTitle = $('single-title').value.trim() || 'PiCkSS 수정 요청';
      const items = []; // { fname, curText, note, croppedDataUrl, comp, nodeIdx, propKey }
      let itemIdx = 0;

      for (let ni = 0; ni < treeNodes.length; ni++) {
        const node = treeNodes[ni];
        const propKeys = Object.keys(node.checked);
        const hasCustom = node.customNoteActive && node.customNoteText.trim();
        if (!propKeys.length && !hasCustom) continue;
        const comp = nodeComponentName(node);

        for (const propKey of propKeys) {
          const p = node.props?.find(x => x.key === propKey);
          if (!p) continue;
          itemIdx++;
          st.textContent = `캡처 중… (${itemIdx}/${totalCount})`;
          const note = node.notes[propKey] || '변경 필요';
          const fname = `dq-${itemIdx}-${propKey.replace(/[^a-zA-Z0-9-]/g,'_')}.png`;

          let croppedDataUrl = null;
          for (let retry = 0; retry < 2; retry++) {
            try {
              const capPayload = node.childIdx !== undefined
                ? { tabId:activeTabId, propKey, childIdx: node.childIdx }
                : { tabId:activeTabId, propKey, depth: node.depth };
              const capRes = await chrome.runtime.sendMessage({ type:'CAPTURE_ELEMENT', payload: capPayload });
              if (capRes?.dataUrl && capRes?.bounds) {
                croppedDataUrl = await cropImage(capRes.dataUrl, capRes.bounds);
                if (croppedDataUrl) break;
              }
            } catch(e) {}
            if (retry === 0) await new Promise(r => setTimeout(r, 500)); // retry after delay
          }

          const tokenName = p.token || '';
          const curText = tokenName ? `${tokenName} (${p.comp || p.val})` : `${p.dk || propKey}: ${p.val} (${p.comp || p.val})`;
          items.push({ fname, curText, note, croppedDataUrl });
        }

        if (hasCustom) {
          itemIdx++;
          st.textContent = `캡처 중… (${itemIdx}/${totalCount})`;
          const fname = `dq-${itemIdx}-custom.png`;
          let croppedDataUrl = null;
          for (let retry = 0; retry < 2; retry++) {
            try {
              const capPayload = node.childIdx !== undefined
                ? { tabId:activeTabId, childIdx: node.childIdx }
                : { tabId:activeTabId, depth: node.depth };
              const capRes = await chrome.runtime.sendMessage({ type:'CAPTURE_ELEMENT', payload: capPayload });
              if (capRes?.dataUrl && capRes?.bounds) {
                croppedDataUrl = await cropImage(capRes.dataUrl, capRes.bounds);
                if (croppedDataUrl) break;
              }
            } catch(e) {}
            if (retry === 0) await new Promise(r => setTimeout(r, 500));
          }
          items.push({ fname, curText: null, note: node.customNoteText.trim(), croppedDataUrl, isCustom: true });
        }
      }

      // Build description table
      let desc = `||현재||변경||\n`;
      items.forEach(it => {
        const noteLines = it.note.replace(/\n/g, '\\\\ ');
        if (it.isCustom) {
          // 직접 입력: 이미지만, "직접 입력" 텍스트 없이
          if (it.croppedDataUrl) {
            desc += `|!${it.fname}|width=400!|${noteLines}|\n`;
          } else {
            desc += `| |${noteLines}|\n`;
          }
        } else if (it.croppedDataUrl) {
          desc += `|!${it.fname}|width=400!\\\\ ${it.curText}|${noteLines}|\n`;
        } else {
          desc += `|${it.curText}|${noteLines}|\n`;
        }
      });

      st.textContent = '이슈 생성 중…';
      try {
        const payload = {
          summary: singleTitle, description: desc, projectKey: pk,
          issueTypeId: typeId, issueTypeName: ssType.getLabel(),
          priority: pri || null, assigneeId: userId || null, parentKey: epicKey || null,
        };
        const r = await chrome.runtime.sendMessage({ type:'JIRA_API', payload });
        if (r?.success) {
          // Attach all images
          const images = items.filter(it => it.croppedDataUrl);
          for (let i = 0; i < images.length; i++) {
            st.textContent = `이미지 첨부 중… (${i+1}/${images.length})`;
            await chrome.runtime.sendMessage({ type:'JIRA_ATTACH', payload:{ issueKey:r.key, imageDataUrl:images[i].croppedDataUrl, filename:images[i].fname } });
          }
        }
        btn.disabled = false;
        renderDone([{ propKey:'_bulk', title: singleTitle, p:null, note:`${items.length}개 항목`, r }]);
        show('v-done');
      } catch(e) {
        btn.disabled = false;
        renderDone([{ propKey:'_bulk', title: singleTitle, p:null, note:`${items.length}개 항목`, r:{ success:false, error:e.message } }]);
        show('v-done');
      }
      return;
    }

    // ── Multi ticket mode (existing) ──

    let ticketIdx = 0;

    for (let ni = 0; ni < treeNodes.length; ni++) {
      const node = treeNodes[ni];
      const propKeys = Object.keys(node.checked);
      const hasCustom = node.customNoteActive && node.customNoteText.trim();
      if (!propKeys.length && !hasCustom) continue;

      const comp = nodeComponentName(node);

      for (const propKey of propKeys) {
        const p = node.props?.find(x => x.key === propKey);
        if (!p) continue;
        ticketIdx++;

        const note = node.notes[propKey] || '변경 필요';
        const tKey = `${ni}:${propKey}`;
        const title = titleOverrides[tKey] || tktTitle(comp, propKey, p, note);
        const fname = `dq-${propKey.replace(/[^a-zA-Z0-9-]/g,'_')}.png`;

        // Capture — 각 노드의 depth/childIdx 기준으로 해당 요소 캡처
        st.textContent = `캡처 중… (${ticketIdx}/${totalCount})`;
        let croppedDataUrl = null;
        try {
          const capPayload = node.childIdx !== undefined
            ? { tabId:activeTabId, propKey, childIdx: node.childIdx }
            : { tabId:activeTabId, propKey, depth: node.depth };
          const capRes = await chrome.runtime.sendMessage({
            type:'CAPTURE_ELEMENT',
            payload: capPayload
          });
          if (capRes?.dataUrl && capRes?.bounds) croppedDataUrl = await cropImage(capRes.dataUrl, capRes.bounds);
        } catch(e) {}

        const tokenName = p.token || '';
        const curText = tokenName
          ? `${tokenName} (${p.comp || p.val})`
          : `${p.dk || propKey}: ${p.val} (${p.comp || p.val})`;

        let desc;
        if (croppedDataUrl) {
          desc = `||현재||변경||\n|!${fname}|width=400!\\\\ ${curText}|${note}|`;
        } else {
          desc = `||현재||변경||\n|${curText}|${note}|`;
        }

        st.textContent = `이슈 생성 중… (${ticketIdx}/${totalCount})`;
        try {
          const payload = {
            summary: title, description: desc, projectKey: pk,
            issueTypeId: typeId, issueTypeName: ssType.getLabel(),
            priority: pri || null,
            assigneeId: userId || null,
            parentKey: epicKey || null,
          };
          const r = await chrome.runtime.sendMessage({ type:'JIRA_API', payload });
          if (r?.success && croppedDataUrl) {
            st.textContent = `이미지 첨부 중… (${ticketIdx}/${totalCount})`;
            await chrome.runtime.sendMessage({ type:'JIRA_ATTACH', payload:{ issueKey:r.key, imageDataUrl:croppedDataUrl, filename:fname } });
          }
          results.push({ propKey, title, p, note, r });
        } catch(e) {
          results.push({ propKey, title, p, note, r:{ success:false, error:e.message } });
        }
      }

      // Custom note ticket
      if (hasCustom) {
        ticketIdx++;
        const tKeyCustom = `${ni}:_custom`;
        const title = titleOverrides[tKeyCustom] || customNoteTitle(comp, node.customNoteText.trim());
        const fname = 'dq-custom-note.png';

        st.textContent = `직접 입력 캡처 중… (${ticketIdx}/${totalCount})`;
        let croppedDataUrl = null;
        try {
          const capPayload = node.childIdx !== undefined
            ? { tabId:activeTabId, childIdx: node.childIdx }
            : { tabId:activeTabId, depth: node.depth };
          const capRes = await chrome.runtime.sendMessage({
            type:'CAPTURE_ELEMENT',
            payload: capPayload
          });
          if (capRes?.dataUrl && capRes?.bounds) croppedDataUrl = await cropImage(capRes.dataUrl, capRes.bounds);
        } catch(e) {}

        const noteLines = node.customNoteText.trim().replace(/\n/g, '\\\\ ');
        let desc;
        if (croppedDataUrl) {
          desc = `||현재||변경||\n|!${fname}|width=400!|${noteLines}|`;
        } else {
          desc = `||현재||변경||\n| |${noteLines}|`;
        }

        st.textContent = `직접 입력 이슈 생성 중… (${ticketIdx}/${totalCount})`;
        try {
          const payload = {
            summary: title, description: desc, projectKey: pk,
            issueTypeId: typeId, issueTypeName: ssType.getLabel(),
            priority: pri || null,
            assigneeId: userId || null,
            parentKey: epicKey || null,
          };
          const r = await chrome.runtime.sendMessage({ type:'JIRA_API', payload });
          if (r?.success && croppedDataUrl) {
            st.textContent = `직접 입력 이미지 첨부 중… (${ticketIdx}/${totalCount})`;
            await chrome.runtime.sendMessage({ type:'JIRA_ATTACH', payload:{ issueKey:r.key, imageDataUrl:croppedDataUrl, filename:fname } });
          }
          results.push({ propKey:'_custom', title, p:null, note:node.customNoteText.trim(), r });
        } catch(e) {
          results.push({ propKey:'_custom', title, p:null, note:node.customNoteText.trim(), r:{ success:false, error:e.message } });
        }
      }
    }

    btn.disabled = false;
    renderDone(results);
    show('v-done');
  }

  function renderDone(results) {
    const ok = results.filter(r => r.r?.success).length;
    let h = `<div class="done-hdr"><h2>${ok > 0 ? '✅ 완료' : '⚠️ 결과'}</h2><p>${results.length}건 중 ${ok}건 성공</p></div>`;
    results.forEach(r => {
      const s = r.r?.success;
      const warn = r.r?.warn ? `<div class="done-warn">⚠ ${esc(r.r.warn)}</div>` : '';
      h += `<div class="done-tkt"><div class="done-title">${esc(r.title)}</div>${s ? `<a class="done-key" href="${r.r.url}" target="_blank">${r.r.key}</a>` : ''}${warn}<div class="done-st ${s?'ok':'fail'}">${s ? '✓ 생성됨' : '✗ '+(r.r?.error||'오류')}</div></div>`;
    });
    $('done-body').innerHTML = h;
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }

  // 패널 닫힐 때 인스펙션 해제 (safety net)
  window.addEventListener('beforeunload', () => {
    if (activeTabId) {
      toContent('DEACTIVATE');
    }
  });

  init();
})();
