// 도메인 정리: 어떤 형식으로 입력하든 subdomain만 추출
// "imweb" | "imweb.atlassian.net" | "https://imweb.atlassian.net" → "imweb"
function parseDomain(raw) {
  let d = raw.trim();
  d = d.replace(/^https?:\/\//, '');
  d = d.replace(/\/.*$/, '');
  d = d.replace(/\.atlassian\.net$/i, '');
  return d;
}

// 저장된 설정 불러오기
chrome.storage.sync.get(['jiraDomain', 'jiraEmail', 'jiraApiToken'], (result) => {
  if (result.jiraDomain) document.getElementById('jira-domain').value = result.jiraDomain;
  if (result.jiraEmail) document.getElementById('jira-email').value = result.jiraEmail;
  if (result.jiraApiToken) document.getElementById('jira-token').value = result.jiraApiToken;
});

// 저장
document.getElementById('btn-save').addEventListener('click', () => {
  const domain = parseDomain(document.getElementById('jira-domain').value);
  const email = document.getElementById('jira-email').value.trim();
  const token = document.getElementById('jira-token').value.trim();

  if (!domain || !email || !token) {
    showStatus('모든 필드를 입력해주세요', 'error');
    return;
  }

  document.getElementById('jira-domain').value = domain;

  chrome.storage.sync.set({
    jiraDomain: domain,
    jiraEmail: email,
    jiraApiToken: token,
  }, () => {
    showStatus('✓ 저장되었습니다', 'success');
  });
});

// 연결 테스트
document.getElementById('btn-test').addEventListener('click', async () => {
  const domain = parseDomain(document.getElementById('jira-domain').value);
  const email = document.getElementById('jira-email').value.trim();
  const token = document.getElementById('jira-token').value.trim();

  if (!domain || !email || !token) {
    showStatus('모든 필드를 입력해주세요', 'error');
    return;
  }

  document.getElementById('jira-domain').value = domain;
  showStatus('연결 테스트 중...', 'success');

  try {
    const authHeader = 'Basic ' + btoa(email + ':' + token);
    const response = await fetch(
      `https://${domain}.atlassian.net/rest/api/3/myself`,
      {
        headers: {
          'Authorization': authHeader,
          'Accept': 'application/json',
        },
      }
    );

    if (response.ok) {
      const data = await response.json();
      showStatus(`✓ 연결 성공! (${data.displayName})`, 'success');
    } else {
      showStatus(`✗ 연결 실패 (${response.status}: ${response.statusText})`, 'error');
    }
  } catch (err) {
    showStatus(`✗ 연결 실패: ${err.message}`, 'error');
  }
});

function showStatus(msg, type) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = `status ${type}`;
}
