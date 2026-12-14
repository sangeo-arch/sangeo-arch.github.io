# AGENTS.md — 점검 기록 앱 작업 매뉴얼 (Claude·Codex 공용)

정기 점검 현장 기록 웹 앱. 사용법은 `README.md`, 설계·사장님 결정은 `docs/설계안.md`, 진행 상황은 `HANDOFF.md`(작업 끝에 갱신). **서버(사진 이어 올리기)·로그인 대시보드는 `docs/설계-서버·대시보드.md`** 가 기준(2026-12-09 설계, 사장님 확인 뒤 만듦).

## 먼저 알 것

- **공개 저장소다(GitHub Pages 무료).** 고객 이름·주소·현장 사진·도면을 코드·문서·시험 파일에 넣지 않는다. 시험용 도면·사진은 `test-fixtures/`(깃 제외), 시험 결과는 `test-output/`(깃 제외). 예시 이름은 「한빛빌딩」처럼 지어낸 것만.
- **쓰는 사람은 연세가 많은 건축사님들이다(2026-12-09 사장님) → 화면은 최대한 단순하게.** 한 화면에 할 일 하나, 큰 단추 하나(현장 기록은 「사진 찍기」), 자주 안 쓰는 칸은 「더 적기」처럼 접어 둔다, 글자 17px·단추 높이 52px 이상(`styles.css` 맨 아래 「크게·단순하게」), 어려운 말·영어·약어 쓰지 않기, 고를 것이 많으면 미리 골라 두기(예: 위치 낱말은 층 이름으로 자동). 대시보드도 같은 원칙.
- **이 앱은 더보다가 아니라 상어건축사사무소가 쓴다(2026-12-09 사장님) — 이름·톤앤무드 모두 상어.** 화면 이름 「상어건축사사무소 · 현장 점검 기록」(홈페이지 표기대로 붙여 씀), 왼쪽 위 = 상어 마크(`public/sangeo-mark.png`) + 이름, 앱 아이콘 = 상어 마크. 색·글꼴은 상어 홈페이지(`C:/work/sangeo/sangeo-site/dist` 의 `--brand #008cc0`·`--brand-text #006f95`·`--ink #173541`·바탕 `#f8f7f2`·Noto Sans KR) 그대로 — `src/styles.css` 맨 위 `:root`. 더보다 로고·이름을 화면·내려받는 파일에 넣지 않는다. 단 저장소 이름(`theboda-inspection`)과 파일 형식 표시(`theboda-inspection-package`)는 안 보이는 내부 이름이라 그대로 둔다 — 바꾸면 휴대폰에 저장된 기록이 안 보이게 되고 예전 파일을 못 연다.
- 사용자(사장님)는 비개발자 — 화면 문구는 쉬운 한국어, 버튼은 동사로 끝나게. 화면 짜임(375px 먼저, 13px 미만 금지, 그림자·그라데이션 금지, 주 버튼 1개)은 지켜 오던 대로, 색·글꼴·표시는 상어. 더보다 v2 디자인 규칙(남색 #1a3669·Pretendard·더보다 로고)은 이 앱에 쓰지 않는다. 바다색 #008cc0 은 흰 글자 대비가 모자라 글자·주 버튼에는 짙은 #006f95 를 쓴다.
- 배포·push 는 사장님 승인 후에만. `main` push = 바로 배포된다.

## 구조

| 파일 | 하는 일 |
|---|---|
| `src/lib/types.ts` | 자료 모양(점검·층(도면)·핀·사진·녹음·지운 기록) |
| `src/lib/db.ts` | IndexedDB 저장(서버 없음). 바꿀 때마다 점검 `updatedAt` 올림 → "PC로 보내지 않은 변경" 판단 |
| `src/lib/zip.ts` | **압축 없이(STORE) 이어 붙이는 zip** 쓰기·읽기. 원본 Blob을 메모리에 복사하지 않음(사진 1GB 대비). 4GB 넘으면 오류 |
| `src/lib/pkg.ts` | 「PC로 보낼 파일」 내보내기·가져오기(합치기: id 기준, 늦게 고친 쪽, 지운 기록 반영, 번호 충돌은 그 층 맨 뒤로) |
| `src/lib/naming.ts` | 층 이름 짐작, 파일 이름 `층_번호_위치_순번` |
| `src/lib/numbering.ts` | 층마다 1부터, 다시 매기기, 가져올 때 충돌 정리 |
| `src/lib/report.ts` | 보고서 순서·경로, CSV, 복사용 표 |
| `src/lib/hwpx.ts` | **한글 2022에서 바로 여는 사진대지 .hwpx** 직접 생성(층마다 핀 평면도 + 표 번호·위치·내용·사진 파일 이름·사진, 제목 줄 반복, 쪽 넘김은 칸 단위) |
| `src/lib/hwpx-header.xml` | hwpx 틀: 한글 2022가 저장한 견본 문서의 `Contents/header.xml` 그대로. 우리 글자·문단·테두리 모양(맑은 고딕)은 `hwpx.ts` 가 뒤에 덧붙인다 |
| `src/lib/docx.ts` | 워드용 .docx 직접 생성(합친 칸 없는 표, 맑은 고딕, 한글·숫자 자동 띄어쓰기 끔). 한컴오피스에서는 한워드로 열림 |
| `src/lib/deliverables.ts` | 사무실 내려받기 묶음(핀이 있는 층만). `buildReportDoc` 이 사진을 한 번만 줄여 hwpx·docx 가 같이 쓴다 |
| `src/lib/images.ts` | 작은 그림, PDF → PNG(긴 변 4,000px, pdf.js 지연 로드), 핀 평면도 그리기 |
| `src/lib/audio.ts` | 녹음(MediaRecorder), 말로 입력(Web Speech) |
| `src/components/PlanViewer.tsx` | 확대·축소·끌기·톡(포인터 이벤트 직접 처리) |
| `vite.config.ts` | 오프라인 서비스 워커 생성(`serviceWorker()`), 개발 전용 저장 창구(`devSaveEndpoint`, `npm run dev` 에서만), 보안 규칙 메타 태그(`contentSecurityPolicy`), pdf.js 부품을 앱 안 `pdfjs/` 로(`pdfjsAssets`), `sync.config.json` 을 `__SYNC_CONFIG__` 로 |
| `sync.config.json` | **서버 주소 설정 한 곳**: 앱 주소(`appOrigin`, 서버가 허용할 출처)·배포 빌드에 넣을 서버(`build`, `none` = 서버 기능 끔)·서버별 API·로그인 주소(`profiles`). 비밀값·계정 번호·아이디는 넣지 않는다 |
| `src/shared/sync-model.ts` | 앱·서버 공용: 들어온 값 검사(id·시각 자르기·형식), 순서 무관 합치기, 읽을 때 보일지 계산, 세움터 47개 항목(`src/data/seumteo-items.v1.json`) |
| `src/lib/sync/` | 서버 올리기(휴대폰 H1~H4): `config` 설정 · `auth` 로그인(갱신 토큰 localStorage, 사용 토큰 메모리) · `http` 시간 제한 요청 · `api` API 7개 · `localdb` 「서버가 확인한 파일」(따로 DB `inspection-sync`, 서버 주소별·점검별) · `files` 보낼 파일·해시 · `uploader` 올리기 엔진·숫자 줄·「이 휴대폰에서만 지우기」 · `prior` 「지난번 지적」 받기·이 휴대폰에 보관 |
| `src/components/Login.tsx` | 「들어가기」 화면(`#/login`) |
| `src/components/Dashboard.tsx` | 사무실 화면(PC·휴대폰 — `#/d` 목록·거르기, `#/d/{점검}` 진행 상태·항목 붙이기·세움터 순서로 받기·녹음 듣기, 머리 오른쪽 위 「현장 앱 ›」). 꾸밈은 `dashboard.css`(대시보드 전용) |
| `src/lib/seumteo.ts` | 세움터 설명 한 줄·받을 파일 이름·항목 순서로 묶기(올린 자료는 `docCaption`) |
| `src/components/DashDocs.tsx` | 사무실 화면 「서류·사진 올리기」(파일 고르기·PDF 쪽 고르기·올리기 창)와 「사무실에서 올린 자료」 묶음(쪽 고르기·고치기·휴지통) |
| `src/components/DashPrior.tsx` · `DashCheck.tsx` | 사무실 화면 접는 상자 「지난번 지적」(고치기 창·붙여 넣기 → 줄) · 「받을 서류」(체크·받은 날·목록 고치기, 차례로 저장) |
| `src/components/dashUtil.ts` | 사무실 화면 공용: 파일 받기 주소 묶음·작은 그림 고르기·내려받기 |
| `src/lib/docs.ts` | 올릴 자료 준비(PDF → 쪽 JPG 긴 변 2,000px, 그림은 원본 그대로, 해시·작은 그림)·올리기 순서(알리기 → 올리기 → 만들기)·같은 파일 찾기·받을 파일 이름 |
| `src/lib/prior.ts` | 붙여 넣은 글 → 지난번 지적 줄(`3.2.2` 같은 번호 → 세움터 항목) |
| `src/lib/classify.ts` | 사무실 목록 거르기(진행 상태·연도·월·지역·건물 용도): 지역 이름 만들기(`regionOf`), 주소 ?뒤 ↔ 거르기 값, 칸마다 건수(`facet`), 「‹ 점검 목록」이 돌아갈 주소(`listPath`) |
| `server/` | AWS SAM 서버(`server/README.md` — 배포 순서·공용 아이디) + 노트북 가짜 서버(`npm run fake-server`, 배포 안 함) + 실제 서버 도구 `server/tools/`(공용 아이디 `new-shared-user.ps1` — `-PasswordOnly` 는 비밀번호 바꾸기 + 모든 기기 로그아웃, 서버 확인 `live-check.mjs`) |

## 꼭 지킬 것 (깨면 현장 기록이 사라질 수 있음)

- 사진·녹음 **원본 Blob을 바꾸거나 다시 압축하지 않는다.** 화면용은 `thumb` 따로.
- 「PC로 보낼 파일」 안 경로는 **영문·숫자(id)만**(`inspection.json`, `sheets/`, `photos/`, `thumbs/`, `audio/`). 형식을 바꾸면 `PACKAGE_VERSION` 을 올리고 예전 판 읽기를 남긴다. **지금 3**(2026-12-11: 기록의 「지난번 지적」 칸 — 이 칸을 쓴 기록이 있을 때만 3으로 나가고(`packageVersion()`), 없으면 2·1 그대로라 예전 앱과 주고받기가 안 바뀜) · 2(2026-12-09: 위치 낱말·확인 방법·사유·잰 값, 도면 없는 곳) · 1 모두 읽는다. 새 칸은 `normalize()` 에도 꼭 더한다(빠뜨리면 가져올 때 조용히 사라짐).
- **도면 없는 곳** = `Sheet.kind === 'noplan'`(빈 Blob, 0×0, 파일 없음 `file: ''`). 그림을 쓰는 곳(도면 보기·핀 평면도·docx/hwpx 평면도·썸네일)은 모두 `isNoPlan()` 으로 건너뛴다. 「그림 넣기」로 plan 이 되면 기록은 도면 가운데(0.5, 0.5)에 모인다.
- **세움터 항목(3.1.1~3.5.10)은 현장에서 고르지 않는다**(2026-12-09 사장님) — PC 대시보드에서 사진마다 붙인다. 현장 기록의 세움터용 칸은 `src/components/RecordFields.tsx`, 표·사진대지의 「내용」 글은 `src/lib/record.ts` `recordText()` 한 곳에서 만든다.
- 지울 때는 `tombstones` 에 남긴다(다른 기기에서 가져올 때 되살아나지 않게). 가져올 때는 **실제로 적용한 지운 기록만** 저장한다(이 기기에서 더 나중에 고친 것은 남기고 지운 기록도 받지 않음). 다른 점검(projectId)의 기록은 절대 건드리지 않는다.
- 가져오기는 **쓰기 전에** 모든 파일의 CRC를 확인하고, 목록(inspection.json)을 `normalize()` 로 검사한다(id·경로 형식, 그림·소리가 아닌 mime 은 `application/octet-stream`).
- 내보내기는 읽지 못한 파일만 빼고 나머지를 내보낸다(`missing`). 전부 아니면 전무로 만들지 않는다.
- 브라우저는 저장·공유가 끝났는지 알려 주지 않는다 → `lastExportedAt` 은 "파일을 만든 때"일 뿐 "PC에 도착"이 아니다. 화면 문구도 그렇게 쓰고, **이 기기에서 점검 지우기는 "PC에서 사진 N장 확인함" 체크가 있어야** 진행된다.
- 사진은 **원본을 먼저 저장**하고 작은 그림은 나중에(`setPhotoThumb`). 카메라를 열 때 `sessionStorage` 에 표시(`CAMERA_MARK`) → 브라우저가 꺼졌다 다시 열리면 안내.
- 화면이 숨겨지면(다른 앱·화면 꺼짐) 밀린 입력을 바로 저장하고 녹음은 멈춰 저장한다(녹음 조각은 메모리에만 있음). 녹음 중에는 사진 찍기를 막는다.
- 핀 수정은 `updatePin`(읽기·쓰기 한 거래) 으로만 — 위치·메모 동시 저장 시 덮어쓰기 방지.
- **부위**(2026-12-09 사장님): `Pin.parts`(벽·천정·바닥·창호·설비·기타, 여러 개, `PARTS` 순서로 저장). 화면·표 위치 글은 `locationLabel()`, 파일 이름은 `fileLocation()`(`src/lib/record.ts`) 한 곳에서. 새 칸이라 `pkg.ts normalize()`·`sync-model.ts parseFieldRequest`·`uploader.ts` 세 곳에 같이 있다.
- **사진 여러 장 = 앱 안 카메라**(`src/components/LiveCamera.tsx`, 계산은 `src/lib/camera.ts`): 미리 보기 화면 그대로 저장(Android `takePhoto()` 는 사진이 돌아가는 사례가 있어 안 씀), 방향: 화면이 돌아가 있으면(가로 화면) 그대로, 화면이 세로로 잠겨 있으면 중력 센서로 본 몸체 방향만큼 돌림(센서를 모르면 그대로) — `shotRotation`. 센서 부호는 화면 방향과 맞춰 보고 정함(`signFrom`), iPhone 은 「사진 찍기」를 누를 때 동작 센서 허락을 묻는다(`askMotionPermission`). 저장은 한 줄로(`savePhotoFiles`, 원본 먼저 — 촬영 시각·작은 그림이 실패해도 「저장됨」). 저장이 실패하거나 20초 넘게 안 끝나면 카메라 위에 「다시 저장 / 휴대폰에 내려받기」가 뜨고, 「다 찍었어요」·안드로이드 「뒤로」(같은 주소 기록을 하나 넣어 두고 `popstate` 로 잡음)·다른 앱으로 넘어가기 어느 것으로도 그냥 닫히지 않는다. 버리려면 두 번 — 내려받기를 눌러도 다 받아졌는지 앱은 모르므로 같다(아이폰은 공유 창, 그 밖은 「다운로드」에 한 장씩). 센서 부호는 한 번 본 것으로 정하지 않고 쌓아서(`signScore`). 못 쓰는 브라우저·카메라 거부면 휴대폰 카메라 앱(`capture`)으로. 가장 선명한 한 장은 「휴대폰 카메라 앱으로 찍기」. **방향·화질은 실제 안드로이드에서 확인해야 한다**(가짜 카메라로는 계산만 확인됨).
- **사무실 화면의 지우기 = 휴지통**(2026-12-09): 서버는 파일·기록을 지우지 않고 숨김 표시만(점검 = META `hidden`·`trashedAt`, 기록·사진 = `H#{kind}#{id}` 늦은 것이 이김). 휴지통은 **기한 없음** — 언제든 되살린다(검토: 30일 뒤 목록에서만 빠지면 그 뒤 휴대폰이 올린 사진이 아무 데서도 안 보임). 지운 뒤 휴대폰이 새로 올린 사진·기록은 휴지통에 「새로 올라옴」으로 알린다 — **서버가 받은 시각**(사진·기록 `recvAt`, 점검 META `fieldAt`)끼리 견준다(휴대폰 시각·찍은 시각으로 견주면 지하에서 찍고 늦게 올린 사진을 놓친다). 되살리기는 두 번 눌러도 ok. 사무실 화면의 「몇 번째 사진」은 휴지통 사진도 세어 매긴다(지워도 뒤 사진 번호가 안 바뀜). 정말 지우려면 관리자 작업. 휴대폰 기록·「모두 올라갔어요」 판단은 숨김과 상관없다.
- **건물 정보·건축물대장**(사무실 화면): `PATCH /p/{pid}/building` 이 META 의 `building`·`buildingAt` 를 바꾸고 새 파일은 `ledgerNext` 로 적는다(서버가 파일 확인(sha)을 마치면 `ledger` 로 바뀜 — 그 전까지 예전 파일을 받을 수 있게). 건물 정보가 객체가 아니면 400. 두 PC 가 동시에 저장하면 서버 시각이 늦은 쪽이 이긴다(드묾 — 진 쪽도 「저장했어요」가 뜨므로 이상하면 다시 열어 확인). 휴대폰(현장 기록)은 `ledger` 파일을 알릴 수 없다. 열 수 없는 PDF(암호 등)도 파일은 붙여 두고 칸만 직접 적는다. 휴대폰의 현장 기록(이 칸 없음)이 와도 `mergeProject` 가 남긴다. 파일 종류 `ledger`(PDF·JPG·PNG, 30MB), 올릴 때마다 새 id. PDF 글자 읽기는 `src/lib/ledger.ts`(칸 이름 → 같은 줄 다음 칸 전까지, 바로 아래 값) — 스캔·사진은 직접 적기. **고객 건축물대장은 저장소에 넣지 않는다**(시험은 지어낸 값, 실제 파일 확인은 `LEDGER_SAMPLE=<경로>`).
- **진행 상태·목록 거르기**(사무실 화면, 2026-12-09 사장님 결정 — 설계 §10): 진행 상태는 점검마다 하나, 값은 `inspect`·`report`·`delivered`(화면 글자 점검 중·보고서 작성·납품 완료 = `STAGES`, `src/shared/sync-model.ts`). **사무실 화면(`PATCH /p/{pid}/stage`)에서만 바꾼다** — 휴대폰 현장 기록은 이 칸을 보내지도 받지도 않고, `mergeProject` 가 건물 정보처럼 남긴다(`stageAt` 서버 시각이 늦은 쪽). 칸이 없으면 「점검 중」(`stageOf`). 목록 색인(PLIST)에 `stage`·`use`(주용도) 칸을 `metaExtra` 가 늘 적고, 이 칸이 없던 예전 줄은 `listItem` 이 기록(`d`)에서 읽는다. 연도·월·지역·용도는 입력 없이 저절로(`src/lib/classify.ts`): 지역 = 주소의 시·도 + 시·군·구(줄임말·옛 이름은 건축물대장 이름으로 — 「서울 중구」→「서울특별시 중구」, 세종은 시만), 없으면 「주소 없음」·「용도 없음」·「날짜 없음」. 거르기 값은 주소(`#/d?stage=…&year=…&month=…&region=…&use=…&q=…`)에 `replaceState` 로 남기고(목록 주소일 때만) 이 탭 sessionStorage 에도 기억 → 「‹ 점검 목록」·브라우저 뒤로·새로 고침 모두 같은 목록. 월은 연도를 고른 뒤에만(연도 없는 월은 주소에서 버림), 연도 칸 건수는 월을 빼고 센다. 이 PC 에서 바꾼 상태는 목록 색인이 따라올 때까지(최대 30초) 목록에 그 값을 보인다(`recentStage`). **서버를 이 판 이전으로 되돌리지 않는다** — 예전 `mergeProject` 가 `stage` 를 몰라 휴대폰 기록이 올 때마다 지운다(`server/README.md`). 꼬리표(발주처 등)는 사장님이 안 하기로 함.
- **현장 앱 ⇄ 사무실 화면 바꾸기**(2026-12-10 사장님 「앱 ⇄ 대시보드 가는 키를 로그아웃 옆에」·「대시보드도 휴대폰에서」): 머리 오른쪽 위 **맨 오른쪽** 단추 하나(`SwitchButton` 을 `TopNav` 안에, `src/components/ui.tsx`) — 처음 화면은 「사무실 화면 ›」(들어간 뒤에만), 사무실 화면(목록·점검 화면·들어가기 전 화면)은 「현장 앱 ›」. 목록 머리에는 그 왼쪽에 「휴지통」(누르면 목록 **위**에 열림)·「로그아웃(이 PC만)」. 예전 아래쪽 「올라간 점검 보기」·「처음 화면으로」는 없앰(한 곳만). 좁은 화면에서 머리 줄이 접히는 모양은 `styles.css` 맨 아래 `.topbar-nav`·`.topnav`(바꾸기 단추가 로고 옆 첫 줄, 나머지는 아래 줄, 360px 보다 좁으면 로고 아래 줄). **사무실 화면은 휴대폰(375px)에서도 쓴다** — 고칠 때 옆으로 넘치지 않는지 `scripts/dash-mobile-check.mjs` 로 본다. **휴대폰·태블릿(손가락으로만 쓰는 기기, `isTouchOnly`)에는 로그아웃 단추를 두지 않는다** — 현장 앱과 로그인을 같이 써서, 사무실 화면에서 나가면 그 휴대폰의 사진 올리기도 멈춘다(현장 앱은 1년 유지, `auth.ts`). 로그아웃은 PC에서만.
- **사무실에서 올린 자료·지난번 지적·받을 서류**(2026-12-11 사장님 「권장안대로」 — 설계 `docs/설계-서류·지난지적·확인표.md`):
  - 자료(서류·소유자 제공 사진)는 **사무실 화면에만** 둔다 — 휴대폰은 받지 않고 「PC로 보낼 파일」 zip 에 들어갈 길도 없다. 협력사에 보내는 묶음을 만들게 되면 자료는 **기본으로 뺀다**(이름·전화번호가 든 서류). 고객 서류는 저장소·시험 자료에 넣지 않는다(시험은 스크립트가 만든 PDF·그림).
  - 올리기는 두 번 부른다: `PATCH /p/{pid}/docs` `{doc, declare:true}`(알리기) → 기존 `upload-url`·`done` → `{doc}`(만들기 — 원본·쪽이 다 확인돼야, 아니면 409 `not-uploaded`). 한 번 만든 자료의 쪽·원본은 못 바꾼다(409 `pages-fixed`) — 제목·서류/소유자 제공만 고친다. 상한: 보이는 자료 100 · 쪽 300(휴지통 빼고, `too-many`) · 휴지통까지 자료 200 · 쪽 600(`too-many-all`) · 알리기만 한 원본·쪽 줄은 `decAt` 하루 안의 것 310(`too-many-loose`), 오래된 것까지 1,500(`too-many-all`) · id 겹침 409 `id`. 여러 파일을 한꺼번에 올리는 곳은 실패해도 돌던 것이 다 끝난 뒤 오류를 낸다(먼저 던지면 늦게 끝난 것이 「진행 중」 창을 다시 띄움). 파일 종류 `doc`(원본 PDF 50MB)·`page`(쪽 JPG·PNG 30MB), 쪽 작은 그림은 `thumb`.
  - 휴대폰 숫자(「사진 N/M」·「모두 올라갔어요」·「이 휴대폰에서만 지우기」)는 **현장 파일만** 센다(자료 빼고). 세움터 순서로 받기는 항목마다 현장 사진 다음에 자료 쪽(설명: 서류는 **제목만**, 소유자 제공은 `{제목} 현황(건축물소유자제공자료)` — `seumteo.ts docCaption`, 2026-12-11 사장님). **실제 고객 서류는 dev 서버에 올리지 않는다**(정식 서버 전까지 지어낸 자료만, 2026-12-11 사장님).
  - `Pin.prior`(사무실의 「지난번 지적」 하나를 눌러 시작한 기록 — `{id, tags, text}` 그때 모습)는 부위처럼 세 곳(`pkg.ts normalize()`·`sync-model.ts parseFieldRequest`·`uploader.ts`)에 있고, 서버 합치기 `mergePin` 은 한쪽에만 있어도 남긴다. 서버 `PUT /field` 답에 `priorOk` 가 없으면(예전 서버) 앱이 그 기록 수를 「서버가 받지 못한 칸」으로 센다.
  - 기록에서 따라온 항목: 사무실 화면에 보이는 항목 = `tags ∪ (기록 prior 항목 − off)`(읽을 때 계산, `E#F#{사진}`). PC 에서 빼면 `tags` 에서 지우고 `off` 에 넣는다(한 번에). 기록마다 「이 기록 사진에서 항목 빼기」.
  - **현장 앱에는 여전히 47개 항목 고르기가 없다**(12-09 결정) — 사무실이 적은 목록에서 하나를 누르면 항목이 따라올 뿐. 잘못 눌렀으면 그대로 두고 사무실에서 뺀다(기록을 지우면 사진도 지워짐).
  - 휴대폰은 「지난번 지적」을 현장 화면을 열 때(30초에 한 번까지, 모바일 데이터에서도) + 올리기 엔진(점검마다 10분)에서 `GET /p/{pid}/prior` 로 받아 `inspection-sync` 점검 상태 줄에 둔다(인터넷 없이도 보임). **서버가 `prior: null` 일 때만 지운다** — 404·이상한 답·끊김은 그대로 둔다. 이 줄을 고치는 곳은 모두 한 거래에서 읽고 고친다(다른 칸 덮지 않음).
  - 목록 저장(`PUT /prior`·`PUT /check`)은 통째로 + `base`(불러온 저장 시각) — 다르면 409 `stale`. 화면은 쓴 글을 지우지 않고 지금 목록을 보여 준다(지난번 지적), 확인표는 한 줄로 차례로 저장한다.
  - **서버를 먼저 올리고 앱 push. 서버를 이 판 이전으로 되돌리지 않는다**(예전 서버는 기록의 `prior` 를 버리고 새 경로 4개가 없다 — `server/README.md`).
- 서비스 워커는 **사용자가 「새 버전으로 다시 열기」를 눌렀을 때만** 새 판으로 바꾼다(녹음·입력 중 새로고침 금지).
- 저장은 입력을 멈추면 자동(`useDebouncedSave`), 닫을 때 `flush`. 녹음 중 닫으면 멈추고 저장.

## 확인 방법 (보고 전에 실제로 돌린다)

1. `npm test` (자동 시험) · `npx tsc --noEmit`
2. `npm run dev` → 브라우저를 375×812로 열고: 새 점검 → 도면 넣기 → 확대·축소 → 핀 → 사진·메모·녹음 → PC로 보내기.
   - 앱 안 브라우저 창에는 파일 고르기 도구가 없으므로 `test-fixtures/` 그림을 스크립트로 `input.files` 에 넣는다. 내려받기는 `/__dev_save?name=` 로 가로채 `test-output/` 에 저장해 바깥 프로그램으로 확인.
   - 다른 기기 흉내: `http://localhost:5180` 은 `127.0.0.1:5180` 과 저장소가 따로다.
3. `test-output/` 의 zip은 파이썬 `zipfile.testzip()`·윈도우 `Expand-Archive` 로, docx는 한컴오피스 2022로 열어 본다.
   - **사진대지(.hwpx)**: 개발 서버를 켠 채 `node scripts/hwpx-check.mjs` (휴대폰 → PC 흐름으로 시험 점검을 만들고 `test-output/hwpx-check/` 에 .hwpx·전부 받기 zip 저장) → 그 .hwpx 를 두 번 눌러 **한글 2022**로 열고 창 제목 끝이 「- 한글」인지(한워드 아님), 표·사진·평면도·쪽 넘김(사진 많은 칸)을 본다.
4. `npm run build && npm run preview` 후 `node scripts/offline-check.mjs` — 실제 Edge로 인터넷 끊고 다시 열기.
5. **서버 올리기·PC 화면**(가짜 서버): `npm run fake-server`(`127.0.0.1:5190`) + `npm run dev:fake` 를 켜고 `node scripts/sync-check.mjs <앱 주소>`(휴대폰 H1~H4, Edge 29개) · `node scripts/dash-check.mjs <앱 주소>`(PC P1~P4, 1366·375px, 두 PC 동시, 26개). 배포 빌드도 볼 땐 `npm run build:fake` → `npm run preview:fake`. 결과는 `test-output/sync-check/`·`test-output/dash-check/`. 실제 AWS 확인은 dev 배포 뒤(`server/README.md` 「dev 에서 꼭 실제로 확인할 것」).
5-1. **앱 안 카메라**: `npm run dev` 를 켜고 `node scripts/camera-check.mjs [앱 주소]`(Edge 가짜 카메라 — 3장 연속·눕혀 찍기 회전·부위 저장). **사무실 화면 건물 정보·휴지통**: 가짜 서버 + 가짜 모드 앱을 켜고 `LEDGER_PDF=<글자 있는 건축물대장 PDF> node scripts/dash-building-check.mjs [앱 주소]`(16개, PDF 를 안 주면 직접 적기 길만 15개). **목록 분류(진행 상태·거르기)**: 같은 준비로 `node scripts/dash-classify-check.mjs [앱 주소]`(지어낸 점검 104건을 넣고 거르기·건수·진행 상태 바꾸기·돌아와도 거르기 그대로·휴대폰 기록 뒤에도 상태 남음·375px, 40개). **사무실 자료·지난번 지적·받을 서류**: 같은 준비로 `node scripts/dash-docs-check.mjs [앱 주소]`(휴대폰 점검 → PC 지난번 지적 붙여 넣기·두 PC 겹침 → 받을 서류 빨리 두 번·목록 고치기 → PDF 쪽 고르기·JPG 올리기 → 항목 붙이기·원본 PDF 바이트·같은 파일 알림 → 휴대폰 「지난번 지적」 → 도면·도면 없는 곳에서 기록 → 사진에 항목이 따라옴·끊겨도 목록 보임 → 세움터 순서(현장 사진 다음 자료 쪽·설명·받은 파일 이름) → 기록 사진에서 항목 빼기·자료 휴지통 → 375px 넘침·13px, 53개). **현장 앱 ⇄ 사무실 화면·휴대폰에서 사무실 화면**: 같은 준비로 `node scripts/dash-mobile-check.mjs [앱 주소]`(PC 1366px·휴대폰 375px·320px 세 번: 바꾸기 단추 양쪽·자리·높이, 휴대폰은 로그아웃 없음, 처음 화면·목록·휴지통·점검 화면·사진 고른 아래 줄·항목 고르기·크게 보기·건물 정보 고치기·세움터 순서가 옆으로 넘치지 않음, 13px 미만 글자 없음, 거른 채 현장 앱에 갔다 와도 거르기 그대로, 85개).
6. **실제 서버(dev)**: `node server/tools/live-check.mjs dev --no-login`(사전 확인·CORS, 로그인 없이) · 로그인까지는 `powershell -STA -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Window -Check`(공용 아이디를 만들며 바로 확인) 또는 `node server/tools/live-check.mjs dev`(이미 있는 아이디 — 사장님 터미널 탭에서). 아이디·비밀번호는 사장님이 입력, Claude 는 보지 않음. **로그인 계정 만들기는 창 방식 하나**(전역 규칙, 2026-12-09 사장님 「매번 방식이 다르다」) — 터미널 입력·메일 임시 비밀번호·Claude 가 정한 비밀번호는 쓰지 않는다. **비밀번호 바꾸기(휴대폰을 잃었을 때 등)도 같은 창 하나**: `new-shared-user.ps1 -Stage dev -Window -PasswordOnly -Check` — 비밀번호를 바꾸자마자 그 아이디로 들어가 있던 모든 휴대폰·PC 를 로그아웃(`admin-user-global-sign-out`, 비밀번호 먼저, 사이에 다른 일 없이)하고, 새 비밀번호로 들어가 둔 토큰(흉내)이 한 번 더 로그아웃한 뒤 거절되는지와 `live-check` 를 본다. 이미 받아 둔 토큰·파일 주소는 길게는 45분쯤 더 쓰이고, 잃어버린 휴대폰 안의 기록·사진은 남는다(`server/README.md`). dev 에서도 모든 기기가 로그아웃되므로 **돌리기 전에 사장님께 여쭌다**. Claude 가 창을 띄울 때는 **백그라운드로**(기다림 시간 제한에 걸려 비밀번호를 넣는 도중에 꺼지지 않게). 로그아웃을 따로 명령줄로 치게 만들지 않는다(창에서 한 번에). 서버는 못 지우므로 돌릴 때마다 dev 에 「시험 점검(서버 확인용)」이 하나씩 남는다. 결과 `test-output/live-check/`.

## 알게 된 함정

- 주소(`useRoute`)는 화면마다 따로 듣는다 → 듣기 시작하기 전에 주소가 바뀌면 놓친다(점검을 열자마자 핀 주소로 가면 핀이 안 열림). 듣기 시작할 때 주소를 한 번 다시 읽게 고침(2026-12-09, `scripts/sync-check.mjs` 가 3번에 2번 실패하던 원인).
- **코드 정리 도구(prettier)를 저장소 파일에 돌리지 않는다**(2026-12-09): 이 저장소는 prettier 설정이 없고 작은따옴표·넓은 줄·한 줄 CSS 모양이다. 한 번 돌리면 파일 전체가 바뀌어 변경 내용이 묻힌다. 새 파일을 맞출 땐 `--single-quote --print-width 160` 정도로 그 파일만.
- 앱 안 브라우저 창(Claude 데스크톱)은 서비스 워커·클립보드 쓰기가 막혀 있다 → 오프라인은 Edge(Playwright)로, 복사는 예전 방식(execCommand)으로 되돌아가게 해 둠.
- 서버가 `Vary: Origin` 을 붙이면 모듈 스크립트가 오프라인 저장본과 안 맞는다 → `caches.match(..., { ignoreVary: true })`.
- 처음 설치 때 `controllerchange` 로 새로고침하면 첫 화면이 한 번 다시 뜬다 → 업데이트를 누른 경우에만 새로고침.
- 한글 2022는 .docx 를 직접 열지 않고 **한워드**로 넘긴다(표·사진은 그대로). 한글에서 바로 여는 건 .hwpx → `hwpx.ts`.
- hwpx: 표 뒤에 빈 문단을 두면 표가 쪽 끝에 닿을 때 빈 문단만 다음 쪽으로 가서 **빈 쪽**이 생긴다 → 표 다음은 바로 다음 층 제목(쪽 나눔).
- hwpx: 줄 배치 정보(`linesegarray`)는 빼도 한글 2022가 열 때 다시 계산한다. 문단 여백은 `hp:case` 값의 **두 배**를 `hp:default` 에 적는 게 한글 방식.
- hwpx 틀을 바꿀 땐 한글 2022로 빈 문서를 .hwpx 로 저장해 `Contents/header.xml` 을 `src/lib/hwpx-header.xml` 로 바꾸고 `npm test`(개수·id 검사). 사용자 이름이 들어가는 `content.hpf` 는 틀로 쓰지 않는다(코드가 만듦).
- 한글 자동화(COM `HWPFrame.HwpObject`)로 견본을 만들면 그림 넣기·저장 때 **보안 승인 창**이 뜬다(보안 모듈 미등록) → 화면에서 허용. PowerShell 5.1 스크립트에 한글이 있으면 **UTF-8 BOM** 으로 저장해야 한다. 한글 창은 다른 모니터에 열릴 수 있다.
- `@types/node` 가 없다 → `tests/` 에서 `node:fs` 등을 쓰면 `tsc` 가 실패한다(실제 파일 확인은 `scripts/` 로).
- docx 에 `autoSpaceDE/DN` 을 끄지 않으면 한컴에서 "지하 1 층"처럼 벌어진다.
- 이 노트북의 `python3` 는 스토어 빈 바로가기(멈춤) — 파이썬은 `C:/work/modeling/.venv/Scripts/python.exe`.
- `sed` 로 두 번 빠르게 고치면 Vite 개발 서버가 두 번째 변경을 놓칠 수 있다 → `touch` 로 다시 알림.
- 안드로이드 크롬의 공유(Web Share)는 .zip 을 받지 않는다 → 「다른 앱으로 보내기」는 아이폰에서만 보이고, 안드로이드는 「파일로 저장하기」 뒤 내 파일에서 공유.
- CSV 칸이 `= + - @` 로 시작하면 엑셀이 수식으로 읽는다 → 앞에 빈칸 하나.
- PDF 도면의 글꼴·cMap·wasm 은 앱 안 `pdfjs/` 에서 받고 **처음 쓸 때 저장**한다(크기가 커서 미리 다 받지 않음) → 한 번도 PDF를 안 넣어 본 휴대폰은 첫 PDF를 인터넷이 될 때 넣는다(스캔 PDF는 대부분 괜찮음).
- 바깥 CDN 은 쓰지 않는다(보안 규칙 CSP 가 막음). 글꼴은 `@fontsource-variable/noto-sans-kr`. 서비스 워커가 붙기 전에 받은 글꼴은 `main.tsx` `keepUsedFonts()` 가 저장(안 하면 처음 연 휴대폰이 오프라인에서 글꼴 없음).
- 노트북 시험 포트(5180·5183)를 다른 세션이 쓰고 있으면 Vite 가 다음 번호로 뜬다 → 그 주소를 `sync.config.json` `fakeAllowedOrigins` 에 더하고 가짜 서버를 다시 켠다. `npm run fake-server` 를 멈춰도 안쪽 node 가 남을 수 있다 → `node server/run-fake.mjs` 로 직접 켜고, 남은 것은 `/__test/stats` 로 확인. **가짜 서버 5190 을 다른 세션이 쓰고 있으면**(그 서버는 예전 코드라 새 경로가 없음, 남의 것이라 끄지 않는다) 환경 값 `FAKE_PORT` 로 둘째 가짜 서버를 띄운다 — 가짜 서버·`vite --mode fake`·시험 스크립트 **세 곳 모두 같은 값**: `FAKE_PORT=5191 node server/run-fake.mjs` · `FAKE_PORT=5191 npx vite --host 127.0.0.1 --port 5184 --mode fake --strictPort` · `FAKE_PORT=5191 node scripts/dash-check.mjs http://127.0.0.1:5184/`(스크립트는 `scripts/fake-profile.mjs`). 배포 빌드에는 영향 없음(가짜 모드에서만 읽음). 2026-12-09 에는 5180~5183·5186 이 모두 차 있어 `fakeAllowedOrigins` 에 5184 를 더함.
- 가짜 서버의 시험 조종(`/__test/*`)은 머리말 `x-fake-test: 1` 이 있어야 받는다(브라우저 페이지가 몰래 부르지 못하게) — 시험 스크립트에서 부를 때 꼭 붙인다.
- `sync.config.json` 에 적은 앱 주소(`appOrigin`, 가짜 서버면 `fakeAllowedOrigins`)가 아닌 곳에서 앱을 열면 서버 기능이 꺼진다(「서버가 설정되어 있지 않아요」) — 시험 주소가 바뀌면 거기에 더한다.
- Playwright `isVisible({ timeout })` 은 기다리지 않는다 → `waitFor` 로 기다리는 도우미(`seen()`)를 쓴다.
- pdf.js 6 에는 `isEvalSupported` 옵션이 없다(eval 을 안 씀).
- **SAM 배포(2026-12-09 dev)**: `template.yaml` 의 한글 주석 때문에 `sam deploy` 가 `UnicodeDecodeError` 로 멈춘다 → `PYTHONUTF8=1`. SAM 은 함수에 `AWSLambdaBasicExecutionRole`(계정 안 모든 로그에 쓰기)을 저절로 붙인다 → 함수 권한(`ApiFunctionRole`)을 직접 적고 로그는 자기 로그 묶음 하나만. S3 는 `s3:ListBucket` 이 없으면 없는 파일에 404 가 아니라 **403** 을 준다 → 처음 올리는 파일마다 서버 오류(가짜 서버로는 안 보임, 그래서 권한에 넣음). Git Bash 는 `/aws/lambda/…` 인자를 윈도우 경로로 바꾼다 → `MSYS_NO_PATHCONV=1`.
