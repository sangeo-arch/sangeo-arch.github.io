# 공용 아이디 만들기 / 비밀번호 바꾸기 (sangeo-inspection 서버)
#
#   powershell -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Check
#     -Stage dev|prod   어느 서버(스택 sangeo-inspection-dev / -prod)
#     -PasswordOnly     아이디는 그대로, 비밀번호만 바꾸기(휴대폰을 잃었을 때 등)
#     -Check            만든 뒤 그 아이디로 server/tools/live-check.mjs 를 바로 돌림(비밀번호 다시 안 물음, dev 만)
#
# 아이디·비밀번호는 사장님이 이 창에서 직접 입력한다. 비밀번호는 화면·파일·PowerShell 기록에 남지 않는다.
# 아이디도 저장소·문서에 적지 않는다. 계정 번호는 다루지 않는다(스택 출력에서 UserPoolId 만 읽음).
# 이 파일은 UTF-8 BOM 으로 저장한다(PowerShell 5.1 이 한글을 읽게).
param(
  [ValidateSet('dev', 'prod')][string]$Stage = 'dev',
  [switch]$PasswordOnly,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$region = 'ap-northeast-2'
$stack = "sangeo-inspection-$Stage"

$pool = aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text
if ($LASTEXITCODE -ne 0 -or -not $pool -or $pool -eq 'None') { Write-Host "스택 $stack 을 찾지 못했습니다." -ForegroundColor Red; exit 1 }

Write-Host ""
if ($PasswordOnly) { Write-Host "[$stack] 공용 아이디의 비밀번호를 바꿉니다." } else { Write-Host "[$stack] 공용 아이디를 만듭니다." }
Write-Host "  아이디: 짐작하기 어렵게(영문·숫자, 4~64자). 저장소·문서에는 적지 않습니다."
Write-Host "  비밀번호: 12자 이상 + 숫자 포함. 입력할 때 화면에 보이지 않습니다."
Write-Host ""
$user = (Read-Host "아이디").Trim()
if ($user -notmatch '^[A-Za-z0-9._-]{4,64}$') { Write-Host "아이디는 영문·숫자·. _ - 로 4~64자입니다. 다시 실행해 주세요." -ForegroundColor Red; exit 1 }
$pw1 = Read-Host "비밀번호" -AsSecureString
$pw2 = Read-Host "비밀번호 한 번 더" -AsSecureString
$p1 = [Net.NetworkCredential]::new('', $pw1).Password
$p2 = [Net.NetworkCredential]::new('', $pw2).Password
$code = 0
try {
  if ($p1 -cne $p2) { throw "두 비밀번호가 다릅니다." }
  if ($p1.Length -lt 12 -or $p1 -notmatch '\d') { throw "비밀번호는 12자 이상, 숫자를 하나 이상 넣어 주세요." }
  if ($p1.Contains('"')) { throw "비밀번호에 큰따옴표(`")는 쓸 수 없습니다." }

  if (-not $PasswordOnly) {
    aws cognito-idp admin-create-user --user-pool-id $pool --username $user --message-action SUPPRESS --region $region --query "User.Enabled" --output text | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "아이디를 만들지 못했습니다(이미 있는 아이디면 -PasswordOnly 로 비밀번호만 바꾸세요)." }
  }
  # --permanent: 첫 로그인 때 「새 비밀번호」 화면이 뜨지 않게
  aws cognito-idp admin-set-user-password --user-pool-id $pool --username $user --password $p1 --permanent --region $region
  if ($LASTEXITCODE -ne 0) { throw "비밀번호를 넣지 못했습니다. -PasswordOnly 로 다시 실행해 주세요." }
  $status = aws cognito-idp admin-get-user --user-pool-id $pool --username $user --region $region --query "UserStatus" --output text
  Write-Host ""
  if ($PasswordOnly) { Write-Host "비밀번호를 바꿨습니다. (상태: $status)" -ForegroundColor Green } else { Write-Host "공용 아이디를 만들었습니다. (상태: $status)" -ForegroundColor Green }

  if ($Check -and $Stage -eq 'dev') {
    Write-Host ""
    Write-Host "이어서 서버 확인을 합니다(비밀번호는 다시 묻지 않음)."
    $OutputEncoding = New-Object System.Text.UTF8Encoding $false
    $checker = Join-Path $PSScriptRoot 'live-check.mjs'
    (@{ u = $user; p = $p1 } | ConvertTo-Json -Compress) | node $checker $Stage
    $code = $LASTEXITCODE
  }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  $code = 1
} finally {
  $p1 = $null; $p2 = $null
  Remove-Variable p1, p2, pw1, pw2 -ErrorAction SilentlyContinue
}
exit $code
