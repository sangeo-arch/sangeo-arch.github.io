# 서버 — 사진 이어 올리기 + PC 대시보드 (sangeo-inspection)

설계 기준: `../docs/설계-서버·대시보드.md`. 이 폴더는 AWS SAM 틀 + 함수 1개(Node 22, arm64).

| 파일 | 하는 일 |
|---|---|
| `template.yaml` | 버킷(공개 금지·버전 보관·https 만)·표(지우기 보호·35일 되돌리기)·로그인(공용 아이디, 스스로 가입 막음)·API 7개(메서드마다 따로)·함수 권한(**지우기 권한 없음**) |
| `src/app.ts` | 함수 본체(API 7개). AWS 를 모르고 `ports.ts` 창구만 씀 |
| `src/aws.ts` | 실제 창구(DynamoDB·S3 서명 주소) |
| `src/memory.ts` | 가짜 표·가짜 S3(자동 시험·가짜 서버용) |
| `src/fake-server.ts` | 노트북 시험용 가짜 서버(가짜 로그인 + API + S3) — **배포하지 않는다** |
| `../src/shared/sync-model.ts` | 앱과 같이 쓰는 검사·합치기·「읽을 때 보일지 계산」 |
| `tests/` | 자동 시험(루트에서 `npm test` 로 같이 돈다) |

## 노트북에서

```powershell
npm install          # 이 폴더에서 한 번(AWS 부품·타입)
npm run typecheck    # 서버 타입 검사
npm run build        # dist/handler.js (Lambda 묶음)
```

가짜 서버(로그인 + API + 가짜 S3, `http://127.0.0.1:5190`): 저장소 맨 위에서 `npm run fake-server`. 가짜 아이디·비밀번호는 시험용 값(`tester` / `fake-password-1234`, 바꾸려면 환경 값 `FAKE_USER`·`FAKE_PASS`).

## 데스크톱에서만 — 배포(§6 5단계 dev, 6단계 prod는 사장님 승인 뒤)

> AWS 키는 노트북에 두지 않는다. 배포 전에 **바뀌는 목록**(change set)을 먼저 보고, `sangeo-inspection-` 이 아닌 이름(보고서 시스템 자원)이 보이면 멈춘다.

```powershell
cd server
npm ci
npm run build
$origin = node -p "require('../sync.config.json').appOrigin"
sam deploy --stack-name sangeo-inspection-dev --region ap-northeast-2 --resolve-s3 --capabilities CAPABILITY_IAM --confirm-changeset --parameter-overrides Stage=dev AllowedOrigins=$origin --tags project=sangeo-inspection
```

- 계정 번호가 들어가는 `samconfig.toml` 은 만들지 않는다(만들면 깃 제외).
- 배포가 끝나면 출력(Outputs)의 `ApiUrl`·`AuthUrl`·`ClientId`·`FileOrigin` 을 `../sync.config.json` 의 `profiles.dev`(또는 `prod`)에 적고, `"build"` 를 그 이름으로 바꾼다(앱 빌드에 들어가고 CSP 도 같이 바뀜). 이 값들은 비밀이 아니다(앱 안에 그대로 보임). 계정 번호·아이디·비밀번호는 적지 않는다.
- 공용 아이디 만들기(비밀번호는 12자 이상 + 숫자, `--permanent` 로 첫 로그인 「새 비밀번호」 화면을 없앰). 비밀번호는 명령에 직접 적지 않고 물어서 받는다(PowerShell 기록 파일에 남지 않게):

```powershell
aws cognito-idp admin-create-user --user-pool-id <UserPoolId> --username <짐작하기 어려운 아이디> --message-action SUPPRESS
$pw = Read-Host "비밀번호" -AsSecureString
aws cognito-idp admin-set-user-password --user-pool-id <UserPoolId> --username <아이디> --password ([Net.NetworkCredential]::new('', $pw).Password) --permanent
Remove-Variable pw
```

- 휴대폰을 잃었을 때: 비밀번호 바꾸기(위 `Read-Host` 두 줄) + 모든 기기 로그아웃 `aws cognito-idp admin-user-global-sign-out --user-pool-id <UserPoolId> --username <아이디>` (30분 안에 끊김, 모두 다시 들어감).
- 공용 아이디가 지워졌을 때(로그인한 기기는 그 아이디를 스스로 지울 수 있다 — 공용 아이디의 한계, 설계 §4-4): 위 「만들기」를 같은 아이디로 다시 하면 된다. 서버 자료는 아이디에 묶여 있지 않아 그대로.
- 기록이 잘못 덮였거나 숨겨졌을 때(아이디를 가진 사람은 기록을 덮을 수 있다 — 서버 파일은 못 지움): 표는 35일 되돌리기(PITR)로 그 전 시각의 **새 표**로 복구한 뒤 비교해 옮긴다(`aws dynamodb restore-table-to-point-in-time`). 원본 사진·녹음은 버킷에 그대로 있다.

## dev 에서 꼭 실제로 확인할 것(노트북 가짜 서버로는 못 보는 것)

1. github.io 주소에서 API 사전 확인(OPTIONS)·CORS 가 통과하는지.
2. 서명 주소 PUT: 브라우저가 보내는 `Content-Type`·`x-amz-checksum-sha256`·`Content-Length` 조합으로 S3 가 받는지, **다른 내용은 거절**하는지(`BadDigest`).
3. `files/done` 의 HeadObject(ChecksumMode) 가 SHA-256 을 돌려주는지.
4. ID 토큰으로 부르면 403, 사용 토큰은 200.
5. 앱 화면에 CSP 오류가 없는지(개발자 도구 콘솔).
