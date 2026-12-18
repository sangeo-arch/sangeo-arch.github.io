# 서버 — 사진 이어 올리기 + PC 대시보드 (sangeo-inspection)

설계 기준: `../docs/설계-서버·대시보드.md`. 이 폴더는 AWS SAM 틀 + 함수 1개(Node 22, arm64).

| 파일 | 하는 일 |
|---|---|
| `template.yaml` | 버킷(공개 금지·버전 보관·https 만)·표(지우기 보호·35일 되돌리기)·로그인(공용 아이디, 스스로 가입 막음)·API 16개(메서드마다 따로)·함수 권한(**지우기 권한 없음**) |
| `src/app.ts` | 함수 본체(API 16개 — 2026-12-09 건물 정보·휴지통 4개, 진행 상태 1개, 2026-12-11 사무실 자료·지난번 지적·받을 서류 4개 더함). AWS 를 모르고 `ports.ts` 창구만 씀 |
| `src/aws.ts` | 실제 창구(DynamoDB·S3 서명 주소) |
| `src/memory.ts` | 가짜 표·가짜 S3(자동 시험·가짜 서버용) |
| `src/fake-server.ts` | 노트북 시험용 가짜 서버(가짜 로그인 + API + S3) — **배포하지 않는다** |
| `tools/new-shared-user.ps1` | 실제 서버(dev·prod)에 공용 아이디 만들기·비밀번호 바꾸기 + 모든 기기 로그아웃(사장님이 그 창에서 입력) |
| `tools/live-check.mjs` | 실제 서버 확인 1~4·6·7(아래 「dev 에서 꼭 실제로 확인할 것」). 로그인 없이 1번만: `node server/tools/live-check.mjs dev --no-login` |
| `../src/shared/sync-model.ts` | 앱과 같이 쓰는 검사·합치기·「읽을 때 보일지 계산」 |
| `tests/` | 자동 시험(루트에서 `npm test` 로 같이 돈다) |

## 노트북에서

```powershell
npm install          # 이 폴더에서 한 번(AWS 부품·타입)
npm run typecheck    # 서버 타입 검사
npm run build        # dist/handler.js (Lambda 묶음)
```

가짜 서버(로그인 + API + 가짜 S3, `http://127.0.0.1:5190`): 저장소 맨 위에서 `npm run fake-server`. 가짜 아이디·비밀번호는 시험용 값(`tester` / `fake-password-1234`, 바꾸려면 환경 값 `FAKE_USER`·`FAKE_PASS`).

## 배포(§6 5단계 dev — 2026-12-09 끝남, 6단계 prod는 사장님 승인 뒤)

> **어디서**: 처음엔 「데스크톱에서만」이었으나 **사장님 결정(2026-12-09) 「데스크톱이 아니라 여기서 그냥 이어서」 → 노트북에서도 배포한다** — 전역 규칙도 같은 날 「무거운 작업은 데스크톱, 가벼운 작업·AWS 배포(사장님 허락 시)는 노트북에서도」로 바뀜. 노트북에 AWS 자격(`default` 프로필, 지역 ap-northeast-2)이 있다. 자격이 가리키는 곳은 **더보다 계정**이라 다른 스택(`theboda-*`·`chaebi-design-*`·amplify·`CDKToolkit`)이 같이 있다 → 아래 순서대로 **바뀌는 목록을 먼저 보고**, 그 스택들은 절대 바꾸지 않는다. `aws-sam-cli-managed-default`(배포용 버킷)는 다른 프로젝트와 같이 쓰므로 쓰기만 한다. 두 PC에서 동시에 배포하지 않는다.
> 비밀값이 찍히는 명령(`aws configure list`, 환경 값 통째 출력)은 쓰지 않는다. 계정 번호는 저장소·문서·채팅에 적지 않는다.

```powershell
cd server
npm ci
npm run build
$env:PYTHONUTF8 = '1'   # 없으면 SAM 이 한글 주석 때문에 template.yaml 을 못 읽음(UnicodeDecodeError)
sam validate --lint --region ap-northeast-2
# 1) 실행하지 않고 바뀌는 목록만 만든다
sam deploy --stack-name sangeo-inspection-dev --region ap-northeast-2 --resolve-s3 --capabilities CAPABILITY_IAM --no-execute-changeset --parameter-overrides Stage=dev AllowedOrigins=https://sangeo-arch.github.io --tags project=sangeo-inspection
```

2) 화면에 나온 바뀌는 목록과 `aws cloudformation get-template --change-set-name <위 끝줄의 arn> --stack-name sangeo-inspection-dev --template-stage Processed` 를 본다. **멈출 것**: 이 스택 밖 자원, 이름이 `sangeo-inspection-` 이 아닌 자원(표·버킷처럼 CloudFormation 이 이름을 지은 것은 「이 스택 안의 자원인지」로 본다), 바꿔치기(Replacement)·지우기(Remove), 함수 코드(`ApiFunction` 의 `Code`)·API 경로 목록(`HttpApi` 의 `Body` paths) 밖의 고치기(Modify), 계정 전체에 걸리는 권한(대상 `*`, AWS 관리 정책 — 예: SAM 이 저절로 붙이는 `AWSLambdaBasicExecutionRole`, 그래서 `template.yaml` 은 권한을 직접 적는다).
3) 별도 검토 에이전트(또는 Codex)에게 바뀌는 목록과 `template.yaml` 을 적대적으로 보게 한다(권한 범위·버킷 공개·지우기 권한).
4) `aws cloudformation execute-change-set --change-set-name <arn>` → `aws cloudformation wait stack-create-complete --stack-name sangeo-inspection-dev`(고칠 때는 `stack-update-complete`).

- 계정 번호가 들어가는 `samconfig.toml` 은 만들지 않는다(만들면 깃 제외). 매번 위 명령을 그대로 쓴다.
- Git Bash 에서 `/aws/lambda/…` 같은 인자는 윈도우 경로로 바뀐다 → `MSYS_NO_PATHCONV=1` 을 붙이거나 PowerShell 에서.
- 배포가 끝나면 출력(Outputs)의 `ApiUrl`·`AuthUrl`·`ClientId`·`FileOrigin` 을 `../sync.config.json` 의 `profiles.dev`(또는 `prod`)에 적고, `"build"` 를 그 이름으로 바꾼다(앱 빌드에 들어가고 CSP 도 같이 바뀜). 이 값들은 비밀이 아니다(앱 안에 그대로 보임). 계정 번호·아이디·비밀번호는 적지 않는다. **`build` 를 바꾼 판을 main 에 합쳐 push 하면 공개 앱이 그 서버를 쓴다 → 사장님 승인 뒤에만.**
- **dev 지금 상태(2026-12-19 아침)**: 스택 `sangeo-inspection-dev` UPDATE_COMPLETE(12-09 밤 건물 정보·휴지통 경로 4개, 12-10 아침 진행 상태 경로 1개, 12-14 사무실 자료·지난번 지적·받을 서류 경로 4개 더함, 12-19 함수 코드만 — 아래 「2026-12-19 판」 — 같은 절차: 바뀌는 목록 → 검토 → 실행. 고칠 때는 `wait stack-update-complete`), 출력값은 `sync.config.json` `profiles.dev`, 공용 아이디는 사장님이 만듦(아래 도구).
- **서버를 예전 판으로 되돌리지 않는다**(2026-12-09 진행 상태부터, 건물 정보도 같음): 예전 함수의 `mergeProject` 는 새 칸(`stage`·`stageAt`)을 몰라, 되돌린 뒤 휴대폰 기록이 오는 점검마다 그 칸이 지워진다(진행 상태가 「점검 중」으로 돌아감). 예전 함수는 목록 색인의 `stage`·`use` 칸도 고치지 않아, 그 뒤 새 판을 다시 올리면 목록과 점검 화면의 상태가 그 점검이 다시 저장될 때까지 다르게 보일 수 있다. 문제가 생기면 고친 판을 다시 올린다. 지워졌으면 위 「35일 되돌리기」로 찾는다.
  - 2026-12-11 판부터 더: 예전 함수는 휴대폰 기록의 「지난번 지적」 칸(`prior`)을 버리고(그 기록 사진에 항목이 저절로 안 붙음), 사무실 자료·지난번 지적·받을 서류 경로 4개가 없어 사무실 화면의 그 칸들이 사라진다(자료 줄 `D#`·`PRIOR`·`CHECK` 는 표에 그대로 남음 — 새 판을 다시 올리면 보임). 새 앱은 서버 답에 `priorOk` 가 없으면 그 기록 수를 「서버가 받지 못한 칸」으로 세어 휴대폰에 알린다.
- **2026-12-19 판**(빠른 시계 기록의 서버 시각 기억 · `floor-` 지운 기록 무시 · 서버 입력 검사 보강): 템플릿은 그대로, 함수 코드만 바뀐다 → 바뀌는 목록에 `ApiFunction` 의 `Code` 말고 다른 것이 나오면 멈춘다. 서버 먼저(앱 쪽은 공용 코드만 바뀌어 순서 상관 적음). **바로 앞 판(12-14)으로 되돌려도 괜찮다** — 고친 세 가지만 없어지고, 줄에 남은 기억 칸 `fut`(「판 시각:처음 받은 서버 시각」 글자 목록)은 예전 판이 건드리지 않는다. 다시 이 판을 올리면 그 기억을 그대로 쓴다. 배포 전에 빠른 시계로 올라온 기록은 기억이 없어, 배포 뒤 사무실 옮김이 한 번 더 되돌아갈 수 있다(다시 옮기면 남음). 새 줄을 만드는 요청이 한 점검 줄 수 상한(`ROWS_MAX`)을 넘기면 409 `too-many-rows`(휴대폰은 나중에 다시 보냄).
- **2026-12-11 판 올리는 순서: 서버 먼저, 그다음 앱 push.** 앱이 먼저 나가면 그사이 휴대폰이 올린 「지난번 지적」 칸이 예전 서버에서 버려진다(위 `priorOk` 로 휴대폰에 「받지 못한 칸」이 뜸).
- **사무실 자료 올리기는 두 번**(`PATCH /p/{pid}/docs`): `{doc, declare:true}` 로 파일만 알리고 → 기존 `upload-url`·`done` 으로 올린 뒤 → `{doc}` 로 만든다(파일이 다 확인돼야, 아니면 409 `not-uploaded`). 끊긴 올리기는 「알린 파일」만 남고 화면에 빈 자료가 생기지 않는다. 자료 파일(`doc`·`page`)도 버킷 `p/*` 아래라 함수 권한은 그대로.

### 공용 아이디 만들기·비밀번호 바꾸기 — `tools/new-shared-user.ps1`

**기본은 창 방식**(전역 규칙 「로그인 계정 만들기」 — 2026-12-09 사장님 「매번 방식이 다르다」): Claude 가 아래 첫 줄을 띄우면 사장님 화면에 창이 뜬다. 아이디는 짐작하기 어려운 것으로 미리 채워져 있고(바꿔도 됨), 사장님은 **비밀번호만 두 번** 넣고 「만들기」. 비밀번호는 바로 AWS 로 가고(`--permanent` — 첫 로그인 「새 비밀번호」 화면 없음, 12자 이상 + 숫자) Claude 는 보지 않으며 화면·파일·기록에 남지 않는다. 다 되면 아이디가 적힌 알림 창이 뜬다. 아이디도 저장소·문서에 적지 않는다. `-Window` 를 빼면 터미널에서 묻는다.

```powershell
powershell -STA -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Window -Check   # 창으로 만들고 바로 서버 확인(dev) — 2026-12-09 이렇게 만듦
powershell -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Check   # 터미널로
powershell -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage prod           # prod
powershell -STA -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Window -PasswordOnly   # 비밀번호 바꾸기 + 모든 휴대폰·PC 로그아웃(창)
powershell -STA -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Window -PasswordOnly -Check   # 위 + 끊겼는지·새 비밀번호로 서버 확인(dev)
```

- 휴대폰을 잃었을 때: **`-PasswordOnly` 창 하나로 끝난다** — 비밀번호를 바꾸자마자(사이에 다른 일 없이) 그 아이디로 들어가 있던 모든 휴대폰·PC 를 로그아웃한다(`admin-user-global-sign-out`). 순서는 꼭 비밀번호 먼저 — 먼저 끊으면 그 사이 예전 비밀번호로 들어간 기기가 남는다.
  - 창에 적힌 대로: 모두 새 비밀번호로 다시 「들어가기」(휴대폰의 기록·사진은 그대로, 다시 들어가면 이어서 올라감). 이미 받아 둔 사용 토큰은 최대 30분(`AccessTokenValidity`), 그 토큰으로 받아 둔 파일 주소는 15분(`src/aws.ts` `URL_SECONDS`) 더 쓰인다 → 창에는 「길게는 45분쯤」. 끊기는 것은 서버뿐이고 **잃어버린 휴대폰 안에 이미 있던 기록·사진은 그 휴대폰에 남는다**(오프라인 우선 앱).
  - 로그아웃이 실패하면 창이 「비밀번호는 바꿨지만…」으로 알려 준다 → 한 번 더(같은 새 비밀번호). 이 서버에 아이디가 둘 이상이면 개수를 알려 준다(다른 아이디로 들어가 있는 기기는 그대로이므로).
  - `-Check`(dev 만): 새 비밀번호로 한 번 들어가 둔 토큰(「잃어버린 휴대폰」 흉내 — 로그아웃 전엔 갱신되는 것까지 확인)으로, 로그아웃을 한 번 더 한 뒤 그 토큰이 거절되는지 보고 이어서 `live-check.mjs` 를 돈다. 흉내가 끊기지 않으면 성공이라고 하지 않고 실패로 알린다.
  - **dev 에서 돌려도 그 아이디로 들어가 있던 모든 기기가 로그아웃되므로 사장님께 먼저 여쭌다.** Claude 가 창을 띄울 때는 백그라운드로(기다림 시간 제한에 걸려 도중에 꺼지지 않게).
- 공용 아이디가 지워졌을 때(로그인한 기기는 그 아이디를 스스로 지울 수 있다 — 공용 아이디의 한계, 설계 §4-4): 위 「만들기」를 같은 아이디로 다시 하면 된다. 서버 자료는 아이디에 묶여 있지 않아 그대로.
- 기록이 잘못 덮였거나 숨겨졌을 때(아이디를 가진 사람은 기록을 덮을 수 있다 — 서버 파일은 못 지움): 표는 35일 되돌리기(PITR)로 그 전 시각의 **새 표**로 복구한 뒤 비교해 옮긴다(`aws dynamodb restore-table-to-point-in-time`). 원본 사진·녹음은 버킷에 그대로 있다.

## dev 에서 꼭 실제로 확인할 것(노트북 가짜 서버로는 못 보는 것)

1~4는 `tools/live-check.mjs` 가 실제 서버에 대고 확인한다(1은 로그인 없이 `--no-login`, 2~4는 공용 아이디로 — 사장님 터미널 탭에서). 5와 1의 브라우저 쪽은 앱이 github.io 에서 그 서버로 열려야(main 배포 뒤) 볼 수 있다. 2026-12-09 dev 결과: `../docs/설계-서버·대시보드.md` §9 「5단계」.

1. github.io 주소에서 API 사전 확인(OPTIONS)·CORS 가 통과하는지.
2. 서명 주소 PUT: 브라우저가 보내는 `Content-Type`·`x-amz-checksum-sha256`·`Content-Length` 조합으로 S3 가 받는지, **다른 내용은 거절**하는지(`BadDigest`).
3. `files/done` 의 HeadObject(ChecksumMode) 가 SHA-256 을 돌려주는지.
4. ID 토큰으로 부르면 403, 사용 토큰은 200.
5. 앱 화면에 CSP 오류가 없는지(개발자 도구 콘솔).
6. 진행 상태(2026-12-09): `PATCH /p/{pid}/stage` 경로가 있고(로그인 없이 401, PATCH 사전 확인 통과 — `--no-login` 으로도 봄), 바꾸면 보기·목록(`GET /p`)에 나오고, 휴대폰 기록이 다시 와도 남는지. `tools/live-check.mjs` 6번(가짜 서버로 먼저 확인함 — 목록 색인은 실제 서버에서 조금 늦게 바뀌어 6초까지 다시 봄).
7. 사무실 자료·지난번 지적·받을 서류(2026-12-11): 새 경로 4개(`PATCH /docs`·`PUT`·`GET /prior`·`PUT /check`)가 있고(로그인 없이 401 — `--no-login` 으로도 봄), 현장 기록 답에 `priorOk`, 지난번 지적 저장 → 휴대폰 읽기·예전 시각 409, 받을 서류 저장, 자료 알리기 → **쪽 한 장을 실제 S3 에 올림**(새 파일 종류 `page` 가 실제 버킷·권한에서 되는지) → 만들기 → 보기에 나옴. `tools/live-check.mjs` 7번(가짜 서버로 먼저 확인함).
