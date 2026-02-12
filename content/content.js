/**
 * Design QA Tool - Content Script (v6)
 *
 * 핵심 수정:
 * 1. PING → 'PONG' 응답 (Background가 생존 확인)
 * 2. 모든 chrome.runtime 호출을 try/catch로 감싸기
 * 3. "Extension context invalidated" 감지 → 자동 정리 + 플래그 삭제
 *    → Background가 다음 주입 시 깨끗한 상태에서 시작
 */

(function () {
  'use strict';

  // 중복 주입 방지
  if (window.__dqInjected) return;
  window.__dqInjected = true;

  const LOG = (...a) => console.log('%c[DQ]', 'color:#3B82F6;font-weight:bold', ...a);

  // =====================================================
  // State
  // =====================================================
  let active = false;
  let selEl = null;
  let path = [];
  let hoveredEl = null;
  let hovState = null;       // { key, depth, childIdx }
  const chkMap = new Map();  // ovKey → { key, depth, childIdx }
  function ovKey(d, k, ci) { return ci !== undefined ? `c${ci}:${k}` : `d${d}:${k}`; }
  function getAncestorAt(depth) {
    if (!selEl) return null;
    if (depth === 0) return selEl;
    let el = selEl;
    for (let i = 0; i < depth; i++) {
      el = el?.parentElement;
      if (!el || el === document.body || el === document.documentElement) return null;
    }
    return el;
  }
  function getChildAt(childIdx) {
    if (!selEl || childIdx === undefined || childIdx < 0) return null;
    const kids = visKids(selEl);
    return kids[childIdx] || null;
  }
  // Resolve any tree node to its DOM element: { depth, childIdx }
  function resolveNode(data) {
    if (!selEl) return null;
    const { depth, childIdx } = data || {};
    if (childIdx !== undefined && childIdx >= 0) return getChildAt(childIdx);
    if (depth === undefined || depth === 0) return selEl;
    if (depth > 0) return getAncestorAt(depth);
    return null;
  }
  let root = null;
  let dead = false;
  let _fetchedSheets = {};  // cross-origin stylesheet text cache
  let _fetchDone = false;

  // =====================================================
  // Safe chrome.runtime wrapper
  // =====================================================
  function emit(action, data) {
    if (dead) return;
    try {
      chrome.runtime.sendMessage({ type: 'DQ_RESULT', action, data })
        .catch(onContextDead);
    } catch (e) {
      onContextDead(e);
    }
  }

  function onContextDead(err) {
    const msg = err?.message || String(err);
    if (msg.includes('Extension context invalidated') || msg.includes('Receiving end does not exist')) {
      LOG('⚠ context dead → 자동 정리');
      dead = true;
      selfDestruct();
    }
  }

  function selfDestruct() {
    // 모든 이벤트 리스너 제거
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    document.documentElement.removeEventListener('mouseleave', onLeave);
    // 커서 복원
    document.documentElement.style.removeProperty('cursor');
    // 오버레이 제거
    if (root) { root.remove(); root = null; }
    // 플래그 삭제 → Background가 재주입 가능
    delete window.__dqInjected;
    LOG('정리 완료 (재주입 대기)');
  }

  // =====================================================
  // Colors
  // =====================================================
  const COL = {
    padding:    { bg: 'rgba(76,175,80,0.35)',   ln: '#4CAF50' },
    margin:     { bg: 'rgba(255,152,0,0.35)',   ln: '#FF9800' },
    border:     { bg: 'rgba(255,235,59,0.4)',   ln: '#CDBD25' },
    layout:     { bg: 'rgba(33,150,243,0.2)',   ln: '#2196F3' },
    spacing:    { bg: 'rgba(156,39,176,0.3)',   ln: '#9C27B0' },
    background: { bg: 'rgba(100,181,246,0.25)', ln: '#42A5F5' },
    shadow:     { bg: 'rgba(96,125,139,0.25)',  ln: '#607D8B' },
    size:       { bg: 'rgba(0,188,212,0.25)',   ln: '#00BCD4' },
    typography: { bg: 'rgba(233,30,99,0.25)',   ln: '#E91E63' },
    color:      { bg: 'rgba(244,67,54,0.25)',   ln: '#F44336' },
  };

  function catOf(p) {
    if (p.startsWith('padding')) return 'padding';
    if (p.startsWith('margin')) return 'margin';
    if (p.includes('border') && (p.includes('width') || p.includes('radius') || p === 'border')) return 'border';
    if (['display','position','flex-direction','justify-content','align-items','flex-wrap'].includes(p)) return 'layout';
    if (['gap','row-gap','column-gap'].includes(p)) return 'spacing';
    if (p === 'background-color') return 'background';
    if (['box-shadow','opacity'].includes(p)) return 'shadow';
    if (['width','height'].includes(p)) return 'size';
    if (['font-size','font-weight','font-family','line-height','letter-spacing','color','text-align'].includes(p)) return 'typography';
    return 'layout';
  }

  // rgb(r,g,b) → #rrggbb, rgba with alpha<1 stays as-is
  function toHex(v) {
    if (!v || typeof v !== 'string') return v;
    const m3 = v.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
    if (m3) return '#' + [m3[1],m3[2],m3[3]].map(x => (+x).toString(16).padStart(2,'0')).join('');
    const m4 = v.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*1\.?0*\s*\)$/);
    if (m4) return '#' + [m4[1],m4[2],m4[3]].map(x => (+x).toString(16).padStart(2,'0')).join('');
    return v;
  }

  // =====================================================
  // CSS Props & Defaults
  // =====================================================
  const PROPS = [
    'display','position','flex-direction','justify-content','align-items','flex-wrap',
    'row-gap','column-gap','width','height',
    'padding-top','padding-right','padding-bottom','padding-left',
    'margin-top','margin-right','margin-bottom','margin-left',
    'border-top-width','border-right-width','border-bottom-width','border-left-width',
    'border-top-left-radius','border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius',
    'font-size','font-weight','font-family','line-height','letter-spacing','color','text-align',
    'background-color','box-shadow','opacity','overflow',
  ];
  const DEFS = {
    display:'block', position:'static', 'flex-direction':'row',
    'justify-content':'normal', 'align-items':'normal', 'flex-wrap':'nowrap',
    gap:'normal', 'row-gap':'normal', 'column-gap':'normal', width:'auto', height:'auto',
    'padding-top':'0px','padding-right':'0px','padding-bottom':'0px','padding-left':'0px',
    'margin-top':'0px','margin-right':'0px','margin-bottom':'0px','margin-left':'0px',
    'border-top-width':'0px','border-right-width':'0px','border-bottom-width':'0px','border-left-width':'0px',
    'border-top-left-radius':'0px','border-top-right-radius':'0px',
    'border-bottom-right-radius':'0px','border-bottom-left-radius':'0px',
    'font-weight':'400','letter-spacing':'normal','text-align':'start',
    'background-color':'rgba(0, 0, 0, 0)','box-shadow':'none', opacity:'1', overflow:'visible',
  };

  // =====================================================
  // Style helper — all !important
  // =====================================================
  function I(obj) {
    return Object.entries(obj).map(([k,v]) => `${k}:${v}!important`).join(';');
  }

  // =====================================================
  // Boot
  // =====================================================
  function boot() {
    LOG('content script v6 로드됨');
    ensureRoot();

    // 메시지 리스너
    try {
      chrome.runtime.onMessage.addListener(onMsg);
    } catch (e) {
      LOG('리스너 등록 실패:', e.message);
      dead = true;
      return;
    }
  }

  function ensureRoot() {
    if (root && document.contains(root)) return;
    // 이전 잔여물 제거
    const old = document.getElementById('dq-host');
    if (old) old.remove();

    const h = document.createElement('div');
    h.id = 'dq-host';
    h.setAttribute('style', I({
      position:'fixed', top:'0', left:'0', width:'0', height:'0',
      'z-index':'2147483646', overflow:'visible', 'pointer-events':'none',
    }));
    (document.body || document.documentElement).appendChild(h);
    root = h;
  }

  // =====================================================
  // Message handler
  // =====================================================
  function onMsg(msg, sender, sendResponse) {
    if (msg.type !== 'DQ_CMD') return;

    // PING → 즉시 응답 (동기)
    if (msg.action === 'PING') {
      sendResponse('PONG');
      return;  // return nothing (not true) → 동기 응답
    }

    // GET_BOUNDS → 선택된 요소, 조상, 또는 자식 요소의 위치 반환
    if (msg.action === 'GET_BOUNDS') {
      if (selEl) {
        const targetEl = resolveNode(msg.data) || selEl;
        const r = targetEl.getBoundingClientRect();
        // iframe이면 프레임 offset 포함
        let offX = 0, offY = 0;
        if (window !== window.top) {
          try {
            const f = window.frameElement;
            if (f) { const fr = f.getBoundingClientRect(); offX = fr.x; offY = fr.y; }
          } catch(e) {}
        }
        sendResponse({ x: r.x + offX, y: r.y + offY, width: r.width, height: r.height, dpr: devicePixelRatio });
      }
      // selEl이 없으면 응답하지 않음 → 다른 프레임이 응답 가능
      return;
    }

    if (msg.action === 'READ_ANCESTOR_CSS') {
      // Only respond from the frame that has the selected element
      if (!selEl) return; // let other frame respond
      try {
        const depth = msg.data?.depth || 1;
        const anc = getAncestorAt(depth);
        if (anc) {
          sendResponse({ success: true, props: readCSS(anc) });
        } else {
          sendResponse({ success: false, error: 'ancestor not found' });
        }
      } catch(e) {
        LOG('READ_ANCESTOR_CSS error:', e.message);
        sendResponse({ success: false, error: e.message });
      }
      return;
    }

    if (msg.action === 'READ_CHILD_CSS') {
      // Only respond from the frame that has the selected element
      if (!selEl) return; // let other frame respond
      try {
        const childIdx = msg.data?.childIdx;
        const child = getChildAt(childIdx);
        if (child) {
          sendResponse({ success: true, props: readCSS(child) });
        } else {
          sendResponse({ success: false, error: 'child not found' });
        }
      } catch(e) {
        LOG('READ_CHILD_CSS error:', e.message);
        sendResponse({ success: false, error: e.message });
      }
      return;
    }

    LOG('← cmd:', msg.action);
    switch (msg.action) {
      case 'ACTIVATE':     activate(); break;
      case 'DEACTIVATE':   deactivate(); break;
      case 'HOVER_PROP':   onHoverProp(msg.data?.key, msg.data?.depth || 0, msg.data?.childIdx); break;
      case 'CHECK_PROP':   onCheckProp(msg.data?.key, msg.data?.depth || 0, true, msg.data?.childIdx); break;
      case 'UNCHECK_PROP': onCheckProp(msg.data?.key, msg.data?.depth || 0, false, msg.data?.childIdx); break;
      case 'CLEAR_ALL':    clearAllOv(); chkMap.clear(); rmId('dq-node-hov'); root?.querySelectorAll('[data-dq-cfocus]').forEach(e => { if(e._cl) e._cl(); e.remove(); }); break;
      case 'HOVER_NODE': {
        // 트리 노드 헤더 hover → 해당 요소 영역 아웃라인 표시
        rmId('dq-node-hov');
        const nodeData = msg.data || {};
        const hoverEl = resolveNode(nodeData);
        if (hoverEl) {
          ensureRoot();
          const r = hoverEl.getBoundingClientRect();
          const isChild = nodeData.childIdx !== undefined;
          const d = document.createElement('div');
          d.id = 'dq-node-hov';
          d.setAttribute('style', I({
            position:'fixed', left:r.left+'px', top:r.top+'px',
            width:r.width+'px', height:r.height+'px',
            border: isChild ? '2px dashed #4CAF50' : '2px dashed #FF9800',
            background: isChild ? 'rgba(76,175,80,0.06)' : 'rgba(255,152,0,0.06)',
            'border-radius':'4px', 'pointer-events':'none',
            'z-index':'2147483645', 'box-sizing':'border-box',
            margin:'0', padding:'0', transition:'all 0.15s ease'
          }));
          root.appendChild(d);
        }
        break;
      }
      case 'FOCUS_NODE': {
        // 직접 입력 체크 → 해당 노드에 영구 포커스 테두리 표시
        const nd = msg.data || {};
        const focusEl = resolveNode(nd);
        // 고유 ID: depth 또는 childIdx 기반
        const focusId = nd.childIdx !== undefined ? `dq-cfocus-c${nd.childIdx}` : `dq-cfocus-d${nd.depth||0}`;
        rmId(focusId);
        if (focusEl) {
          ensureRoot();
          const r = focusEl.getBoundingClientRect();
          const isChild = nd.childIdx !== undefined;
          const isAncestor = nd.depth > 0;
          const color = isChild ? '#4CAF50' : isAncestor ? '#FF9800' : '#3B82F6';
          const bg = isChild ? 'rgba(76,175,80,0.06)' : isAncestor ? 'rgba(255,152,0,0.06)' : 'rgba(59,130,246,0.06)';
          const d = document.createElement('div');
          d.id = focusId;
          d.setAttribute('data-dq-cfocus', '1');
          d.setAttribute('style', I({
            position:'fixed', left:(r.left-2)+'px', top:(r.top-2)+'px',
            width:(r.width+4)+'px', height:(r.height+4)+'px',
            border: `2px solid ${color}`, background: bg,
            'border-radius':'4px', 'pointer-events':'none',
            'z-index':'2147483644', 'box-sizing':'border-box',
            margin:'0', padding:'0',
          }));
          // 스크롤 추적
          const upd = () => {
            const el2 = resolveNode(nd);
            if (!el2) return;
            const nr = el2.getBoundingClientRect();
            d.style.setProperty('left',(nr.left-2)+'px','important');
            d.style.setProperty('top',(nr.top-2)+'px','important');
            d.style.setProperty('width',(nr.width+4)+'px','important');
            d.style.setProperty('height',(nr.height+4)+'px','important');
          };
          window.addEventListener('scroll', upd, {passive:true});
          d._cl = () => window.removeEventListener('scroll', upd);
          root.appendChild(d);
        }
        break;
      }
      case 'UNFOCUS_NODE': {
        const und = msg.data || {};
        const unfocusId = und.childIdx !== undefined ? `dq-cfocus-c${und.childIdx}` : `dq-cfocus-d${und.depth||0}`;
        rmId(unfocusId);
        break;
      }
      case 'GO_PARENT':    goParent(); break;
      case 'HIGHLIGHT_FOR_CAPTURE':
        // 캡처 전: 선택 테두리 + 모든 체크 오버레이 숨기고 → 해당 속성만 표시
        if (msg.data?.key && selEl) {
          const capEl = resolveNode(msg.data);
          if (capEl) {
            // 1. 선택 테두리(#dq-sel) 숨기기
            const selBox = root?.querySelector('#dq-sel');
            if (selBox) selBox.style.setProperty('display', 'none', 'important');
            // 노드 hover 오버레이도 숨기기
            const nodeHov = root?.querySelector('#dq-node-hov');
            if (nodeHov) nodeHov.style.setProperty('display', 'none', 'important');
            // 직접 입력 포커스 숨기기
            root?.querySelectorAll('[data-dq-cfocus]').forEach(e => e.style.setProperty('display', 'none', 'important'));
            // 2. 모든 속성 오버레이 숨기기
            root?.querySelectorAll('[data-dq-ov]').forEach(e => e.style.setProperty('display', 'none', 'important'));
            // 3. 해당 속성만 새로 그리기 (대상 요소 기준)
            drawPropOv(msg.data.key, 1, capEl);
          }
        }
        break;
      case 'HIDE_FOR_CAPTURE':
        // 캡처 전: 체크 오버레이 숨기고, 대상 요소에 노드 타입별 컬러 테두리 표시
        {
          const hideTarget = resolveNode(msg.data) || selEl;
          // 노드 hover 오버레이 숨기기
          const nodeHov = root?.querySelector('#dq-node-hov');
          if (nodeHov) nodeHov.style.setProperty('display', 'none', 'important');
          // 체크 오버레이 숨기기
          root?.querySelectorAll('[data-dq-ov]').forEach(e => e.style.setProperty('display', 'none', 'important'));
          // 직접 입력 포커스 숨기기
          root?.querySelectorAll('[data-dq-cfocus]').forEach(e => e.style.setProperty('display', 'none', 'important'));
          // 노드 타입별 컬러 결정
          const d = msg.data || {};
          const isAncestor = d.depth > 0;
          const isChild = d.childIdx !== undefined && d.childIdx >= 0;
          const capColor = isAncestor ? '#FF9800' : isChild ? '#4CAF50' : '#3B82F6';
          const capBg = isAncestor ? 'rgba(255,152,0,0.06)' : isChild ? 'rgba(76,175,80,0.06)' : 'rgba(59,130,246,0.06)';
          // 항상 #dq-sel 숨기고 대상 요소에 임시 컬러 테두리 그리기
          const selBox = root?.querySelector('#dq-sel');
          if (selBox) selBox.style.setProperty('display', 'none', 'important');
          rmId('dq-cap-sel');
          if (hideTarget) {
            const tr = hideTarget.getBoundingClientRect();
            const capSel = mk({
              position:'fixed',
              left:(tr.left-2)+'px', top:(tr.top-2)+'px',
              width:(tr.width+4)+'px', height:(tr.height+4)+'px',
              border:`2px solid ${capColor}`, 'border-radius':'3px',
              background:capBg, 'z-index':'2147483647',
            });
            capSel.id = 'dq-cap-sel';
            root.appendChild(capSel);
          }
        }
        break;
      case 'RESTORE_AFTER_CAPTURE':
        // 캡처 후: 선택 테두리 + 모든 체크 오버레이 복원
        {
          // 1. 선택 테두리 복원
          const selBox = root?.querySelector('#dq-sel');
          if (selBox) selBox.style.removeProperty('display');
          // 노드 hover 복원
          const nodeHov = root?.querySelector('#dq-node-hov');
          if (nodeHov) nodeHov.style.removeProperty('display');
          // 직접 입력 포커스 복원
          root?.querySelectorAll('[data-dq-cfocus]').forEach(e => e.style.removeProperty('display'));
          // 2. 임시 캡처용 테두리 제거
          rmId('dq-cap-sel');
          // 3. 임시로 그렸던 캡처용 오버레이 포함 전부 제거
          root?.querySelectorAll('[data-dq-ov]').forEach(e => e.remove());
          // 4. 체크된 속성 오버레이 다시 그리기
          redrawActiveOv();
        }
        break;
    }
  }

  // =====================================================
  // Activate / Deactivate
  // =====================================================
  function activate() {
    if (active) return;
    active = true;
    _revCache = null; // clear token cache
    _revCacheEl = null;
    _styleTagCache = null; // clear style tag cache
    _fetchedSheets = {};
    _fetchDone = false;
    ensureRoot();

    // window 레벨 capture — document보다 먼저 실행되어 웹앱의 이벤트 가로채기 방지
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
    document.documentElement.addEventListener('mouseleave', onLeave);
    document.documentElement.style.setProperty('cursor', 'crosshair', 'important');

    // Pre-fetch cross-origin stylesheets for token extraction
    fetchCrossOriginSheets();

    emit('ACTIVATED');
    LOG('인스펙션 활성화', window === window.top ? '(top)' : '(iframe)');
  }

  function deactivate() {
    active = false;
    selEl = null; path = []; hoveredEl = null; hovState = null; chkMap.clear();

    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    document.documentElement.removeEventListener('mouseleave', onLeave);
    document.documentElement.style.removeProperty('cursor');

    clearRoot();
    emit('DEACTIVATED');
  }

  function clearRoot() { if (root) root.innerHTML = ''; }

  // =====================================================
  // DOM Events
  // =====================================================
  function onMove(e) {
    if (!active || dead) return;
    const el = elAt(e.clientX, e.clientY, e);
    if (!el || el === hoveredEl || isOwn(el)) return;
    hoveredEl = el;
    showHover(el);
  }

  function onDown(e) {
    if (!active || dead) return;
    const el = elAt(e.clientX, e.clientY, e);
    if (!el || isOwn(el)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  }

  function onClick(e) {
    if (!active || dead) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();

    const el = elAt(e.clientX, e.clientY, e);
    if (!el || isOwn(el)) return;
    LOG('click:', el.tagName);

    if (selEl && selEl !== el && selEl.contains(el)) drillDown(el);
    else selectEl(el);
  }

  function onKey(e) {
    if (!active || dead) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      path.length > 1 ? goParent() : deactivate();
    }
  }

  function onLeave() {
    // 커서가 페이지 밖으로 나가면 호버만 제거, 선택은 유지
    hoveredEl = null;
    rmId('dq-hover');
    rmAttr('data-dq-hov-m');
  }

  // =====================================================
  // Hover highlight (DevTools style)
  // =====================================================
  function showHover(el) {
    rmId('dq-hover');
    rmAttr('data-dq-hov-m');

    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);

    // Main box
    const box = mk({
      position:'fixed', left:r.left+'px', top:r.top+'px',
      width:r.width+'px', height:r.height+'px',
      background:'rgba(59,130,246,0.12)', border:'2px solid #3B82F6',
      'border-radius':'2px', 'z-index':'2147483647',
      transition:'all 0.05s ease-out',
    });
    box.id = 'dq-hover';

    // Tag label (top-left)
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0,1) : [];
    const tn = el.tagName.toLowerCase() + (cls.length ? '.'+cls[0] : '');
    const tag = mkLbl(tn.length > 40 ? tn.slice(0,37)+'…' : tn, '#3B82F6', '#fff');
    tag.setAttribute('style', tag.getAttribute('style') + ';position:absolute!important;bottom:100%!important;left:-2px!important;border-radius:3px 3px 0 0!important;');
    box.appendChild(tag);

    // Size label (bottom-right)
    const sz = mkLbl(`${Math.round(r.width)} × ${Math.round(r.height)}`, '#3B82F6', '#fff');
    sz.setAttribute('style', sz.getAttribute('style') + ';position:absolute!important;top:100%!important;right:-2px!important;border-radius:0 0 3px 3px!important;font-weight:500!important;');
    box.appendChild(sz);

    // Padding (green inside)
    const pT=px(cs.paddingTop), pR=px(cs.paddingRight), pB=px(cs.paddingBottom), pL=px(cs.paddingLeft);
    if (pT>0) mk({position:'absolute',top:'0',left:'0',right:'0',height:pT+'px',background:'rgba(76,175,80,0.25)'}, box);
    if (pR>0) mk({position:'absolute',top:'0',right:'0',bottom:'0',width:pR+'px',background:'rgba(76,175,80,0.25)'}, box);
    if (pB>0) mk({position:'absolute',bottom:'0',left:'0',right:'0',height:pB+'px',background:'rgba(76,175,80,0.25)'}, box);
    if (pL>0) mk({position:'absolute',top:'0',left:'0',bottom:'0',width:pL+'px',background:'rgba(76,175,80,0.25)'}, box);

    // Margin (orange outside)
    const mT=px(cs.marginTop), mR=px(cs.marginRight), mB=px(cs.marginBottom), mL=px(cs.marginLeft);
    if (mT>0) mkM({position:'fixed',left:r.left+'px',top:(r.top-mT)+'px',width:r.width+'px',height:mT+'px',background:'rgba(255,152,0,0.25)','z-index':'2147483646'});
    if (mR>0) mkM({position:'fixed',left:r.right+'px',top:r.top+'px',width:mR+'px',height:r.height+'px',background:'rgba(255,152,0,0.25)','z-index':'2147483646'});
    if (mB>0) mkM({position:'fixed',left:r.left+'px',top:r.bottom+'px',width:r.width+'px',height:mB+'px',background:'rgba(255,152,0,0.25)','z-index':'2147483646'});
    if (mL>0) mkM({position:'fixed',left:(r.left-mL)+'px',top:r.top+'px',width:mL+'px',height:r.height+'px',background:'rgba(255,152,0,0.25)','z-index':'2147483646'});

    // Gap (purple between flex/grid children)
    const disp = cs.display || '';
    if (disp.includes('flex') || disp.includes('grid')) {
      const kids = flexItemRects(el);
      if (kids.length >= 2) {
        const isCol = (cs.flexDirection || 'row').includes('column');
        const isWrap = cs.flexWrap && cs.flexWrap !== 'nowrap';
        const gapBg = 'rgba(156,39,176,0.20)';

        if (disp.includes('grid') || isWrap) {
          // Row gaps & column gaps for grid/wrap
          const tol = 2;
          const rows = [];
          for (const kr of kids) {
            let placed = false;
            for (const row of rows) { if (Math.abs(kr.top - row[0].top) < tol) { row.push(kr); placed = true; break; } }
            if (!placed) rows.push([kr]);
          }
          // Column gaps within rows
          for (const row of rows) {
            row.sort((a, b) => a.left - b.left);
            for (let i = 0; i < row.length - 1; i++) {
              const g = row[i+1].left - row[i].right;
              if (g > 0.5) mkM({position:'fixed',left:row[i].right+'px',top:row[i].top+'px',width:g+'px',height:Math.max(row[i].height,row[i+1].height)+'px',background:gapBg,'z-index':'2147483646'});
            }
          }
          // Row gaps between rows
          if (rows.length >= 2) {
            for (let i = 0; i < rows.length - 1; i++) {
              const rowBot = Math.max(...rows[i].map(k => k.bottom));
              const nextTop = Math.min(...rows[i+1].map(k => k.top));
              const g = nextTop - rowBot;
              if (g > 0.5) mkM({position:'fixed',left:r.left+'px',top:rowBot+'px',width:r.width+'px',height:g+'px',background:gapBg,'z-index':'2147483646'});
            }
          }
        } else {
          // Simple flex (no wrap)
          if (isCol) {
            kids.sort((a, b) => a.top - b.top);
            for (let i = 0; i < kids.length - 1; i++) {
              const g = kids[i+1].top - kids[i].bottom;
              if (g > 0.5) mkM({position:'fixed',left:r.left+'px',top:kids[i].bottom+'px',width:r.width+'px',height:g+'px',background:gapBg,'z-index':'2147483646'});
            }
          } else {
            kids.sort((a, b) => a.left - b.left);
            for (let i = 0; i < kids.length - 1; i++) {
              const g = kids[i+1].left - kids[i].right;
              if (g > 0.5) mkM({position:'fixed',left:kids[i].right+'px',top:r.top+'px',width:g+'px',height:r.height+'px',background:gapBg,'z-index':'2147483646'});
            }
          }
        }
      }
    }
  }

  // =====================================================
  // Selection box
  // =====================================================
  function showSel(el) {
    rmId('dq-sel');
    const r = el.getBoundingClientRect();
    const box = mk({
      position:'fixed',
      left:(r.left-2)+'px', top:(r.top-2)+'px',
      width:(r.width+4)+'px', height:(r.height+4)+'px',
      border:'2px solid #3B82F6', 'border-radius':'3px',
      background:'rgba(59,130,246,0.06)', 'z-index':'2147483647',
    });
    box.id = 'dq-sel';

    const upd = () => {
      if (!selEl) return;
      const b = root?.querySelector('#dq-sel');
      if (!b) return;
      const nr = selEl.getBoundingClientRect();
      b.style.setProperty('left',(nr.left-2)+'px','important');
      b.style.setProperty('top',(nr.top-2)+'px','important');
      b.style.setProperty('width',(nr.width+4)+'px','important');
      b.style.setProperty('height',(nr.height+4)+'px','important');
      redrawActiveOv();
    };
    window.addEventListener('scroll', upd, {passive:true});
    window.addEventListener('resize', upd, {passive:true});
    box._cl = () => { window.removeEventListener('scroll',upd); window.removeEventListener('resize',upd); };
  }

  // =====================================================
  // Selection logic
  // =====================================================
  function selectEl(el) {
    selEl = el; path = [el]; chkMap.clear(); hovState = null;
    clearAllOv(); rmId('dq-hover'); rmAttr('data-dq-hov-m'); rmId('dq-node-hov');
    showSel(el); emitSelected(el);
  }

  function drillDown(el) {
    path.push(el); selEl = el; chkMap.clear(); hovState = null;
    clearAllOv(); showSel(el); emitSelected(el);
  }

  function goParent() {
    if (path.length <= 1) return;
    path.pop(); selEl = path[path.length-1]; chkMap.clear(); hovState = null;
    clearAllOv(); showSel(selEl); emitSelected(selEl);
  }

  function emitSelected(el) {
    // 새 요소 선택 시 기존 직접 입력 포커스 제거
    root?.querySelectorAll('[data-dq-cfocus]').forEach(e => { if(e._cl) e._cl(); e.remove(); });
    
    // Collect ancestor info for tree view (up to 5 levels)
    const ancestors = [];
    let anc = el.parentElement;
    for (let i = 0; i < 5 && anc && anc !== document.body && anc !== document.documentElement; i++) {
      ancestors.push({
        depth: i + 1,
        tag: anc.tagName.toLowerCase(),
        cls: [...anc.classList].slice(0, 2),
        sel: mkSel(anc),
      });
      anc = anc.parentElement;
    }

    // Collect visible direct children (up to 10)
    const kids = visKids(el);
    const children = kids.slice(0, 10).map((c, i) => ({
      childIdx: i,
      tag: c.tagName.toLowerCase(),
      cls: [...c.classList].slice(0, 2),
      sel: mkSel(c),
    }));

    emit('ELEMENT_SELECTED', {
      selector: mkSel(el),
      tag: el.tagName.toLowerCase(),
      cls: [...el.classList],
      props: readCSS(el),
      hasKids: el.children.length > 0,
      path: path.map(p => ({ tag: p.tagName.toLowerCase(), cls: [...p.classList].slice(0,2), sel: mkSel(p) })),
      ancestors,
      children,
      url: location.href,
    });
  }

  // =====================================================
  // Read CSS
  // =====================================================
  // 타이포그래피가 의미 없는 요소 (이미지, 미디어 등)
  const NO_TYPO_TAGS = new Set(['img','svg','canvas','video','audio','picture','source','hr','br','input','iframe','object','embed',
    'path','rect','circle','ellipse','line','polyline','polygon','use','symbol','defs','g','clippath','mask']);

  // 폰트 속성 스킵 (비텍스트 요소용)
  const FONT_PROPS = new Set(['font-size','font-weight','font-family','line-height','letter-spacing','text-align']);
  // 폰트 + color 모두 스킵 (img, video 등 완전 비텍스트 요소)
  const ALL_TYPO_PROPS = new Set([...FONT_PROPS, 'color']);
  // reverseMap 오탐 방지: 키워드 값 속성은 역방향 매칭 건너뛰기
  // (text-align:left, display:flex 등의 값은 너무 흔해서 무관한 토큰 매칭됨)
  const SKIP_REVMAP = new Set([
    'text-align','display','position','flex-direction','flex-wrap',
    'justify-content','align-items','overflow','opacity'
  ]);

  // 조상에서 CSS 속성의 var() 토큰 추적 (color 상속 등)
  function findAncestorPropToken(el, prop, tokenMap) {
    let tk = null;
    let anc = el.parentElement;
    const sheets = collectAllSheets(el);
    for (let d = 0; d < 10 && anc && anc !== document.documentElement; d++) {
      // CSSOM sheets
      for (const sheet of sheets) {
        try {
          const find = (rules) => {
            if (!rules) return null;
            for (let i = 0; i < rules.length; i++) {
              const rule = rules[i];
              if (rule.type !== 1) {
                if (rule.cssRules) { const r = find(rule.cssRules); if (r) return r; }
                continue;
              }
              try { if (!anc.matches(rule.selectorText)) continue; } catch(e) { continue; }
              const cv = rule.style.getPropertyValue(prop);
              if (cv) {
                const m = cv.match(/var\(\s*(--[^,\s)]+)/);
                if (m) return m[1];
              }
            }
            return null;
          };
          tk = find(sheet.cssRules || sheet.rules);
          if (tk) break;
        } catch(e) {}
      }
      if (tk) break;
      // cross-origin fetched sheets
      for (const href in _fetchedSheets) {
        const text = _fetchedSheets[href];
        if (!text) continue;
        tk = findPropVarInCSSText(text, anc, prop);
        if (tk) break;
      }
      if (tk) break;
      // style tag text fallback
      tk = findPropVarInStyleTags(anc, prop);
      if (tk) break;
      anc = anc.parentElement;
    }
    return tk;
  }

  // CSS 텍스트에서 특정 요소의 특정 속성에 사용된 var()를 찾기
  function findPropVarInCSSText(text, el, prop) {
    const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
    let match;
    while ((match = ruleRe.exec(text)) !== null) {
      const selector = match[1].trim();
      const body = match[2];
      if (selector.startsWith('@')) continue;
      try { if (!el.matches(selector)) continue; } catch(e) { continue; }
      const re = new RegExp('(?:^|;)\\s*' + prop.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+)', 'i');
      const dm = body.match(re);
      if (dm) {
        const vm = dm[1].match(/var\(\s*(--[^,\s)]+)/);
        if (vm) return vm[1];
      }
    }
    return null;
  }

  function findPropVarInStyleTags(el, prop) {
    const texts = getStyleTagTexts(el);
    for (const text of texts) {
      const r = findPropVarInCSSText(text, el, prop);
      if (r) return r;
    }
    return null;
  }

  // 중간 변수 체인 해결: --color__hash → --clay-text-primary
  function resolveVarChain(tk, el, tokenMap) {
    if (!tk) return tk;
    // 1차: tokenMap 체인
    const seen = new Set();
    while (tk && tk.startsWith('--') && tokenMap[tk] && !seen.has(tk)) {
      seen.add(tk);
      tk = tokenMap[tk];
    }
    // CSS Modules 중간 변수면 조상에서 해결
    if (tk && /__.{4,}$/.test(tk)) {
      const sheets = collectAllSheets(el);
      let anc = el.parentElement;
      for (let d = 0; d < 10 && anc && anc !== document.documentElement; d++) {
        let resolved = null;
        // CSSOM sheets
        for (const sheet of sheets) {
          try {
            const find = (rules) => {
              if (!rules) return null;
              for (let i = 0; i < rules.length; i++) {
                const rule = rules[i];
                if (rule.type !== 1) {
                  if (rule.cssRules) { const r = find(rule.cssRules); if (r) return r; }
                  continue;
                }
                try { if (!anc.matches(rule.selectorText)) continue; } catch(e) { continue; }
                for (let j = 0; j < rule.style.length; j++) {
                  const rp = rule.style[j];
                  if (rp !== tk) continue;
                  const rv = rule.style.getPropertyValue(rp);
                  const rm = rv.match(/var\(\s*(--[^,\s)]+)/);
                  if (rm) return rm[1];
                }
              }
              return null;
            };
            resolved = find(sheet.cssRules || sheet.rules);
            if (resolved) return resolved;
          } catch(e) {}
        }
        // cross-origin fetched sheets
        for (const href in _fetchedSheets) {
          const text = _fetchedSheets[href];
          if (!text) continue;
          resolved = findCustomPropVarInCSSText(text, anc, tk);
          if (resolved) return resolved;
        }
        // style tag text fallback
        resolved = findCustomPropVarInStyleTags(anc, tk);
        if (resolved) return resolved;
        anc = anc.parentElement;
      }
    }
    return tk;
  }

  // CSS 텍스트에서 커스텀 프로퍼티의 var() 값 찾기
  function findCustomPropVarInCSSText(text, el, customProp) {
    const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
    let match;
    while ((match = ruleRe.exec(text)) !== null) {
      const selector = match[1].trim();
      const body = match[2];
      if (selector.startsWith('@')) continue;
      try { if (!el.matches(selector)) continue; } catch(e) { continue; }
      const escaped = customProp.replace(/[-]/g, '\\-');
      const re = new RegExp('(?:^|;)\\s*' + escaped + '\\s*:\\s*([^;]+)', 'i');
      const dm = body.match(re);
      if (dm) {
        const vm = dm[1].match(/var\(\s*(--[^,\s)]+)/);
        if (vm) return vm[1];
      }
    }
    return null;
  }

  function findCustomPropVarInStyleTags(el, customProp) {
    const texts = getStyleTagTexts(el);
    for (const text of texts) {
      const r = findCustomPropVarInCSSText(text, el, customProp);
      if (r) return r;
    }
    return null;
  }

  function readCSS(el) {
    // 동적 스타일(모달 등) 반영을 위해 역방향 토큰 캐시 무효화
    _revCache = null;
    _styleTagCache = null;
    const cs = getComputedStyle(el);
    const tokenMap = getTokenMap(el);
    const reverseMap = getReverseTokenMap(el); // always available as fallback
    const out = [];
    const tag = el.tagName.toLowerCase();
    const isSvgEl = tag === 'svg' || !!el.closest?.('svg');
    const isSvgText = tag === 'text' || tag === 'tspan';
    // SVG: font 스킵, color 유지 (currentColor 영향)
    // img/video 등: font + color 모두 스킵
    const skipAllTypo = !isSvgEl && (NO_TYPO_TAGS.has(tag) || (tag === 'input' && ['image','range','color','checkbox','radio'].includes(el.type)));
    const skipFontOnly = isSvgEl && !isSvgText;

    for (const p of PROPS) {
      if (skipAllTypo && ALL_TYPO_PROPS.has(p)) continue;
      if (skipFontOnly && FONT_PROPS.has(p)) continue;
      const v = cs.getPropertyValue(p).trim();
      if (!v) continue;
      if (DEFS[p] && v === DEFS[p] && p !== 'display') continue;

      // gap 통합: row-gap == column-gap이면 'gap'으로 표시
      if (p === 'row-gap') {
        const rg = v;
        const cg = cs.getPropertyValue('column-gap').trim();
        const rgDef = !rg || rg === 'normal' || rg === '0px';
        const cgDef = !cg || cg === 'normal' || cg === '0px';
        if (rgDef && cgDef) continue; // 둘 다 기본값이면 스킵
        if (rg === cg) {
          // 같으면 gap으로 통합
          const tk = tokenMap['gap'] || tokenMap['row-gap'] || (reverseMap && matchToken(reverseMap, rg, 'spacing'));
          out.push({ key:'gap', val:rg, comp:rg, cat:'spacing', dk:'gap', token: fmtToken(tk) });
          continue;
        }
        // 다르면 row-gap만 표시 (column-gap은 아래에서)
        if (rgDef) continue;
        const tk = tokenMap[p] || (reverseMap && matchToken(reverseMap, v, catOf(p)));
        out.push({ key:p, val:v, comp:v, cat:catOf(p), dk:p, token: fmtToken(tk) });
        continue;
      }
      if (p === 'column-gap') {
        const rg = cs.getPropertyValue('row-gap').trim();
        if (rg === v) continue; // row-gap과 같으면 위에서 gap으로 이미 표시됨
        if (!v || v === 'normal' || v === '0px') continue;
        const tk = tokenMap[p] || (reverseMap && matchToken(reverseMap, v, catOf(p)));
        out.push({ key:p, val:v, comp:v, cat:catOf(p), dk:p, token: fmtToken(tk) });
        continue;
      }

      // border-radius 통합
      if (p === 'border-top-left-radius') {
        const vs = ['border-top-left-radius','border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius'].map(x => cs.getPropertyValue(x));
        if (vs.every(x => x === v) && v !== '0px') {
          const tk = tokenMap['border-radius'] || tokenMap['border-top-left-radius'] || (reverseMap && matchToken(reverseMap, v, 'border'));
          out.push({ key:'border-radius', val:v, comp:v, cat:'border', dk:'border-radius', token: fmtToken(tk) });
          continue;
        }
      }
      if (['border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius'].includes(p)) {
        const vs = ['border-top-left-radius','border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius'].map(x => cs.getPropertyValue(x));
        if (vs.every(x => x === vs[0])) continue;
      }
      // border-width 통합
      if (p === 'border-top-width' && v !== '0px') {
        const vs = ['border-top-width','border-right-width','border-bottom-width','border-left-width'].map(x => cs.getPropertyValue(x));
        if (vs.every(x => x === v)) {
          const st=cs.getPropertyValue('border-top-style'), cl=cs.getPropertyValue('border-top-color');
          const tk = tokenMap['border-width'] || tokenMap['border-top-width'] || (reverseMap && matchToken(reverseMap, v, 'border'));
          out.push({ key:'border', val:`${v} ${st} ${cl}`, comp:`${v} ${st} ${cl}`, cat:'border', dk:'border', token: fmtToken(tk) });
          continue;
        }
      }
      if (['border-right-width','border-bottom-width','border-left-width'].includes(p)) {
        const vs = ['border-top-width','border-right-width','border-bottom-width','border-left-width'].map(x => cs.getPropertyValue(x));
        if (vs.every(x => x === vs[0]) && vs[0] !== '0px') continue;
      }

      // reverseMap: 키워드 값 속성은 오탐이 많으므로 건너뛰기
      let tk = tokenMap[p] || (!SKIP_REVMAP.has(p) && reverseMap && matchToken(reverseMap, v, catOf(p), p, isSvgEl));
      let cat = catOf(p);

      // color: 토큰 없으면 조상에서 var() 추적 (상속된 color 토큰)
      if (p === 'color' && !tk) {
        let colorTk = findAncestorPropToken(el, 'color', tokenMap);
        if (colorTk) colorTk = resolveVarChain(colorTk, el, tokenMap);
        if (colorTk) tk = colorTk;
      }

      // SVG 요소: color → 'color' 카테고리
      if (p === 'color' && (isSvgEl || skipFontOnly)) {
        cat = 'color';
        out.push({ key:p, val:v, comp:v, cat, dk:p, token: fmtToken(tk) });
        continue;
      }

      // font-family: 역방향 매칭 실패 시 부분 매칭 시도 (엄격하게)
      // computed value: "Pretendard Variable", Pretendard, -apple-system, ...
      // 토큰 value: "Pretendard Variable" 또는 "Pretendard Variable", sans-serif
      if (p === 'font-family' && !tk && reverseMap) {
        const compFonts = v.replace(/["']/g, '').toLowerCase().split(',').map(f => f.trim());
        const primaryFont = compFonts[0]; // 첫번째 폰트가 가장 중요
        if (primaryFont && primaryFont.length >= 3) {
          // generic font families (너무 흔해서 매칭 불가)
          const GENERIC = new Set(['serif','sans-serif','monospace','cursive','fantasy','system-ui','ui-serif','ui-sans-serif','ui-monospace','ui-rounded']);
          let bestTk = null;
          for (const [mapVal, tokens] of Object.entries(reverseMap)) {
            // 값이 폰트명처럼 보이는지 확인 (최소 3자, 알파벳 포함, 숫자/키워드 아님)
            const mvNorm = mapVal.replace(/["']/g, '').toLowerCase().trim();
            if (!mvNorm || mvNorm.length < 3 || /^[\d.]+\s*(px|rem|em|%|vh|vw)?$/.test(mvNorm)) continue;
            if (/^(rgb|hsl|#|none|auto|normal|inherit|initial|unset|left|right|center|top|bottom|flex|grid|block|inline)/.test(mvNorm)) continue;

            const mvFirst = mvNorm.split(',')[0].trim();
            if (GENERIC.has(mvFirst)) continue;
            if (mvFirst.length < 3) continue;

            // 정확히 일치하거나, primaryFont가 mvFirst를 완전히 포함 (단어 경계)
            if (primaryFont === mvFirst || primaryFont.startsWith(mvFirst + ' ') || primaryFont === mvFirst) {
              const hints = TOKEN_HINTS.typography || [];
              const preferred = tokens.find(t => hints.some(h => t.toLowerCase().includes(h)));
              bestTk = preferred || tokens[0];
              break;
            }
          }
          tk = bestTk;
        }
      }

      out.push({ key:p, val:v, comp:v, cat, dk:p, token: fmtToken(tk) });
    }

    // SVG 요소: fill, stroke, stroke-width 등 추가
    if (isSvgEl || tag === 'svg') {
      for (const p of ['fill', 'stroke']) {
        let v = cs.getPropertyValue(p).trim();
        if (!v) continue;

        let display = v;
        let isCurrentColor = (v === 'currentcolor' || v === 'currentColor');
        if (isCurrentColor) {
          const actualColor = cs.getPropertyValue('color').trim();
          display = `currentColor → ${actualColor}`;
          v = actualColor;
        }

        if (v === 'none' && p === 'stroke') continue;
        if (v === 'rgba(0, 0, 0, 0)' || v === 'transparent') continue;

        // 토큰 탐색 우선순위:
        // 1) 해당 요소 CSS에서 fill/stroke에 직접 var() 사용
        let tk = tokenMap[p];

        // 2) SVG 속성(attribute)에서 var() 사용: <path fill="var(--token)">
        if (!tk) {
          const attrVal = el.getAttribute?.(p);
          if (attrVal) {
            const m = attrVal.match(/var\(\s*(--[^,\s)]+)/);
            if (m) tk = m[1];
          }
        }

        // 3) currentColor인 경우 → 자신 + 조상의 color 토큰 추적
        if (!tk && isCurrentColor) {
          tk = tokenMap['color'];
          if (!tk) tk = findAncestorPropToken(el, 'color', tokenMap);
          if (tk) tk = resolveVarChain(tk, el, tokenMap);
        }

        // 4) 역방향 매칭 (computed value → 토큰)
        if (!tk) tk = reverseMap && matchToken(reverseMap, v, 'color', p, true);

        out.push({ key: p, val: display, comp: v, cat: 'color', dk: p, token: fmtToken(tk) });
      }

      // stroke가 있으면 stroke-width 표시
      const sv = cs.getPropertyValue('stroke').trim();
      if (sv && sv !== 'none' && sv !== 'rgba(0, 0, 0, 0)') {
        const sw = cs.getPropertyValue('stroke-width').trim();
        if (sw && sw !== '0' && sw !== '0px') {
          const tk = tokenMap['stroke-width'] || (reverseMap && matchToken(reverseMap, sw, 'size', 'stroke-width', true));
          out.push({ key: 'stroke-width', val: sw, comp: sw, cat: 'border', dk: 'stroke-width', token: fmtToken(tk) });
        }
      }
    }

    // Detect child typography variations
    // 부모 선택 시, 자식들의 타이포 값이 다르면 힌트 제공
    const TYPO_CHILD_CHECK = new Set(['font-size','font-weight','line-height','letter-spacing','color']);
    if (el.children.length > 0) {
      const typoProps = out.filter(p => TYPO_CHILD_CHECK.has(p.key));
      if (typoProps.length > 0) {
        // 텍스트를 가진 자손 요소 수집 (깊이 제한 10)
        const textEls = [];
        const walk = (parent, depth) => {
          if (depth > 10) return;
          for (const ch of parent.children) {
            try {
              const s = getComputedStyle(ch);
              if (s.display === 'none' || s.visibility === 'hidden') continue;
              let hasText = false;
              for (const n of ch.childNodes) {
                if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) { hasText = true; break; }
              }
              if (hasText) textEls.push(ch);
              walk(ch, depth + 1);
            } catch(e) {}
          }
        };
        walk(el, 0);

        if (textEls.length > 0) {
          for (const prop of typoProps) {
            const parentVal = prop.comp || prop.val;
            const childValues = new Set();
            for (const ch of textEls) {
              try {
                const cv = getComputedStyle(ch).getPropertyValue(prop.key).trim();
                if (cv && cv !== parentVal) childValues.add(cv);
              } catch(e) {}
            }
            if (childValues.size > 0) {
              prop.childVals = [...childValues];
            }
          }
        }
      }
    }

    // Convert rgb() → hex for color props
    const COLOR_KEYS = new Set(['color','background-color','fill','stroke']);
    for (const prop of out) {
      if (COLOR_KEYS.has(prop.key)) {
        // Handle "currentColor → rgb(...)" format
        if (prop.val.includes('→')) {
          prop.val = prop.val.replace(/rgb\w*\([^)]+\)/g, m => toHex(m));
        } else {
          prop.val = toHex(prop.val);
        }
        prop.comp = toHex(prop.comp);
        if (prop.childVals) prop.childVals = prop.childVals.map(v => toHex(v));
      }
    }

    return out;
  }

  // =====================================================
  // Token extraction — scan stylesheets for var() usage
  // =====================================================
  function fmtToken(varName) {
    if (!varName) return null;
    // Filter out unresolved intermediate variables (e.g. --margin__o2vifm0)
    // These are CSS Modules scoped vars, not design tokens
    if (/__.{4,}$/.test(varName)) return null;
    // '--clay-space-4' → 'clay-space-4'
    return varName.replace(/^--/, '');
  }

  function getTokenMap(el) {
    const tokens = {};

    // Shorthand → longhand expansion
    const SH = {
      'padding':      ['padding-top','padding-right','padding-bottom','padding-left'],
      'margin':       ['margin-top','margin-right','margin-bottom','margin-left'],
      'gap':          ['row-gap','column-gap'],
      'border-radius':['border-top-left-radius','border-top-right-radius','border-bottom-right-radius','border-bottom-left-radius'],
      'border-width': ['border-top-width','border-right-width','border-bottom-width','border-left-width'],
    };

    // ── Collect ALL stylesheet sources ──
    const sheets = collectAllSheets(el);

    // 1) Scan all CSSOM stylesheets
    for (const sheet of sheets) {
      try { scanRules(sheet.cssRules || sheet.rules, el, tokens, SH); } catch (e) { /* cross-origin */ }
    }

    // 1b) Scan fetched cross-origin stylesheets
    for (const href in _fetchedSheets) {
      const text = _fetchedSheets[href];
      if (text) scanCSSText(text, el, tokens, SH);
    }

    // 1c) Fallback: directly parse <style> tag textContent
    //     (handles CSS-in-JS, adoptedStyleSheets, CSSOM quirks)
    scanStyleTagTexts(el, tokens, SH);

    // 1d) Ultimate fallback: class-name based direct text search
    //     (bypasses el.matches entirely — searches CSS text for element's classes)
    if (!Object.values(tokens).some(v => v && v.startsWith('--'))) {
      scanByClassName(el, tokens, SH);
    }

    // 2) Inline style
    if (el.style?.length) {
      for (const prop of el.style) {
        extractVar(prop, el.style.getPropertyValue(prop), tokens, SH);
      }
    }

    // 3) Also scan ancestor rules for intermediate variable definitions
    //    e.g. parent sets --borderRadius__hash: var(--clay-rounded-large)
    let ancestor = el.parentElement;
    const ancestorDepth = 5;
    for (let d = 0; d < ancestorDepth && ancestor && ancestor !== document.documentElement; d++) {
      for (const sheet of sheets) {
        try {
          scanAncestorVars(sheet.cssRules || sheet.rules, ancestor, tokens);
        } catch(e) {}
      }
      // cross-origin sheets
      for (const href in _fetchedSheets) {
        const text = _fetchedSheets[href];
        if (text) scanCSSTextAncestorVars(text, ancestor, tokens);
      }
      // style tag text fallback for ancestors
      scanStyleTagAncestorVars(ancestor, tokens);
      ancestor = ancestor.parentElement;
    }

    // 4) Resolve intermediate variable chains:
    //    width → --margin__hash → --clay-space-2  ⇒  width → --clay-space-2
    for (const prop in tokens) {
      let varName = tokens[prop];
      const seen = new Set();
      while (varName && varName.startsWith('--') && tokens[varName] && !seen.has(varName)) {
        seen.add(varName);
        varName = tokens[varName];
      }
      tokens[prop] = varName;
    }

    // Debug: 토큰 맵 확인
    const tkEntries = Object.entries(tokens).filter(([k,v]) => v && v.startsWith('--'));
    if (tkEntries.length > 0) {
      LOG('✓ 토큰 맵:', tkEntries.length, '개 발견');
      tkEntries.slice(0, 5).forEach(([k,v]) => LOG('  ', k, '→', v));
    } else {
      const sheets = collectAllSheets(el);
      const stTexts = getStyleTagTexts(el);
      let ruleCount = 0, matchCount = 0;
      for (const sheet of sheets) {
        try {
          const r = sheet.cssRules || sheet.rules;
          if (r) {
            for (let i = 0; i < r.length; i++) {
              if (r[i].type === 1) {
                ruleCount++;
                try { if (el.matches(r[i].selectorText)) matchCount++; } catch(e) {}
              }
            }
          }
        } catch(e) {}
      }
      const cls = el.className && typeof el.className === 'string' ? el.className.substring(0, 80) : '(none)';
      LOG('⚠ 토큰 없음.',
        'sheets:', sheets.length,
        'rules:', ruleCount,
        'matched:', matchCount,
        'styleTags:', stTexts.length,
        'class:', cls
      );
      // 매칭된 rule의 cssText 일부 보여주기
      if (matchCount > 0) {
        for (const sheet of sheets) {
          try {
            const r = sheet.cssRules || sheet.rules;
            if (!r) continue;
            for (let i = 0; i < r.length; i++) {
              if (r[i].type !== 1) continue;
              try { if (!el.matches(r[i].selectorText)) continue; } catch(e) { continue; }
              const ct = r[i].style.cssText;
              if (ct) LOG('  매칭 rule cssText:', ct.substring(0, 150));
            }
          } catch(e) {}
        }
      }
    }

    return tokens;
  }

  // ── Collect stylesheets from document + adoptedStyleSheets + Shadow DOM ──
  function collectAllSheets(el) {
    const sheets = [];
    // document.styleSheets
    try { for (const s of document.styleSheets) sheets.push(s); } catch(e) {}
    // document.adoptedStyleSheets (Constructable Stylesheets)
    try { if (document.adoptedStyleSheets?.length) for (const s of document.adoptedStyleSheets) sheets.push(s); } catch(e) {}
    // Shadow DOM: el.getRootNode()
    try {
      const root = el.getRootNode();
      if (root && root !== document) {
        if (root.styleSheets) for (const s of root.styleSheets) sheets.push(s);
        if (root.adoptedStyleSheets?.length) for (const s of root.adoptedStyleSheets) sheets.push(s);
      }
    } catch(e) {}
    return sheets;
  }

  // ── Fallback: parse <style> tag textContent directly ──
  // DevTools shows var() from this source; CSSOM may lose it in some frameworks
  let _styleTagCache = null;
  let _styleTagCacheKey = null;

  function getStyleTagTexts(el) {
    // 캐시: stylesheet count + style tag count + 총 길이로 동적 CSS 변경 감지
    const tags = Array.from(document.querySelectorAll('style'));

    // Shadow DOM 내 <style> 태그도 수집
    if (el) {
      try {
        const root = el.getRootNode();
        if (root && root !== document && root.querySelectorAll) {
          const shadowTags = root.querySelectorAll('style');
          for (const t of shadowTags) tags.push(t);
        }
      } catch(e) {}
      // 부모 Shadow DOM 체인도 탐색 (중첩 Shadow DOM)
      try {
        let host = el.getRootNode()?.host;
        while (host) {
          const hostRoot = host.getRootNode();
          if (hostRoot && hostRoot !== document && hostRoot.querySelectorAll) {
            const hTags = hostRoot.querySelectorAll('style');
            for (const t of hTags) tags.push(t);
          }
          host = hostRoot?.host;
        }
      } catch(e) {}
    }

    let totalLen = 0;
    for (const tag of tags) totalLen += (tag.textContent?.length || 0);
    const key = `${document.styleSheets.length}:${tags.length}:${totalLen}`;
    if (_styleTagCache && _styleTagCacheKey === key) return _styleTagCache;

    const texts = [];
    for (const tag of tags) {
      const t = tag.textContent;
      if (t && t.includes('var(')) texts.push(t);
    }
    _styleTagCache = texts;
    _styleTagCacheKey = key;
    return texts;
  }

  function scanStyleTagTexts(el, tokens, sh) {
    const texts = getStyleTagTexts(el);
    for (const text of texts) {
      scanCSSText(text, el, tokens, sh);
    }
  }

  function scanStyleTagAncestorVars(el, tokens) {
    const texts = getStyleTagTexts(el);
    for (const text of texts) {
      scanCSSTextAncestorVars(text, el, tokens);
    }
  }

  // ── Ultimate fallback: search CSS text by element's class names ──
  // Bypasses CSSOM and el.matches() entirely
  function scanByClassName(el, tokens, sh) {
    const cn = el.className;
    const classes = (cn && typeof cn === 'string') ? cn.split(/\s+/).filter(Boolean) : [];
    if (!classes.length) return;

    // Collect ALL CSS text sources
    const parts = [];
    // <style> tags textContent (including Shadow DOM)
    const allStyleTags = Array.from(document.querySelectorAll('style'));
    try {
      const root = el.getRootNode();
      if (root && root !== document && root.querySelectorAll) {
        for (const t of root.querySelectorAll('style')) allStyleTags.push(t);
      }
    } catch(e) {}
    allStyleTags.forEach(tag => {
      if (tag.textContent) parts.push(tag.textContent);
    });
    // CSSOM rule.cssText (includes var() references intact)
    const sheets = collectAllSheets(el);
    for (const sheet of sheets) {
      try {
        const r = sheet.cssRules || sheet.rules;
        if (r) for (let i = 0; i < r.length; i++) {
          if (r[i].cssText) parts.push(r[i].cssText);
        }
      } catch(e) {}
    }

    const allCSS = parts.join('\n');
    if (!allCSS.includes('var(')) return;

    for (const cls of classes) {
      const needle = '.' + cls;
      let pos = 0;
      while (true) {
        const idx = allCSS.indexOf(needle, pos);
        if (idx < 0) break;

        // Word boundary check: next char after class must not be alnum or hyphen
        const afterIdx = idx + needle.length;
        if (afterIdx < allCSS.length && /[\w-]/.test(allCSS[afterIdx])) {
          pos = afterIdx;
          continue;
        }

        // Find the next { from this position
        const braceOpen = allCSS.indexOf('{', idx);
        if (braceOpen < 0) break;

        // Find matching } (simple — handles single level)
        const braceClose = allCSS.indexOf('}', braceOpen);
        if (braceClose < 0) break;

        const body = allCSS.substring(braceOpen + 1, braceClose);
        if (body.includes('var(')) {
          const declRe = /([\w-]+)\s*:\s*([^;]*var\(\s*(--[^,\s)]+)[^;]*)/g;
          let dm;
          while ((dm = declRe.exec(body)) !== null) {
            const prop = dm[1].trim();
            const varName = dm[3].trim();
            if (!tokens[prop]) {
              tokens[prop] = varName;
              if (sh[prop]) {
                for (const lh of sh[prop]) {
                  if (!tokens[lh]) tokens[lh] = varName;
                }
              }
            }
          }
        }

        pos = braceClose + 1;
      }
    }
    const found = Object.values(tokens).filter(v => v && v.startsWith('--')).length;
    if (found > 0) LOG('✓ scanByClassName 폴백:', found, '토큰 발견');
  }

  // Scan ancestor rules for custom property definitions only
  function scanAncestorVars(rules, el, tokens) {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule.type !== 1) {
        if (rule.cssRules && rule.cssRules.length) scanAncestorVars(rule.cssRules, el, tokens);
        continue;
      }
      try { if (!el.matches(rule.selectorText)) continue; } catch(e) { continue; }
      // Primary: CSSOM
      for (let j = 0; j < rule.style.length; j++) {
        const prop = rule.style[j];
        if (!prop.startsWith('--')) continue;
        const val = rule.style.getPropertyValue(prop);
        if (val.indexOf('var(--') >= 0) {
          const m = val.match(/var\(\s*(--[^,\s)]+)/);
          if (m && !tokens[prop]) tokens[prop] = m[1];
        }
      }
      // Fallback: parse cssText for custom properties with var()
      const ct = rule.style.cssText || '';
      if (ct.includes('var(--')) {
        const declRe = /(--[\w-]+)\s*:\s*([^;]*var\(\s*(--[^,\s)]+)[^;]*)/g;
        let dm;
        while ((dm = declRe.exec(ct)) !== null) {
          const prop = dm[1].trim();
          const varName = dm[3].trim();
          if (!tokens[prop]) tokens[prop] = varName;
        }
      }
    }
  }

  function scanRules(rules, el, tokens, sh) {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];

      // Non-style rules: @media, @supports, @layer, @import, etc.
      if (rule.type !== 1) {
        if (rule.cssRules && rule.cssRules.length) scanRules(rule.cssRules, el, tokens, sh);
        if (rule.type === 3 && rule.styleSheet) {
          try { scanRules(rule.styleSheet.cssRules, el, tokens, sh); } catch(e) {}
        }
        continue;
      }

      // STYLE_RULE (type 1) — extract var() from its own properties
      try { if (!el.matches(rule.selectorText)) continue; } catch (e) { continue; }

      // Primary: iterate style properties via CSSOM
      for (let j = 0; j < rule.style.length; j++) {
        const prop = rule.style[j];
        const val = rule.style.getPropertyValue(prop);
        extractVar(prop, val, tokens, sh);
      }

      // Fallback: parse cssText directly for var() references
      // (handles cases where getPropertyValue() returns resolved values)
      const ct = rule.style.cssText || '';
      if (ct.includes('var(--')) {
        const declRe = /([\w-]+)\s*:\s*([^;]*var\(\s*--[^)]+\)[^;]*)/g;
        let dm;
        while ((dm = declRe.exec(ct)) !== null) {
          const p = dm[1].trim();
          const v = dm[2].trim();
          if (!tokens[p]) extractVar(p, v, tokens, sh);
        }
      }

      // Also recurse into CSS Nesting child rules
      if (rule.cssRules && rule.cssRules.length > 0) {
        scanRules(rule.cssRules, el, tokens, sh);
      }
    }
  }

  function extractVar(prop, val, tokens, sh) {
    if (!val) return;
    // Match var(--token-name) or var(--token-name, fallback)
    const m = val.match(/var\(\s*(--[^,\s)]+)/);
    if (!m) return;
    const varName = m[1];
    tokens[prop] = varName;
    // Expand shorthand → longhand
    if (sh[prop]) {
      for (const lh of sh[prop]) {
        if (!tokens[lh]) tokens[lh] = varName;
      }
    }
  }

  // =====================================================
  // Cross-origin stylesheet fetching via background
  // =====================================================
  async function fetchCrossOriginSheets() {
    if (_fetchDone) return;
    _fetchDone = true;

    const urls = [];
    for (const sheet of document.styleSheets) {
      if (!sheet.href) continue;
      try { sheet.cssRules; } catch (e) {
        // SecurityError → cross-origin, 가져와야 함
        urls.push(sheet.href);
      }
    }
    if (!urls.length) return;

    LOG(`cross-origin sheets: ${urls.length}개 발견, 가져오는 중…`);
    for (const url of urls) {
      if (_fetchedSheets[url]) continue;
      try {
        const resp = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: 'FETCH_CSS', payload: { url } }, resolve);
        });
        if (resp?.text) {
          _fetchedSheets[url] = resp.text;
          LOG(`✓ fetched: ${url.substring(0, 80)}…`);
        }
      } catch (e) {
        // extension context dead or other error
      }
    }
    // 가져온 후 reverse cache 초기화 (새 데이터 반영)
    _revCache = null;
  }

  // =====================================================
  // CSS text parsing (cross-origin sheets — no CSSOM)
  // =====================================================
  // 간이 CSS 파서: 텍스트에서 rule blocks 추출 후 el.matches 검사
  function scanCSSText(text, el, tokens, sh) {
    // 빠른 경로: var( 없으면 스킵
    if (!text.includes('var(')) return;

    const ruleRe = /([^{}]+)\{([^{}]*(?:\{[^}]*\}[^{}]*)*)\}/g;
    let match;
    while ((match = ruleRe.exec(text)) !== null) {
      const selector = match[1].trim();
      const body = match[2];

      // @media, @supports 등 중첩 블록은 재귀
      if (selector.startsWith('@')) {
        scanCSSText(body, el, tokens, sh);
        continue;
      }

      // selector가 현재 요소에 매칭되는지 확인
      try { if (!el.matches(selector)) continue; } catch(e) { continue; }

      // body에서 property: var(--xxx) 추출
      const declRe = /([\w-]+)\s*:\s*([^;]+)/g;
      let dm;
      while ((dm = declRe.exec(body)) !== null) {
        const prop = dm[1].trim();
        const val = dm[2].trim();
        extractVar(prop, val, tokens, sh);
      }
    }
  }

  function scanCSSTextAncestorVars(text, el, tokens) {
    if (!text.includes('var(--')) return;

    const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
    let match;
    while ((match = ruleRe.exec(text)) !== null) {
      const selector = match[1].trim();
      const body = match[2];
      if (selector.startsWith('@')) continue;
      try { if (!el.matches(selector)) continue; } catch(e) { continue; }

      const declRe = /(--[\w-]+)\s*:\s*([^;]+)/g;
      let dm;
      while ((dm = declRe.exec(body)) !== null) {
        const prop = dm[1].trim();
        const val = dm[2].trim();
        const vm = val.match(/var\(\s*(--[^,\s)]+)/);
        if (vm && !tokens[prop]) tokens[prop] = vm[1];
      }
    }
  }

  // =====================================================
  // Reverse token map — fallback when var() not in CSSOM
  // =====================================================
  let _revCache = null;
  let _revCacheEl = null;
  function getReverseTokenMap(el) {
    // Shadow DOM 요소가 변경되면 캐시 무효화
    if (_revCache && _revCacheEl === (el?.getRootNode() || null)) return _revCache;
    const map = {}; // { 'computed-value' : ['--token-1', '--token-2', ...] }
    const rootCS = getComputedStyle(document.documentElement);

    // Helper: add custom properties from CSSOM rules
    // :root, html, body, *, 테마 클래스 등 글로벌 셀렉터에서 정의된 커스텀 프로퍼티 수집
    const scanRootRules = (rules) => {
      if (!rules) return;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (r.type !== 1) continue;
        const s = r.selectorText;
        if (!s) continue;
        // 글로벌 셀렉터: :root, html, body, *, [data-theme], .theme-*, .clay*, [data-clay], etc.
        const isGlobal = s.includes(':root') || s === 'html' || s === 'body' || s === '*'
          || /\[data-theme/.test(s) || /\.theme[-_]/.test(s) || s === ':host'
          || /\.clay/.test(s) || /\[data-clay/.test(s) || /\[class\*=/.test(s)
          || /\.design[-_]?mode/.test(s) || /\[data-design/.test(s);
        if (!isGlobal) continue;
        for (let j = 0; j < r.style.length; j++) {
          const prop = r.style[j];
          if (!prop.startsWith('--')) continue;
          const resolved = rootCS.getPropertyValue(prop).trim();
          if (!resolved) continue;
          if (!(map[resolved]?.includes(prop))) {
            (map[resolved] = map[resolved] || []).push(prop);
          }
        }
      }
    };

    // Helper: add custom properties from CSS text
    const scanRootText = (text) => {
      if (!text) return;
      // :root, html, body, :host, [data-theme], .theme-*, .clay*, [data-clay], [data-design] 블록에서 커스텀 프로퍼티 추출
      const blockRe = /(?::root|html|body|\*|:host|\[data-theme[^\]]*\]|\.theme[-_]\w+|\.clay[-\w]*|\[data-clay[^\]]*\]|\[data-design[^\]]*\]|\.design[-_]?mode[-\w]*)\s*\{([^}]*)\}/gi;
      let bm;
      while ((bm = blockRe.exec(text)) !== null) {
        const body = bm[1];
        const declRe = /(--[\w-]+)\s*:\s*([^;]+)/g;
        let m;
        while ((m = declRe.exec(body)) !== null) {
          const prop = m[1].trim();
          const rawVal = m[2].trim();
          if (rawVal.includes('var(')) continue;
          const resolved = rootCS.getPropertyValue(prop).trim();
          if (resolved) {
            if (!(map[resolved]?.includes(prop))) {
              (map[resolved] = map[resolved] || []).push(prop);
            }
          }
        }
      }
    };

    // 1) Scan ALL CSSOM stylesheets (document + adopted + shadow)
    const sheets = collectAllSheets(el || document.documentElement);
    for (const sheet of sheets) {
      try { scanRootRules(sheet.cssRules || sheet.rules); } catch (e) {}
    }

    // 1b) Scan ALL rules for semantic tokens (clay-*, icon-*, text-*, bg-*, etc.)
    // 시맨틱 토큰은 어떤 셀렉터에서든 정의될 수 있으므로 전체 스캔
    const SEMANTIC_PREFIXES = ['clay-','icon-','text-','bg-','fg-','surface-','border-','font-','space-','rounded-','shadow-'];
    const scanAllForSemanticTokens = (rules) => {
      if (!rules) return;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        if (r.cssRules) { scanAllForSemanticTokens(r.cssRules); continue; }
        if (r.type !== 1 || !r.style) continue;
        for (let j = 0; j < r.style.length; j++) {
          const prop = r.style[j];
          if (!prop.startsWith('--')) continue;
          // 시맨틱 토큰 패턴 확인
          const lp = prop.toLowerCase();
          const isSemantic = SEMANTIC_PREFIXES.some(pf => lp.includes(pf));
          if (!isSemantic) continue;
          const resolved = rootCS.getPropertyValue(prop).trim();
          if (!resolved) continue;
          if (!(map[resolved]?.includes(prop))) {
            (map[resolved] = map[resolved] || []).push(prop);
          }
        }
      }
    };
    for (const sheet of sheets) {
      try { scanAllForSemanticTokens(sheet.cssRules || sheet.rules); } catch (e) {}
    }

    // 2) Scan fetched cross-origin sheets
    for (const href in _fetchedSheets) {
      scanRootText(_fetchedSheets[href]);
    }

    // 2b) Scan cross-origin sheets for semantic tokens
    const scanTextForSemanticTokens = (text) => {
      if (!text) return;
      const declRe = /(--[\w-]+)\s*:\s*([^;{}]+)/g;
      let m;
      while ((m = declRe.exec(text)) !== null) {
        const prop = m[1].trim();
        const lp = prop.toLowerCase();
        const isSemantic = SEMANTIC_PREFIXES.some(pf => lp.includes(pf));
        if (!isSemantic) continue;
        const rawVal = m[2].trim();
        if (rawVal.includes('var(')) continue;
        const resolved = rootCS.getPropertyValue(prop).trim();
        if (resolved && !(map[resolved]?.includes(prop))) {
          (map[resolved] = map[resolved] || []).push(prop);
        }
      }
    };
    for (const href in _fetchedSheets) {
      scanTextForSemanticTokens(_fetchedSheets[href]);
    }

    // 3) Fallback: <style> tag textContent (including Shadow DOM)
    const styleTags = getStyleTagTexts(el);
    for (const text of styleTags) {
      scanRootText(text);
      scanTextForSemanticTokens(text);
    }

    // 4) Unit conversion: rem/em → px equivalents
    //    토큰이 rem/em 단위로 정의된 경우, computed value는 px이므로 매칭 안됨
    //    px 등가를 추가해서 reverse map 매칭 가능하게 함
    const fontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const extra = {};
    for (const val in map) {
      const remM = val.match(/^([\d.]+)\s*rem$/);
      if (remM) {
        const px = Math.round(parseFloat(remM[1]) * fontSize * 100) / 100;
        const pxKey = px + 'px';
        if (!map[pxKey]) extra[pxKey] = map[val];
      }
      const emM = val.match(/^([\d.]+)\s*em$/);
      if (emM) {
        const px = Math.round(parseFloat(emM[1]) * fontSize * 100) / 100;
        const pxKey = px + 'px';
        if (!map[pxKey]) extra[pxKey] = map[val];
      }
    }
    Object.assign(map, extra);

    // 5) Color format normalization: hex ↔ rgb
    //    토큰이 hex(#333)로 정의돼도 getComputedStyle은 rgb(51,51,51) 반환
    const colorExtra = {};
    const hexToRgb = (hex) => {
      hex = hex.replace(/^#/, '');
      if (hex.length === 3) hex = hex[0]+hex[0]+hex[1]+hex[1]+hex[2]+hex[2];
      if (hex.length === 8) {
        const a = parseInt(hex.slice(6,8), 16) / 255;
        const r = parseInt(hex.slice(0,2), 16);
        const g = parseInt(hex.slice(2,4), 16);
        const b = parseInt(hex.slice(4,6), 16);
        return a < 1 ? `rgba(${r}, ${g}, ${b}, ${Math.round(a*100)/100})` : `rgb(${r}, ${g}, ${b})`;
      }
      if (hex.length !== 6) return null;
      return `rgb(${parseInt(hex.slice(0,2),16)}, ${parseInt(hex.slice(2,4),16)}, ${parseInt(hex.slice(4,6),16)})`;
    };
    const rgbToHex = (r, g, b) => '#' + [r,g,b].map(x => x.toString(16).padStart(2,'0')).join('');

    for (const val in map) {
      // hex → rgb
      if (/^#[0-9a-fA-F]{3,8}$/.test(val)) {
        const rgb = hexToRgb(val);
        if (rgb && !map[rgb]) colorExtra[rgb] = map[val];
      }
      // rgb(...) → hex
      const rgbM = val.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
      if (rgbM) {
        const hex = rgbToHex(+rgbM[1], +rgbM[2], +rgbM[3]);
        if (!map[hex]) colorExtra[hex] = map[val];
      }
      // rgba with alpha=1 → rgb
      const rgbaM = val.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*1\.?0*\s*\)$/);
      if (rgbaM) {
        const rgb = `rgb(${rgbaM[1]}, ${rgbaM[2]}, ${rgbaM[3]})`;
        if (!map[rgb]) colorExtra[rgb] = map[val];
      }
    }
    Object.assign(map, colorExtra);

    LOG('reverse map:', Object.keys(map).length, '항목,',
      Object.keys(extra).length, 'px 변환,',
      Object.keys(colorExtra).length, '색상 변환 추가');

    _revCache = map;
    _revCacheEl = el?.getRootNode() || null;
    return map;
  }

  // Category-aware token matching to reduce false positives
  const TOKEN_HINTS = {
    padding:    ['space','pad','spacing','gap','inset'],
    margin:     ['space','margin','spacing','gap','offset'],
    spacing:    ['space','gap','spacing'],
    size:       ['size','width','height','space'],
    border:     ['radius','rounded','corner','border'],
    typography: ['font','text','size','line','letter','weight'],
    color:      ['color','fg','foreground','text','icon','fill','stroke'],
    background: ['color','bg','background','surface'],
  };

  // 속성별 토큰 우선순위 (같은 색상에 여러 토큰이 있을 때)
  const PROP_TOKEN_PRIORITY = {
    'color':            ['text','foreground','fg'],      // 텍스트 컬러 → text 토큰 우선
    'color:svg':        ['icon','minimal','svg'],        // SVG 내 color → icon 토큰 우선
    'fill':             ['icon','fill','svg','minimal'], // SVG fill → icon 토큰 우선
    'stroke':           ['stroke','border','outline'],   // SVG stroke → stroke 토큰 우선
    'background-color': ['bg','background','surface'],   // 배경 → bg 토큰 우선
    'border-color':     ['border','stroke','outline'],   // 테두리 → border 토큰 우선
    'outline-color':    ['outline','border','focus'],    // 아웃라인 → outline 토큰 우선
  };

  function matchToken(revMap, val, cat, propName, isSvgContext) {
    const candidates = revMap[val];
    if (!candidates || !candidates.length) return null;
    if (candidates.length === 1) return candidates[0];

    // Multiple tokens with same value → prefer semantic over primitive
    // 시맨틱 토큰: --text-sub, --bg-primary, --surface-card (짧고 의미있는 이름)
    // 원시 토큰: --core-color-slate-900, --core-space-4 (색상 스케일, core- 접두사)

    // 0단계: 속성별 우선순위 힌트로 필터 (fill → icon, color → text 등)
    let matched = candidates;
    // SVG 컨텍스트면 color:svg 우선순위 사용
    const priorityKey = (propName === 'color' && isSvgContext) ? 'color:svg' : propName;
    const propPriority = priorityKey && PROP_TOKEN_PRIORITY[priorityKey];
    if (propPriority?.length) {
      const propMatched = candidates.filter(t => propPriority.some(h => t.toLowerCase().includes(h)));
      if (propMatched.length) matched = propMatched;
    }

    // 1단계: 카테고리 힌트로 필터 (0단계에서 못 찾은 경우)
    if (matched.length === candidates.length) {
      const hints = TOKEN_HINTS[cat] || [];
      if (hints.length) {
        const hintMatched = candidates.filter(t => hints.some(h => t.toLowerCase().includes(h)));
        if (hintMatched.length) matched = hintMatched;
      }
    }

    // 2단계: 시맨틱 토큰 우선 (core-/unit-/raw 스케일 제외)
    // 원시 패턴: core-, unit-, raw color scales (slate-900, gray-500 등)
    const isPrimitive = (t) => {
      const l = t.toLowerCase();
      // core-color-*, unit-style-*, unit-color-* 등 원시 토큰
      if (/^--(?:core|unit)-/.test(l)) return true;
      // 색상 스케일: slate-400, blue-500 등
      if (/(?:slate|gray|grey|red|blue|green|yellow|orange|purple|pink|indigo|violet|teal|cyan|emerald|amber|lime|rose|fuchsia|sky|zinc|neutral|stone)-\d{2,4}/.test(l)) return true;
      return false;
    };
    const semantic = matched.filter(t => !isPrimitive(t));
    if (semantic.length === 1) return semantic[0];
    if (semantic.length > 1) {
      // 더 짧은(더 시맨틱한) 토큰 선호
      semantic.sort((a, b) => a.length - b.length);
      return semantic[0];
    }

    // 시맨틱 없으면 원래 매칭 결과에서 가장 짧은 것
    matched.sort((a, b) => a.length - b.length);
    return matched[0];
  }

  // =====================================================
  // Property overlays
  // =====================================================
  function onHoverProp(key, depth, childIdx) {
    if (hovState) {
      const hk = ovKey(hovState.depth, hovState.key, hovState.childIdx);
      if (!chkMap.has(hk)) rmOv(hk);
    }
    hovState = key ? { key, depth, childIdx } : null;
    if (key) {
      const hk = ovKey(depth, key, childIdx);
      if (!chkMap.has(hk)) {
        const el = resolveNode({ depth, childIdx });
        if (el) drawPropOv(key, 0.5, el, hk);
      }
    }
  }

  function onCheckProp(key, depth, on, childIdx) {
    const ok = ovKey(depth, key, childIdx);
    if (on) {
      chkMap.set(ok, { key, depth, childIdx });
      rmOv(ok);
      const el = resolveNode({ depth, childIdx });
      if (el) drawPropOv(key, 1, el, ok);
    } else {
      chkMap.delete(ok);
      rmOv(ok);
    }
  }

  function clearAllOv() { root?.querySelectorAll('[data-dq-ov]').forEach(e => e.remove()); }
  function rmOv(k) { root?.querySelectorAll(`[data-dq-key="${k}"]`).forEach(e => e.remove()); }
  function redrawActiveOv() {
    for (const [ok, { key, depth, childIdx }] of chkMap) {
      rmOv(ok);
      const el = resolveNode({ depth, childIdx });
      if (el) drawPropOv(key, 1, el, ok);
    }
    if (hovState) {
      const hk = ovKey(hovState.depth, hovState.key, hovState.childIdx);
      if (!chkMap.has(hk)) {
        rmOv(hk);
        const el = resolveNode({ depth: hovState.depth, childIdx: hovState.childIdx });
        if (el) drawPropOv(hovState.key, 0.5, el, hk);
      }
    }
  }

  function drawPropOv(key, op, el, okTag) {
    if (!el) el = selEl;
    if (!el) return;
    const tag = okTag || key;
    rmOv(tag); ensureRoot();
    _curOvTag = tag;

    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const c = COL[catOf(key)] || COL.layout;

    const pT=px(cs.paddingTop), pR=px(cs.paddingRight), pB=px(cs.paddingBottom), pL=px(cs.paddingLeft);
    const bT=px(cs.borderTopWidth), bR=px(cs.borderRightWidth), bB=px(cs.borderBottomWidth), bL=px(cs.borderLeftWidth);
    const mT=px(cs.marginTop), mR=px(cs.marginRight), mB=px(cs.marginBottom), mL=px(cs.marginLeft);
    const iT=r.top+bT, iL=r.left+bL, iW=r.width-bL-bR, iH=r.height-bT-bB;
    const cT=iT+pT, cL=iL+pL, cW=iW-pL-pR, cH=iH-pT-pB;

    if (key==='padding-top'&&pT>0) oBox(key,iL,iT,iW,pT,c,op,pT+'px');
    if (key==='padding-right'&&pR>0) oBox(key,iL+iW-pR,iT,pR,iH,c,op,pR+'px');
    if (key==='padding-bottom'&&pB>0) oBox(key,iL,iT+iH-pB,iW,pB,c,op,pB+'px');
    if (key==='padding-left'&&pL>0) oBox(key,iL,iT,pL,iH,c,op,pL+'px');

    if (key==='margin-top'&&mT>0) { const minH=Math.max(mT,6); oBox(key,r.left,r.top-minH,r.width,minH,c,op); oMarginLbl(key,r.left,r.top-minH-16,mT+'px',c); }
    if (key==='margin-right'&&mR>0) { const minW=Math.max(mR,6); oBox(key,r.right,r.top,minW,r.height,c,op); oMarginLbl(key,r.right+4,r.top+r.height/2-8,mR+'px',c); }
    if (key==='margin-bottom'&&mB>0) { const minH=Math.max(mB,6); oBox(key,r.left,r.bottom,r.width,minH,c,op); oMarginLbl(key,r.left,r.bottom+minH+2,mB+'px',c); }
    if (key==='margin-left'&&mL>0) { const minW=Math.max(mL,6); oBox(key,r.left-minW,r.top,minW,r.height,c,op); oMarginLbl(key,r.left-minW-30,r.top+r.height/2-8,mL+'px',c); }

    if (['gap','row-gap','column-gap'].includes(key)) {
      const rects = flexItemRects(el);
      // CSS gap 값 가져오기
      const cssColGap = px(cs.columnGap) || px(cs.gap) || 0;
      const cssRowGap = px(cs.rowGap) || px(cs.gap) || 0;
      
      if (rects.length >= 2) {
        const isCol=(cs.flexDirection||'row').includes('column');
        const isWrap = cs.flexWrap && cs.flexWrap !== 'nowrap';
        const isGrid = cs.display && cs.display.includes('grid');

        if (isGrid || isWrap) {
          const tolerance = 2;

          if (key === 'column-gap' || key === 'gap') {
            const rows = [];
            for (let i = 0; i < rects.length; i++) {
              let placed = false;
              for (const row of rows) {
                if (Math.abs(rects[i].top - row[0].top) < tolerance) { row.push(rects[i]); placed = true; break; }
              }
              if (!placed) rows.push([rects[i]]);
            }
            for (const row of rows) {
              row.sort((a, b) => a.left - b.left);
              for (let i = 0; i < row.length - 1; i++) {
                const actualGap = row[i+1].left - row[i].right;
                if (actualGap > 0.5 && cssColGap > 0) {
                  // CSS gap 크기만 표시, 간격 중앙에 배치
                  const offset = Math.max(0, (actualGap - cssColGap) / 2);
                  oBox(key, row[i].right + offset, r.top, cssColGap, r.height, c, op, Math.round(cssColGap)+'px');
                }
              }
            }
          }
          if (key === 'row-gap' || key === 'gap') {
            const rows = [];
            for (let i = 0; i < rects.length; i++) {
              let placed = false;
              for (const row of rows) {
                if (Math.abs(rects[i].top - row[0].top) < tolerance) { row.push(rects[i]); placed = true; break; }
              }
              if (!placed) rows.push([rects[i]]);
            }
            if (rows.length >= 2) {
              for (let i = 0; i < rows.length - 1; i++) {
                const rowBottom = Math.max(...rows[i].map(r2 => r2.bottom));
                const nextTop = Math.min(...rows[i+1].map(r2 => r2.top));
                const actualGap = nextTop - rowBottom;
                if (actualGap > 0.5 && cssRowGap > 0) {
                  const offset = Math.max(0, (actualGap - cssRowGap) / 2);
                  oBox(key, r.left, rowBottom + offset, r.width, cssRowGap, c, op, Math.round(cssRowGap)+'px');
                }
              }
            }
          }
        } else {
          // 단순 flex (no wrap): 위치 기반 정렬 후 연속 아이템 간 갭
          if (isCol) {
            rects.sort((a, b) => a.top - b.top);
            for (let i = 0; i < rects.length - 1; i++) {
              const actualGap = rects[i+1].top - rects[i].bottom;
              if (actualGap > 0.5 && cssRowGap > 0) {
                const offset = Math.max(0, (actualGap - cssRowGap) / 2);
                oBox(key, r.left, rects[i].bottom + offset, r.width, cssRowGap, c, op, Math.round(cssRowGap)+'px');
              }
            }
          } else {
            rects.sort((a, b) => a.left - b.left);
            for (let i = 0; i < rects.length - 1; i++) {
              const actualGap = rects[i+1].left - rects[i].right;
              if (actualGap > 0.5 && cssColGap > 0) {
                const offset = Math.max(0, (actualGap - cssColGap) / 2);
                oBox(key, rects[i].right + offset, r.top, cssColGap, r.height, c, op, Math.round(cssColGap)+'px');
              }
            }
          }
        }
      }
    }

    if (key==='border'||(key.includes('border')&&key.includes('width'))) {
      if(bT>0) oBox(key,r.left,r.top,r.width,bT,c,op,bT+'px');
      if(bR>0) oBox(key,r.right-bR,r.top,bR,r.height,c,op,'');
      if(bB>0) oBox(key,r.left,r.bottom-bB,r.width,bB,c,op,'');
      if(bL>0) oBox(key,r.left,r.top,bL,r.height,c,op,'');
    }

    if (key==='border-radius'||(key.includes('border')&&key.includes('radius')))
      oOutline(key,r.left,r.top,r.width,r.height,c,op,cs.borderTopLeftRadius);

    if (key==='background-color') oBox(key,cL,cT,cW,cH,c,op,'',4);
    if (key==='box-shadow') oDashed(key,r.left-6,r.top-6,r.width+12,r.height+12,c,op,'shadow');

    if (key==='width') oDim(key,'h',r,c,op,Math.round(r.width)+'px');
    if (key==='height') oDim(key,'v',r,c,op,Math.round(r.height)+'px');

    if (['font-size','font-weight','font-family','line-height','letter-spacing','color','text-align'].includes(key)) {
      const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT); let n,f=false;
      while((n=w.nextNode())){if(!n.textContent.trim())continue;f=true;try{const rng=document.createRange();rng.selectNodeContents(n);for(const rr of rng.getClientRects())if(rr.width>0&&rr.height>0)oBox(key,rr.left,rr.top,rr.width,rr.height,c,op,'',3);}catch(e){}}
      if(!f) oBox(key,r.left,r.top,r.width,r.height,c,op,key,3);
    }

    if (['display','flex-direction','justify-content','align-items','flex-wrap','position'].includes(key)) {
      const v=cs.getPropertyValue(key);
      const d=ovMk();
      d.setAttribute('style',I({position:'fixed',left:cL+'px',top:cT+'px',width:cW+'px',height:cH+'px',border:'1.5px dashed '+c.ln,'border-radius':'3px',opacity:String(op),background:'transparent','pointer-events':'none','z-index':'2147483645','box-sizing':'border-box',margin:'0',padding:'0'}));
      const l=oLbl(`${key}: ${v}`,c.ln);
      l.setAttribute('style',l.getAttribute('style')+';position:absolute!important;top:-16px!important;left:0!important;');
      d.appendChild(l);
      visKids(el).forEach(ch=>{const cr=ch.getBoundingClientRect();const b=ovMk();b.setAttribute('style',I({position:'fixed',left:cr.left+'px',top:cr.top+'px',width:cr.width+'px',height:cr.height+'px',border:'1px solid '+c.ln+'40',background:c.ln+'08','border-radius':'2px','pointer-events':'none','z-index':'2147483644','box-sizing':'border-box',margin:'0',padding:'0'}));root.appendChild(b);});
      root.appendChild(d);
    }

    if (key==='opacity') oBox(key,r.left,r.top,r.width,r.height,c,op,'opacity:'+cs.opacity,0);
    if (key==='overflow') oOutline(key,r.left,r.top,r.width,r.height,c,op,'0');
  }

  // --- overlay helpers ---
  let _curOvTag = '';
  function ovMk() { const d=document.createElement('div'); d.setAttribute('data-dq-ov','1'); d.setAttribute('data-dq-key',_curOvTag); return d; }

  function oBox(key,x,y,w,h,c,op,label,rad) {
    if(w<=0||h<=0)return;
    const d=ovMk();
    d.setAttribute('style',I({position:'fixed',left:x+'px',top:y+'px',width:w+'px',height:h+'px',background:c.bg,border:'1px solid '+c.ln,opacity:String(op),'pointer-events':'none','z-index':'2147483645','border-radius':(rad||0)+'px','box-sizing':'border-box',margin:'0',padding:'0'}));
    if(label&&w>28&&h>14){const s=oLbl(label,c.ln);s.setAttribute('style',s.getAttribute('style')+';position:absolute!important;top:50%!important;left:50%!important;transform:translate(-50%,-50%)!important;');d.appendChild(s);}
    root.appendChild(d);
  }

  function oOutline(key,x,y,w,h,c,op,rad) {
    const d=ovMk();
    d.setAttribute('style',I({position:'fixed',left:x+'px',top:y+'px',width:w+'px',height:h+'px',border:'2px solid '+c.ln,'border-radius':rad||'0px',opacity:String(op),background:'transparent','pointer-events':'none','z-index':'2147483645','box-sizing':'border-box',margin:'0',padding:'0'}));
    root.appendChild(d);
  }

  function oDashed(key,x,y,w,h,c,op,label) {
    const d=ovMk();
    d.setAttribute('style',I({position:'fixed',left:x+'px',top:y+'px',width:w+'px',height:h+'px',border:'2px dashed '+c.ln,background:c.bg,opacity:String(op),'pointer-events':'none','z-index':'2147483645','box-sizing':'border-box',margin:'0',padding:'0'}));
    if(label){const s=oLbl(label,c.ln);s.setAttribute('style',s.getAttribute('style')+';position:absolute!important;top:-16px!important;left:4px!important;');d.appendChild(s);}
    root.appendChild(d);
  }

  function oDim(key,dir,r,c,op,label) {
    const d=ovMk();
    if(dir==='h') d.setAttribute('style',I({position:'fixed',left:r.left+'px',top:(r.bottom+4)+'px',width:r.width+'px',height:'0','border-top':'1px dashed '+c.ln,opacity:String(op),'pointer-events':'none','z-index':'2147483645',margin:'0',padding:'0'}));
    else d.setAttribute('style',I({position:'fixed',left:(r.right+4)+'px',top:r.top+'px',width:'0',height:r.height+'px','border-left':'1px dashed '+c.ln,opacity:String(op),'pointer-events':'none','z-index':'2147483645',margin:'0',padding:'0'}));
    const l=oLbl(label,c.ln);
    l.setAttribute('style',l.getAttribute('style')+';'+(dir==='h'?'position:absolute!important;top:4px!important;left:50%!important;transform:translateX(-50%)!important;':'position:absolute!important;left:6px!important;top:50%!important;transform:translateY(-50%)!important;'));
    d.appendChild(l); root.appendChild(d);
  }

  function oLbl(text,color) {
    const s=document.createElement('span');
    s.textContent=text;
    s.setAttribute('style',I({font:'600 10px/14px -apple-system,monospace',color:color,background:'rgba(255,255,255,0.92)',padding:'1px 5px','border-radius':'3px','white-space':'nowrap','pointer-events':'none','box-sizing':'border-box',display:'inline-block'}));
    return s;
  }

  function oMarginLbl(key,x,y,label,c) {
    const d=ovMk();
    d.setAttribute('style',I({position:'fixed',left:x+'px',top:y+'px','pointer-events':'none','z-index':'2147483646'}));
    const s=oLbl(label,c.ln);
    d.appendChild(s);
    root.appendChild(d);
  }

  // =====================================================
  // DOM helpers
  // =====================================================
  function mk(styles, parent) {
    const d = document.createElement('div');
    d.setAttribute('style', I({'pointer-events':'none','box-sizing':'border-box',margin:'0',padding:'0',...styles}));
    (parent || root).appendChild(d);
    return d;
  }

  function mkM(styles) {
    const d = mk(styles);
    d.setAttribute('data-dq-hov-m', '1');
    return d;
  }

  function mkLbl(text, bg, fg) {
    const s = document.createElement('span');
    s.textContent = text;
    s.setAttribute('style', I({font:'600 10px/14px -apple-system,BlinkMacSystemFont,monospace',color:fg||'#fff',background:bg||'#3B82F6',padding:'1px 6px','border-radius':'3px','white-space':'nowrap','pointer-events':'none','box-sizing':'border-box',display:'inline-block'}));
    return s;
  }

  function rmId(id) { root?.querySelectorAll('#'+id).forEach(e => { if(e._cl) e._cl(); e.remove(); }); }
  function rmAttr(attr) { root?.querySelectorAll(`[${attr}]`).forEach(e => e.remove()); }

  function elAt(x, y, evt) {
    // 1) composedPath — Shadow DOM 경계를 넘어 실제 요소 반환
    if (evt) {
      const path = evt.composedPath();
      for (const n of path) {
        if (n.nodeType === 1 && !isOwn(n)) return n;
      }
    }
    // 2) elementFromPoint + Shadow DOM 탐색 폴백
    if (root) root.style.setProperty('display','none','important');
    let el = document.elementFromPoint(x, y);
    if (root) root.style.removeProperty('display');
    // Shadow DOM 내부 탐색
    let depth = 0;
    while (el && el.shadowRoot && depth < 10) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
      depth++;
    }
    return el;
  }

  function isOwn(el) {
    if (!el) return false;
    if (el.id === 'dq-host') return true;
    // closest doesn't cross Shadow DOM boundaries, so walk up manually
    let n = el;
    while (n) {
      if (n.id === 'dq-host') return true;
      n = n.parentElement || n.parentNode?.host;
    }
    return false;
  }
  function px(v) { return parseFloat(v) || 0; }
  function visKids(el) { return [...el.children].filter(c => { const s=getComputedStyle(c); return s.display!=='none' && s.visibility!=='hidden'; }); }

  // flex/grid 아이템 rect 추출 (텍스트 노드 포함)
  function flexItemRects(el) {
    const rects = [];
    for (const node of el.childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const s = getComputedStyle(node);
        if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'absolute' || s.position === 'fixed') continue;
        rects.push(node.getBoundingClientRect());
      } else if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) {
        try {
          const range = document.createRange();
          range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) rects.push(r);
        } catch(e) {}
      }
    }
    return rects;
  }

  function mkSel(el) {
    if (el.id) return '#'+el.id;
    const p = []; let c = el;
    while (c && c !== document.body && p.length < 4) {
      let s = c.tagName.toLowerCase();
      if (typeof c.className === 'string') { const cls = c.className.split(/\s+/).filter(x => x && !x.startsWith('dq')).slice(0,2).join('.'); if (cls) s += '.'+cls; }
      p.unshift(s); c = c.parentElement;
    }
    return p.join(' > ');
  }

  boot();
})();
