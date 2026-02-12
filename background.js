/**
 * Design QA Tool - Background Service Worker (v6)
 *
 * v6: 스크린샷 캡처 + Jira v2 wiki markup + 첨부파일 업로드
 */

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// ── 사이드패널 연결 관리: 패널 닫힘 시 인스펙션 해제 ──
let panelPort = null;
let panelTabId = null;

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'dq-panel') return;
  panelPort = port;

  port.onMessage.addListener(msg => {
    if (msg.type === 'PANEL_TAB_ID') panelTabId = msg.tabId;
  });

  port.onDisconnect.addListener(() => {
    // 패널 닫힘 → content script에 DEACTIVATE 전송
    if (panelTabId) {
      chrome.tabs.sendMessage(panelTabId, { type: 'DQ_CMD', action: 'DEACTIVATE' }).catch(() => {});
    }
    panelPort = null;
    panelTabId = null;
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const { type, payload } = msg;
  switch (type) {
    case 'INJECT_AND_ACTIVATE':
      injectAndActivate().then(sendResponse);
      return true;
    case 'TO_CONTENT': {
      const { tabId, action, data } = payload || {};
      if (tabId) chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action, data }).catch(() => {});
      return false;
    }
    case 'READ_ANCESTOR_CSS': {
      const { tabId, depth } = payload || {};
      if (tabId) {
        chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'READ_ANCESTOR_CSS', data: { depth } })
          .then(sendResponse)
          .catch(() => sendResponse({ success: false }));
        return true;
      }
      return false;
    }
    case 'READ_CHILD_CSS': {
      const { tabId, childIdx } = payload || {};
      if (tabId) {
        chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'READ_CHILD_CSS', data: { childIdx } })
          .then(sendResponse)
          .catch(() => sendResponse({ success: false }));
        return true;
      }
      return false;
    }
    case 'CAPTURE_ELEMENT':
      handleCaptureElement(payload).then(sendResponse);
      return true;
    case 'JIRA_API':
      handleJiraAPI(payload).then(sendResponse);
      return true;
    case 'JIRA_ATTACH':
      handleJiraAttach(payload).then(sendResponse);
      return true;
    case 'JIRA_GET_PROJECTS':
      handleJiraGetProjects().then(sendResponse);
      return true;
    case 'JIRA_GET_USERS':
      handleJiraGetUsers(payload).then(sendResponse);
      return true;
    case 'JIRA_GET_ISSUE_TYPES':
      handleJiraGetIssueTypes(payload).then(sendResponse);
      return true;
    case 'JIRA_SEARCH_EPICS':
      handleJiraSearchEpics(payload).then(sendResponse);
      return true;
    case 'JIRA_SEARCH_ISSUES':
      handleJiraSearchIssues(payload).then(sendResponse);
      return true;
    case 'JIRA_GET_PRIORITIES':
      handleJiraGetPriorities().then(sendResponse);
      return true;
    case 'FETCH_CSS':
      handleFetchCSS(payload).then(sendResponse);
      return true;
  }
});

// =====================================================
// Content script injection
// =====================================================
async function injectAndActivate() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) return { ok: false, error: '활성 탭을 찾을 수 없습니다' };
  const tabId = tab.id;

  if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('about:'))
    return { ok: false, error: '이 페이지에서는 사용할 수 없습니다' };

  try {
    // 항상 전체 프레임에 주입 시도 (중복 가드가 이미 주입된 프레임은 스킵)
    console.log('[BG] 전체 프레임 주입 시도');
    try {
      await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ['content/content.css'] });
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/content.js'] });
    } catch (e) {
      // 일부 프레임 접근 불가 (chrome-extension:// 등) — 무시
      console.log('[BG] 일부 프레임 주입 실패 (무시):', e.message);
    }

    await new Promise(r => setTimeout(r, 120));
    await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'ACTIVATE' });
    return { ok: true, tabId };
  } catch (err) {
    console.error('[BG] 실패:', err);
    return { ok: false, error: err.message, tabId };
  }
}

// =====================================================
// Element screenshot capture
// =====================================================
async function handleCaptureElement(payload) {
  const { tabId, propKey, depth, childIdx } = payload;
  const nodeData = childIdx !== undefined ? { childIdx } : { depth: depth || 0 };
  try {
    // 1. 캡처 준비: propKey가 있으면 해당 속성만 표시, 없으면 모든 오버레이 숨김
    if (propKey) {
      await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'HIGHLIGHT_FOR_CAPTURE', data: { key: propKey, ...nodeData } });
    } else {
      await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'HIDE_FOR_CAPTURE', data: nodeData });
    }
    await new Promise(r => setTimeout(r, 350));

    // 2. 요소 위치 가져오기
    const bounds = await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'GET_BOUNDS', data: nodeData });
    if (!bounds) {
      await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'RESTORE_AFTER_CAPTURE' }).catch(() => {});
      await new Promise(r => setTimeout(r, 300));
      return { error: 'No element selected' };
    }

    // 3. 탭 포커스 확인 후 캡처
    const tab = await chrome.tabs.get(tabId);
    // 탭이 비활성이면 활성화 (캡처 권한 확보)
    if (!tab.active) {
      await chrome.tabs.update(tabId, { active: true });
      await new Promise(r => setTimeout(r, 150));
    }
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (capErr) {
      // activeTab 만료 시 null windowId로 재시도
      console.warn('[BG] captureVisibleTab fallback:', capErr.message);
      try {
        dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png' });
      } catch (capErr2) {
        // 최종 fallback: 탭 재활성 후 재시도
        await chrome.tabs.update(tabId, { active: true });
        await new Promise(r => setTimeout(r, 200));
        dataUrl = await chrome.tabs.captureVisibleTab(null, { format: 'png' });
      }
    }

    // 4. 캡처 완료 → 오버레이 복원 (await로 완료 대기)
    await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'RESTORE_AFTER_CAPTURE' }).catch(() => {});
    await new Promise(r => setTimeout(r, 300));

    return { dataUrl, bounds };
  } catch (err) {
    await chrome.tabs.sendMessage(tabId, { type: 'DQ_CMD', action: 'RESTORE_AFTER_CAPTURE' }).catch(() => {});
    await new Promise(r => setTimeout(r, 300));
    console.error('[BG] capture error:', err);
    return { error: err.message };
  }
}

// =====================================================
// Jira API — v2 (wiki markup)
// =====================================================
async function getJiraSettings() {
  return chrome.storage.sync.get(['jiraDomain', 'jiraEmail', 'jiraApiToken']);
}

function jiraAuth(email, token) {
  return 'Basic ' + btoa(`${email}:${token}`);
}

async function handleJiraAPI(p) {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain || !jiraEmail || !jiraApiToken) return { success: false, error: 'Jira 설정이 필요합니다.' };

    const auth = jiraAuth(jiraEmail, jiraApiToken);
    const url = `https://${jiraDomain}.atlassian.net/rest/api/2/issue`;
    const headers = { 'Authorization': auth, 'Content-Type': 'application/json', 'Accept': 'application/json' };

    const buildBody = (issueType, opts = {}) => {
      const body = {
        fields: {
          project: { key: p.projectKey },
          summary: p.summary,
          description: p.description,
          issuetype: issueType,
        }
      };
      if (p.priority && !opts.noPriority) body.fields.priority = { name: p.priority };
      if (p.assigneeId) body.fields.assignee = { accountId: p.assigneeId };
      if (p.parentKey && !opts.noParent) body.fields.parent = { key: p.parentKey };
      if (opts.epicLink) body.fields.customfield_10014 = p.parentKey;
      return body;
    };

    // 시도 순서: ID → 이름 → ID(문자열 보정)
    const attempts = [];
    if (p.issueTypeId) {
      attempts.push({ id: String(p.issueTypeId) });
      if (p.issueTypeName) attempts.push({ name: p.issueTypeName });
    } else if (p.issueTypeName) {
      attempts.push({ name: p.issueTypeName });
    } else {
      attempts.push({ name: 'Task' });
    }

    let lastError = '';
    for (const issueType of attempts) {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(buildBody(issueType)) });
      const data = await res.json();
      if (res.ok) return { success: true, key: data.key, url: `https://${jiraDomain}.atlassian.net/browse/${data.key}` };
      lastError = JSON.stringify(data.errors || data.errorMessages || data);

      // parent 에러 → 4단계 폴백
      if (p.parentKey && (
        lastError.includes('parentId') || lastError.includes('parent') ||
        lastError.includes('계층 구조') || lastError.includes('hierarchy') ||
        lastError.includes('Sub-task') || lastError.includes('subtask')
      )) {
        // 1차 폴백: Sub-task 유형으로 변환하여 parent 유지 (클래식 프로젝트)
        const subtaskType = await findSubtaskType(p.projectKey, auth, jiraDomain);
        if (subtaskType) {
          const bodySubtask = buildBody(subtaskType);
          const resS = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodySubtask) });
          const dataS = await resS.json();
          if (resS.ok) return { success: true, key: dataS.key, url: `https://${jiraDomain}.atlassian.net/browse/${dataS.key}` };
        }

        // 2차 폴백: Epic Link 커스텀 필드 (클래식 프로젝트 에픽 연결)
        const bodyEpicLink = buildBody(issueType, { noParent: true, epicLink: true });
        const res3 = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyEpicLink) });
        const data3 = await res3.json();
        if (res3.ok) return { success: true, key: data3.key, url: `https://${jiraDomain}.atlassian.net/browse/${data3.key}` };

        // 3차 폴백: parent 없이 원래 유형으로
        const bodyNoParent = buildBody(issueType, { noParent: true });
        const res4 = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyNoParent) });
        const data4 = await res4.json();
        if (res4.ok) return { success: true, key: data4.key, url: `https://${jiraDomain}.atlassian.net/browse/${data4.key}`, warn: '상위 이슈 연결 실패 — 수동 연결 필요' };
        lastError = JSON.stringify(data4.errors || data4.errorMessages || data4);
      }

      // priority 에러면 priority 제거 후 재시도
      if (lastError.includes('priority') || lastError.includes('Priority')) {
        const bodyNoPri = buildBody(issueType, { noPriority: true });
        const res2 = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyNoPri) });
        const data2 = await res2.json();
        if (res2.ok) return { success: true, key: data2.key, url: `https://${jiraDomain}.atlassian.net/browse/${data2.key}` };
        lastError = JSON.stringify(data2.errors || data2.errorMessages || data2);
      }
      // issuetype 에러가 아니면 바로 반환 (다른 원인)
      if (!lastError.includes('issuetype') && !lastError.includes('이슈 유형')) break;
    }
    return { success: false, error: lastError };
  } catch (err) { return { success: false, error: err.message }; }
}

// ── 프로젝트의 Sub-task 유형 조회 ──
let _subtaskTypeCache = {};
async function findSubtaskType(projectKey, auth, domain) {
  if (_subtaskTypeCache[projectKey]) return _subtaskTypeCache[projectKey];
  const base = `https://${domain}.atlassian.net`;
  const headers = { 'Authorization': auth, 'Accept': 'application/json' };

  // Try multiple endpoints to find subtask types
  const tryParse = async (url) => {
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) return null;
      const d = await res.json();
      const types = d.issueTypes || d.values || d;
      const arr = Array.isArray(types) ? types : (d.projects?.[0]?.issuetypes || []);
      const sub = arr.find(t => t.subtask);
      if (sub) return { id: String(sub.id) };
    } catch(e) {}
    return null;
  };

  let result = await tryParse(`${base}/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  if (!result) result = await tryParse(`${base}/rest/api/3/issue/createmeta?projectKeys=${projectKey}&expand=projects.issuetypes`);
  if (!result) result = await tryParse(`${base}/rest/api/2/issue/createmeta?projectKeys=${projectKey}&expand=projects.issuetypes`);
  // Fallback: common subtask names
  if (!result) {
    const allRes = await fetch(`${base}/rest/api/3/issuetype`, { headers }).catch(() => null);
    if (allRes?.ok) {
      const all = await allRes.json();
      const sub = all.find(t => t.subtask);
      if (sub) result = { id: String(sub.id) };
    }
  }

  if (result) _subtaskTypeCache[projectKey] = result;
  return result;
}

// =====================================================
// Jira Attachment upload
// =====================================================
async function handleJiraAttach(payload) {
  const { issueKey, imageDataUrl, filename } = payload;
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    const auth = jiraAuth(jiraEmail, jiraApiToken);

    // data URL → Blob
    const resp = await fetch(imageDataUrl);
    const blob = await resp.blob();

    const form = new FormData();
    form.append('file', blob, filename || 'dq-capture.png');

    const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/2/issue/${issueKey}/attachments`, {
      method: 'POST',
      headers: { 'Authorization': auth, 'X-Atlassian-Token': 'no-check' },
      body: form,
    });

    if (res.ok) return { success: true };
    const data = await res.json().catch(() => ({}));
    return { success: false, error: JSON.stringify(data) };
  } catch (err) { return { success: false, error: err.message }; }
}

// =====================================================
// Jira project / issue type / user lookup
// =====================================================
async function handleJiraGetIssueTypes(payload) {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false, error: 'Jira 설정 필요' };
    const auth = jiraAuth(jiraEmail, jiraApiToken);
    const pk = payload?.projectKey || '';

    const mapTypes = (arr) => {
      const seen = new Set();
      return (arr || []).filter(t => !t.subtask).map(t => ({ id: String(t.id), name: t.name })).filter(t => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      });
    };
    let types = null;

    // 1st: v3 createmeta (project-specific, newest API)
    try {
      const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issue/createmeta/${pk}/issuetypes`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (res.ok) { const d = await res.json(); types = mapTypes(d.issueTypes || d.values || d); }
    } catch(e) {}

    // 2nd: v3 createmeta (older API with expand)
    if (!types?.length) try {
      const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issue/createmeta?projectKeys=${pk}&expand=projects.issuetypes`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (res.ok) { const d = await res.json(); const proj = d.projects?.[0]; if (proj) types = mapTypes(proj.issuetypes); }
    } catch(e) {}

    // 3rd: v2 createmeta (for older Jira instances)
    if (!types?.length) try {
      const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/2/issue/createmeta?projectKeys=${pk}&expand=projects.issuetypes`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (res.ok) { const d = await res.json(); const proj = d.projects?.[0]; if (proj) types = mapTypes(proj.issuetypes); }
    } catch(e) {}

    // 4th: Get project details and filter by project's issue type scheme
    if (!types?.length) try {
      // 프로젝트 정보에서 이슈 타입 스킴 가져오기
      const projRes = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/project/${pk}`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (projRes.ok) {
        const projData = await projRes.json();
        if (projData.issueTypes?.length) {
          types = mapTypes(projData.issueTypes);
        }
      }
    } catch(e) {}

    // 5th: Issue type scheme API (Jira Cloud specific)
    if (!types?.length) try {
      // 먼저 프로젝트의 이슈 타입 스킴 ID 찾기
      const schemeRes = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issuetypescheme/project?projectId=${pk}`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (schemeRes.ok) {
        const schemeData = await schemeRes.json();
        const scheme = schemeData.values?.[0];
        if (scheme?.issueTypeScheme?.id) {
          // 스킴에 속한 이슈 타입 가져오기
          const itemsRes = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issuetypescheme/${scheme.issueTypeScheme.id}/mapping`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
          if (itemsRes.ok) {
            const itemsData = await itemsRes.json();
            const typeIds = itemsData.values?.map(v => v.issueTypeId) || [];
            if (typeIds.length) {
              // 이슈 타입 ID로 상세 정보 가져오기
              const allTypesRes = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issuetype`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
              if (allTypesRes.ok) {
                const allTypes = await allTypesRes.json();
                const filtered = allTypes.filter(t => typeIds.includes(String(t.id)));
                types = mapTypes(filtered);
              }
            }
          }
        }
      }
    } catch(e) {}

    // 6th fallback: all issue types (may include types not valid for this project)
    if (!types?.length) try {
      const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/issuetype`, { headers: { 'Authorization': auth, 'Accept': 'application/json' } });
      if (res.ok) { const d = await res.json(); types = mapTypes(d); }
    } catch(e) {}

    return types?.length ? { success: true, issueTypes: types } : { success: false, error: '이슈 유형을 불러올 수 없습니다' };
  } catch (err) { return { success: false, error: err.message }; }
}

async function handleJiraGetProjects() {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false, error: 'Jira 설정 필요' };
    const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/project/search?maxResults=50`, { headers: { 'Authorization': jiraAuth(jiraEmail, jiraApiToken), 'Accept': 'application/json' } });
    const data = await res.json();
    if (res.ok) return { success: true, projects: (data.values || []).map(p => ({ key: p.key, name: p.name })) };
    return { success: false };
  } catch (err) { return { success: false, error: err.message }; }
}

async function handleJiraGetUsers(payload) {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false };
    const pk = payload?.projectKey || '';
    const query = payload?.query || '';
    let url = `https://${jiraDomain}.atlassian.net/rest/api/3/user/assignable/search?project=${pk}&maxResults=50`;
    if (query) url += `&query=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { 'Authorization': jiraAuth(jiraEmail, jiraApiToken), 'Accept': 'application/json' } });
    const data = await res.json();
    if (res.ok) return { success: true, users: data.map(u => ({ accountId: u.accountId, displayName: u.displayName })) };
    return { success: false };
  } catch (err) { return { success: false, error: err.message }; }
}

async function handleJiraSearchEpics(payload) {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false, error: 'Jira 설정 필요' };
    const auth = jiraAuth(jiraEmail, jiraApiToken);
    const pk = payload?.projectKey || '';
    const startAt = payload?.startAt || 0;
    const maxResults = 50; // 속도 개선: 200 → 50
    if (!pk) return { success: false, error: '프로젝트 키 없음' };

    const base = `https://${jiraDomain}.atlassian.net`;

    const mapIssues = (issues) => (issues || []).map(i => ({
      key: i.key,
      summary: i.fields?.summary || '',
      status: i.fields?.status?.name || '',
      type: i.fields?.issuetype?.name || '',
    }));

    const headers = { 'Authorization': auth, 'Accept': 'application/json' };
    const headersJson = { ...headers, 'Content-Type': 'application/json' };
    const jql = `project = ${pk} ORDER BY updated DESC`;

    // 병렬 API 호출 - 첫 번째 성공한 것 사용
    const tryFetch = async (name, fetchFn) => {
      try {
        const res = await fetchFn();
        if (res.ok) {
          const body = await res.json();
          const issues = mapIssues(body.issues);
          return { success: true, issues, total: body.total || 0, startAt, _via: name };
        }
      } catch(e) {}
      return null;
    };

    // 병렬로 3개 API 시도
    const results = await Promise.all([
      tryFetch('jql', () => fetch(`${base}/rest/api/3/search/jql`, {
        method: 'POST', headers: headersJson,
        body: JSON.stringify({ jql, startAt, maxResults, fields: ['summary','issuetype','status'] })
      })),
      tryFetch('v2', () => fetch(`${base}/rest/api/2/search?jql=${encodeURIComponent(jql)}&startAt=${startAt}&maxResults=${maxResults}&fields=summary,issuetype,status`, { headers })),
      tryFetch('v3', () => fetch(`${base}/rest/api/3/search`, {
        method: 'POST', headers: headersJson,
        body: JSON.stringify({ jql, startAt, maxResults, fields: ['summary','issuetype','status'] })
      })),
    ]);

    // 첫 번째 성공한 결과 반환
    for (const r of results) {
      if (r?.success) return r;
    }

    // Fallback: Agile Board API (search 410인 환경에서도 작동)
    try {
      const boardRes = await fetch(`${base}/rest/agile/1.0/board?projectKeyOrId=${pk}&maxResults=1`, { headers });
      if (boardRes.ok) {
        const boardData = await boardRes.json();
        const boardId = boardData.values?.[0]?.id;
        if (boardId) {
          const issRes = await fetch(`${base}/rest/agile/1.0/board/${boardId}/issue?startAt=${startAt}&maxResults=${maxResults}&fields=summary,issuetype,status`, { headers });
          if (issRes.ok) {
            const body = await issRes.json();
            const issues = mapIssues(body.issues);
            return { success: true, issues, total: body.total || 0, startAt, _via: 'agile' };
          }
        }
      }
    } catch(e) {}

    return { success: true, issues: [], total: 0, startAt };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// =====================================================
// Real-time issue search (by key or text) — 직접 조회 우선
// =====================================================
async function handleJiraSearchIssues(payload) {
  const debug = [];
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false, _debug: 'no-domain' };
    const auth = jiraAuth(jiraEmail, jiraApiToken);
    const pk = payload?.projectKey || '';
    const q = (payload?.query || '').trim();
    if (!q) return { success: true, issues: [], _debug: 'empty' };

    const base = `https://${jiraDomain}.atlassian.net`;
    const hdr = { 'Authorization': auth, 'Accept': 'application/json' };
    const hdrJson = { ...hdr, 'Content-Type': 'application/json' };

    const mapOne = (i) => ({
      key: i.key, summary: i.fields?.summary || '',
      status: i.fields?.status?.name || '', type: i.fields?.issuetype?.name || '',
    });

    // 입력 패턴 분석
    const isFullKey = /^[A-Z][A-Z0-9]+-\d+$/i.test(q);       // DEMO-409
    const isNumberOnly = /^\d+$/.test(q);                      // 409
    const isPartialKey = /^[A-Z]+-?\d*$/i.test(q);            // DEMO- or DEMO-4

    // 시도할 이슈 키 목록
    const keysToTry = [];
    if (isFullKey) keysToTry.push(q.toUpperCase());
    if (isNumberOnly && pk) keysToTry.push(`${pk}-${q}`);      // 409 → DEMO-409
    if (isPartialKey && !isFullKey && pk) {
      // DEMO-4 같은 부분 키는 직접 조회 불가, 아래 검색으로
    }

    debug.push(`q=${q}`, `pk=${pk}`, isFullKey ? 'fullKey' : isNumberOnly ? 'numOnly' : 'text');

    // ── 1. 직접 이슈 조회 (가장 확실, 병렬) ──
    if (keysToTry.length) {
      const tryDirect = async (key) => {
        for (const ver of ['2', '3']) {
          try {
            const res = await fetch(`${base}/rest/api/${ver}/issue/${key}?fields=summary,issuetype,status`, { headers: hdr });
            if (res.ok) {
              const issue = await res.json();
              if (issue?.key) return mapOne(issue);
            }
            if (res.status !== 404) break;
          } catch(e) {}
        }
        return null;
      };
      const directResults = await Promise.all(keysToTry.map(tryDirect));
      const found = directResults.find(Boolean);
      if (found) return { success: true, issues: [found], _debug: debug.join('|') };
    }

    // ── 2. Issue Picker API (텍스트/부분검색에 강함) ──
    try {
      const pickerQ = isNumberOnly && pk ? `${pk}-${q}` : q;
      const pickerUrl = pk
        ? `${base}/rest/api/2/issue/picker?query=${encodeURIComponent(pickerQ)}&currentProjectId=${pk}&showSubTasks=false`
        : `${base}/rest/api/2/issue/picker?query=${encodeURIComponent(pickerQ)}&showSubTasks=false`;
      const res = await fetch(pickerUrl, { headers: hdr });
      debug.push(`picker:${res.status}`);
      if (res.ok) {
        const d = await res.json();
        const allSections = [...(d.sections || [])];
        const keys = [];
        for (const sec of allSections) {
          for (const iss of (sec.issues || [])) {
            if (iss.key && !keys.includes(iss.key)) keys.push(iss.key);
          }
        }
        debug.push(`picker-keys:${keys.length}`);
        if (keys.length) {
          // picker는 summary 없이 key만 줌 → 병렬로 상세 조회
          const fetchIssue = async (k) => {
            try {
              const r2 = await fetch(`${base}/rest/api/2/issue/${k}?fields=summary,issuetype,status`, { headers: hdr });
              if (r2.ok) { const iss = await r2.json(); if (iss?.key) return mapOne(iss); }
            } catch(e) {}
            return null;
          };
          const results = await Promise.all(keys.slice(0, 10).map(fetchIssue));
          const issues = results.filter(Boolean);
          if (issues.length) return { success: true, issues, _debug: debug.join('|') };
        }
      }
    } catch(e) { debug.push(`picker-ex`); }

    // ── 3. JQL 검색 (POST v3/search/jql → POST v3/search → GET v2) ──
    if (!isNumberOnly) {
      const jql = isFullKey
        ? `key = "${q.toUpperCase()}"`
        : (pk ? `project = ${pk} AND summary ~ "${q}" ORDER BY updated DESC` : `summary ~ "${q}" ORDER BY updated DESC`);

      // POST /search/jql (최신 Jira Cloud)
      try {
        const res = await fetch(`${base}/rest/api/3/search/jql`, {
          method: 'POST', headers: hdrJson,
          body: JSON.stringify({ jql, maxResults: 20, fields: ['summary','issuetype','status'] }),
        });
        debug.push(`jql-v3:${res.status}`);
        if (res.ok) {
          const d = await res.json();
          if (d?.issues?.length) return { success: true, issues: d.issues.map(mapOne), _debug: debug.join('|') };
        }
      } catch(e) { debug.push(`jql-v3-ex`); }

      // POST /search (구 엔드포인트)
      try {
        const res = await fetch(`${base}/rest/api/3/search`, {
          method: 'POST', headers: hdrJson,
          body: JSON.stringify({ jql, maxResults: 20, fields: ['summary','issuetype','status'] }),
        });
        debug.push(`post-v3:${res.status}`);
        if (res.ok) {
          const d = await res.json();
          if (d?.issues?.length) return { success: true, issues: d.issues.map(mapOne), _debug: debug.join('|') };
        }
      } catch(e) { debug.push(`post-v3-ex`); }
    }

    debug.push('no-results');
    return { success: true, issues: [], _debug: debug.join('|') };
  } catch (err) {
    return { success: false, error: err.message, _debug: debug.join('|') + '|FATAL:' + err.message };
  }
}

// =====================================================
// Jira priorities (API에서 로드)
// =====================================================
async function handleJiraGetPriorities() {
  try {
    const { jiraDomain, jiraEmail, jiraApiToken } = await getJiraSettings();
    if (!jiraDomain) return { success: false };
    const auth = jiraAuth(jiraEmail, jiraApiToken);
    const res = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/3/priority`, {
      headers: { 'Authorization': auth, 'Accept': 'application/json' }
    });
    if (res.ok) {
      const data = await res.json();
      const priorities = (data || []).map(p => ({ id: String(p.id), name: p.name }));
      return { success: true, priorities };
    }
    // v2 폴백
    const res2 = await fetch(`https://${jiraDomain}.atlassian.net/rest/api/2/priority`, {
      headers: { 'Authorization': auth, 'Accept': 'application/json' }
    });
    if (res2.ok) {
      const data = await res2.json();
      const priorities = (data || []).map(p => ({ id: String(p.id), name: p.name }));
      return { success: true, priorities };
    }
    return { success: false };
  } catch (err) { return { success: false, error: err.message }; }
}

// =====================================================
// Fetch cross-origin CSS for token extraction
// =====================================================
async function handleFetchCSS(payload) {
  try {
    const url = payload?.url;
    if (!url) return { text: null };
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return { text: null };
    const text = await res.text();
    // 최대 500KB만 (너무 큰 CSS는 성능 이슈)
    return { text: text.length > 512000 ? text.substring(0, 512000) : text };
  } catch (e) {
    console.log('[BG] CSS fetch failed:', e.message);
    return { text: null };
  }
}
