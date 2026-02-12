# Design QA Tool — Chrome Extension

디자이너가 개발된 화면의 CSS를 검사하고, 디자인과 다른 부분을 Jira 티켓으로 등록하는 크롬 익스텐션입니다.

---

## 설치 방법

### 1. 크롬에서 개발자 모드로 설치

1. Chrome 주소창에 `chrome://extensions` 입력
2. 우측 상단 **개발자 모드** 토글 ON
3. **압축해제된 확장 프로그램을 로드합니다** 클릭
4. 이 폴더(`design-qa-extension`)를 선택

### 2. Jira 연동 설정

1. 설치된 익스텐션 아이콘 우클릭 → **옵션**
2. Jira 도메인, 이메일, API 토큰 입력
3. **연결 테스트**로 확인 후 **저장**

> API 토큰은 [Atlassian 계정 설정](https://id.atlassian.com/manage-profile/security/api-tokens)에서 생성합니다.

---

## 사용 방법

### Step 1: 요소 선택
1. 검사할 웹 페이지에서 **익스텐션 아이콘 클릭** → 사이드 패널 열림
2. **인스펙션 시작** 클릭
3. 페이지의 요소에 마우스를 올리면 **파란색 아웃라인 + 크기 정보** 표시
4. 요소를 **클릭**해서 선택

### Step 2: 드릴다운 (세부 요소 선택)
- 요소 선택 후, 그 안의 **자식 요소를 다시 클릭**하면 더 깊은 요소로 이동
- 예: 카드 컨테이너 → 텍스트 영역 → 개별 텍스트
- 사이드 패널 상단의 **경로(breadcrumb)**로 현재 위치 확인
- **↑ 상위** 버튼 또는 **ESC**로 상위 요소로 이동

### Step 3: CSS 속성 확인 & 오버레이
- 선택된 요소의 CSS 속성이 카테고리별로 표시됨
- 속성에 **마우스를 올리면** 해당 영역에 정확한 오버레이 표시:
  - 🟢 **Padding** → 패딩 영역만 초록색
  - 🟠 **Margin** → 마진 영역만 주황색  
  - 🟣 **Gap** → 자식 요소 사이 간격만 보라색
  - 🔵 **Layout** → flex 컨테이너 + 자식 박스 표시
  - 🩷 **Typography** → 텍스트 노드만 핑크색
  - 🟡 **Border** → 테두리 영역만 노란색
  - 🩵 **Size** → 치수 인디케이터 (화살표)

### Step 4: 변경사항 체크 & 입력
1. 디자인과 다른 속성의 **체크박스 클릭** → 오버레이 고정
2. 하단에 나타나는 인풋에 **변경되어야 할 값 입력**
3. **다중 선택 가능** — 여러 속성 동시 체크

### Step 5: Jira 티켓 생성
1. **지라 티켓 생성 →** 클릭
2. 프로젝트, 이슈 유형, 우선순위, 할당 유저 설정 (모든 티켓에 동일 적용)
3. **이슈 등록** 클릭
4. 체크한 속성별로 **개별 Jira 티켓 자동 생성**

### 생성되는 Jira 티켓 내용
- **제목**: `[Design QA] .선택자 — 속성명 변경 요청`
- **설명**: 현재값 / 변경 요청값 비교 테이블 + 대상 요소 셀렉터 + 페이지 URL

---

## 프로젝트 구조

```
design-qa-extension/
├── manifest.json          # Extension 설정
├── background.js          # Service Worker (메시지 중계, Jira API)
├── content/
│   ├── content.js         # DOM 검사, 오버레이 렌더링 (핵심)
│   └── content.css        # 오버레이 스타일
├── sidepanel/
│   ├── sidepanel.html     # 사이드 패널 UI
│   ├── sidepanel.js       # 패널 로직
│   └── sidepanel.css      # 패널 스타일
├── options/
│   └── options.html       # Jira 설정 페이지
└── README.md
```

---

## 핵심 기술

- **`getComputedStyle()`** — 실제 렌더링된 CSS 값 정확히 읽기
- **`getBoundingClientRect()`** — 요소 위치/크기 기반 정확한 오버레이
- **CSS 변수 역추적** — `var(--token)` 형태의 원본 변수명 표시 시도
- **Range API** — 텍스트 노드만 정확히 하이라이트
- **Chrome Side Panel API** — 페이지와 함께 동작하는 패널 UI
- **Jira REST API v3** — ADF 포맷으로 구조화된 이슈 설명

---

## 향후 개선 사항

- [ ] 오버레이 상태의 스크린샷 자동 캡처 & Jira 첨부
- [ ] 디자인 토큰 매핑 (Figma Variables ↔ CSS Variables 연동)
- [ ] 다크모드 지원
- [ ] Figma 플러그인 연동 (디자인 스펙 자동 비교)
- [ ] 에픽/스프린트 자동 지정
- [ ] 팀원별 자주 쓰는 설정 프리셋

---

## 문제 해결

### 오버레이가 안 보여요
- 페이지 새로고침 후 다시 시도
- 팝업 차단이나 Content Security Policy 확인

### Jira 연결이 안 돼요
- 옵션 페이지에서 **연결 테스트** 실행
- API 토큰이 만료되지 않았는지 확인
- 도메인 입력 시 `.atlassian.net` 제외하고 앞부분만 입력

### 선택이 안 되는 요소가 있어요
- `pointer-events: none`이 설정된 요소는 선택 불가
- `iframe` 내부 요소는 현재 미지원
