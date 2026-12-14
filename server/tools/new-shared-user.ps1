# 공용 아이디 만들기 / 비밀번호 바꾸기 (sangeo-inspection 서버)
#
#   powershell -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Check
#     -Stage dev|prod   어느 서버(스택 sangeo-inspection-dev / -prod)
#     -PasswordOnly     아이디는 그대로, 비밀번호를 바꾸고 그 아이디로 들어가 있던 모든 휴대폰·PC 를 로그아웃(휴대폰을 잃었을 때 등).
#                       두 가지를 한 번에 한다: 비밀번호만 바꾸면 이미 들어가 있던 기기는 그대로 들어가 있기 때문.
#                       로그아웃 뒤에도 이미 받아 둔 사용 토큰은 최대 30분(template.yaml AccessTokenValidity), 그 토큰으로
#                       받아 둔 파일 주소는 15분(server/src/aws.ts URL_SECONDS) 더 쓰인다 → 창에는 「길게는 45분쯤」.
#     -Check            만든 뒤 그 아이디로 server/tools/live-check.mjs 를 바로 돌림(비밀번호 다시 안 물음, dev 만).
#                       -PasswordOnly 와 같이 쓰면 그 전에 「로그아웃 전에 들어가 둔 기기」(흉내)가 끊기는지도 본다.
#     -Window           터미널 대신 창으로 받기(아이디는 짐작하기 어려운 것을 미리 채움, 비밀번호만 넣으면 됨).
#                       Claude 가 대신 띄울 때: powershell -STA -ExecutionPolicy Bypass -File ... -Window -Check
#                       — 백그라운드로 띄운다(기다림 시간 제한에 걸려 사장님이 입력하는 도중에 꺼지지 않게).
#
# 아이디·비밀번호는 사장님이 이 창에서 직접 입력한다. 비밀번호는 화면·파일·PowerShell 기록에 남지 않는다.
# 아이디도 저장소·문서에 적지 않는다. 계정 번호는 다루지 않는다(스택 출력에서 UserPoolId 만 읽음).
# 이 파일은 UTF-8 BOM 으로 저장한다(PowerShell 5.1 이 한글을 읽게).
param(
  [ValidateSet('dev', 'prod')][string]$Stage = 'dev',
  [switch]$PasswordOnly,
  [switch]$Check,
  [switch]$Window
)
$ErrorActionPreference = 'Stop'
$region = 'ap-northeast-2'
$stack = "sangeo-inspection-$Stage"

$pool = aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text
if ($LASTEXITCODE -ne 0 -or -not $pool -or $pool -eq 'None') { Write-Host "스택 $stack 을 찾지 못했습니다." -ForegroundColor Red; exit 1 }

function Test-Input($u, $a, $b) {
  if ($u -notmatch '^[A-Za-z0-9._-]{4,64}$') { return "아이디는 영문·숫자·. _ - 로 4~64자입니다." }
  if ($a -cne $b) { return "두 비밀번호가 다릅니다." }
  if ($a.Length -lt 12 -or $a -notmatch '\d') { return "비밀번호는 12자 이상, 숫자를 하나 이상 넣어 주세요." }
  if ($a.Contains('"')) { return "비밀번호에 큰따옴표(`")는 쓸 수 없습니다." }
  return $null
}

# 창으로 받기(-Window): 터미널이 어려운 분용. 아이디는 짐작하기 어려운 것을 미리 채워 두고(바꿔도 됨),
# 비밀번호만 사장님이 넣는다. 입력값은 이 창(사장님 화면)에만 보이고 표준 출력에는 찍지 않는다.
function Show-InputWindow([string]$suggest) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $font = New-Object Drawing.Font('Malgun Gothic', 13)
  $f = New-Object Windows.Forms.Form
  $f.Text = if ($PasswordOnly) { "상어 점검 서버($Stage) — 비밀번호 바꾸기" } else { "상어 점검 서버($Stage) — 공용 아이디 만들기" }
  $f.Font = $font; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true
  $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
  $pos = @{ y = 16 }
  $add = {
    param($ctl, $h)
    $ctl.Location = New-Object Drawing.Point(20, $pos.y); $ctl.Size = New-Object Drawing.Size(520, $h)
    $f.Controls.Add($ctl); $pos.y += $h + 6
  }
  if ($PasswordOnly) {
    $note = New-Object Windows.Forms.Label
    # 한글은 낱말 가운데서 줄이 바뀌므로 줄을 직접 나눈다
    $note.Text = "바꾸면 이 아이디로 들어가 있던 모든 휴대폰·PC가`n" +
      "로그아웃됩니다(잃어버린 휴대폰도).`n" +
      "휴대폰·PC마다 새 비밀번호로 다시 「들어가기」 해 주세요.`n" +
      "이미 열려 있던 화면은 길게는 45분쯤 더 쓰일 수 있고,`n" +
      "그 뒤 끊깁니다.`n" +
      "잃어버린 휴대폰 안에 이미 있던 기록·사진은`n" +
      "그 휴대폰에 그대로 남습니다."
    & $add $note 190
    $pos.y += 6
  }
  $l1 = New-Object Windows.Forms.Label; $l1.Text = if ($PasswordOnly) { "아이디(지금 쓰는 것)" } else { "아이디 — 미리 채워 둠(바꿔도 됩니다). 꼭 적어 두세요." }; & $add $l1 30
  $tu = New-Object Windows.Forms.TextBox; $tu.Text = $suggest; & $add $tu 34
  $pos.y += 8
  $l2 = New-Object Windows.Forms.Label; $l2.Text = "비밀번호 — 12자 이상, 숫자 1개 이상"; & $add $l2 30
  $tp1 = New-Object Windows.Forms.TextBox; $tp1.UseSystemPasswordChar = $true; & $add $tp1 34
  $l3 = New-Object Windows.Forms.Label; $l3.Text = "비밀번호 한 번 더"; & $add $l3 30
  $tp2 = New-Object Windows.Forms.TextBox; $tp2.UseSystemPasswordChar = $true; & $add $tp2 34
  $cb = New-Object Windows.Forms.CheckBox; $cb.Text = "비밀번호 보이기"; & $add $cb 32
  $cb.Add_CheckedChanged({ $tp1.UseSystemPasswordChar = -not $cb.Checked; $tp2.UseSystemPasswordChar = -not $cb.Checked })
  $err = New-Object Windows.Forms.Label; $err.ForeColor = [Drawing.Color]::FromArgb(154, 58, 46); & $add $err 56
  $ok = New-Object Windows.Forms.Button; $ok.Text = if ($PasswordOnly) { "바꾸고 모두 로그아웃" } else { "만들기" }
  $ok.Location = New-Object Drawing.Point(260, ($pos.y + 4)); $ok.Size = New-Object Drawing.Size(280, 52)
  $no = New-Object Windows.Forms.Button; $no.Text = "그만두기"
  $no.Location = New-Object Drawing.Point(20, ($pos.y + 4)); $no.Size = New-Object Drawing.Size(160, 52)
  $f.ClientSize = New-Object Drawing.Size(560, ($pos.y + 4 + 52 + 16))
  $no.DialogResult = 'Cancel'
  $f.Controls.Add($ok); $f.Controls.Add($no); $f.AcceptButton = $ok; $f.CancelButton = $no
  $ok.Add_Click({
    $m = Test-Input $tu.Text.Trim() $tp1.Text $tp2.Text
    if ($m) { $err.Text = $m } else { $f.DialogResult = 'OK'; $f.Close() }
  })
  $f.Add_Shown({ $f.Activate(); if ($PasswordOnly) { $tu.Focus() } else { $tp1.Focus() } })
  $r = $f.ShowDialog()
  $out = if ($r -eq 'OK') { @{ u = $tu.Text.Trim(); p = $tp1.Text } } else { $null }
  $tp1.Text = ''; $tp2.Text = ''; $f.Dispose()
  return $out
}

function Show-Done([string]$msg) {
  if (-not $Window) { return }
  $owner = New-Object Windows.Forms.Form; $owner.TopMost = $true
  [void][Windows.Forms.MessageBox]::Show($owner, $msg, "상어 점검 서버($Stage)")
  $owner.Dispose()
}

# 휴대폰 앱과 같은 길로 Cognito 에 묻기(-PasswordOnly -Check 의 「잃어버린 휴대폰 흉내」에만 씀).
# 비밀번호·토큰은 요청 본문에만 실린다(명령줄·화면에 안 나감). 답: ok·data, 실패면 type·msg(오류 이름·설명만).
function Invoke-Cognito([string]$target, [hashtable]$body) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress -Depth 5))
  try {
    $r = Invoke-RestMethod -Method Post -Uri "https://cognito-idp.$region.amazonaws.com/" -UseBasicParsing -TimeoutSec 20 `
      -Headers @{ 'X-Amz-Target' = "AWSCognitoIdentityProviderService.$target" } -ContentType 'application/x-amz-json-1.1' -Body $bytes
    if ($r -is [string]) { $r = $r | ConvertFrom-Json }
    return @{ ok = $true; data = $r; type = ''; msg = '' }
  } catch {
    # PowerShell 5.1 의 ConvertFrom-Json 은 "__type" 칸을 버린다 → 글자에서 직접 찾음
    $text = "$($_.ErrorDetails.Message)"
    $type = 'Error'; $msg = ''
    if ($text -match '"__type"\s*:\s*"([^"]+)"') { $type = ($Matches[1] -split '#')[-1] }
    if ($text -match '"message"\s*:\s*"([^"]*)"') { $msg = $Matches[1] }
    return @{ ok = $false; data = $null; type = $type; msg = $msg }
  } finally { $bytes = $null }
}

if ($Window) {
  $chars = 'abcdefghjkmnpqrstuvwxyz23456789'.ToCharArray()
  $suggest = if ($PasswordOnly) { '' } else { 'sangeo-' + (-join (1..6 | ForEach-Object { $chars | Get-Random })) }
  $got = @(Show-InputWindow $suggest) | Where-Object { $_ -is [hashtable] } | Select-Object -Last 1
  if (-not $got) { Write-Host "그만뒀습니다(아무것도 바꾸지 않음)."; exit 2 }
  $user = $got.u; $p1 = $got.p; $p2 = $got.p; $got = $null
} else {
  Write-Host ""
  if ($PasswordOnly) {
    Write-Host "[$stack] 공용 아이디의 비밀번호를 바꾸고, 그 아이디로 들어가 있던 모든 휴대폰·PC 를 로그아웃합니다."
    Write-Host "  모두 새 비밀번호로 다시 「들어가기」 해야 합니다. 이미 열려 있던 화면은 길게는 45분쯤 더 쓰일 수 있습니다."
    Write-Host "  잃어버린 휴대폰 안에 이미 있던 기록·사진은 그 휴대폰에 그대로 남습니다."
  } else { Write-Host "[$stack] 공용 아이디를 만듭니다." }
  Write-Host "  아이디: 짐작하기 어렵게(영문·숫자, 4~64자). 저장소·문서에는 적지 않습니다."
  Write-Host "  비밀번호: 12자 이상 + 숫자 포함. 입력할 때 화면에 보이지 않습니다."
  Write-Host ""
  $user = (Read-Host "아이디").Trim()
  $pw1 = Read-Host "비밀번호" -AsSecureString
  $pw2 = Read-Host "비밀번호 한 번 더" -AsSecureString
  $p1 = [Net.NetworkCredential]::new('', $pw1).Password
  $p2 = [Net.NetworkCredential]::new('', $pw2).Password
}
$code = 0
$probe = $null; $client = $null; $probeOk = $true
# -Check(dev)로 비밀번호를 바꿀 때만: 「잃어버린 휴대폰」 흉내로 로그아웃이 실제로 먹는지 본다
$probeWanted = $PasswordOnly -and $Check -and $Stage -eq 'dev'
$signOutFail = "비밀번호는 바꿨지만, 들어가 있던 휴대폰·PC 를 로그아웃하지 못했습니다. 잃어버린 휴대폰이 아직 들어가 있을 수 있습니다.`n" +
  "비밀번호 바꾸기를 한 번 더 해 주세요(Claude 에게 부탁하면 창을 다시 띄워 줍니다). 같은 새 비밀번호를 다시 넣으면 됩니다."
try {
  $bad = Test-Input $user $p1 $p2
  if ($bad) { throw "$bad 다시 실행해 주세요." }

  if (-not $PasswordOnly) {
    aws cognito-idp admin-create-user --user-pool-id $pool --username $user --message-action SUPPRESS --region $region --query "User.Enabled" --output text | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "아이디를 만들지 못했습니다(이미 있는 아이디면 -PasswordOnly 로 비밀번호만 바꾸세요)." }
  }
  # 흉내에 쓸 앱 번호는 비밀번호를 바꾸기 전에 읽어 둔다(바꾼 뒤에는 바로 로그아웃하도록)
  if ($probeWanted) { $client = aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Outputs[?OutputKey=='ClientId'].OutputValue" --output text }
  # --permanent: 첫 로그인 때 「새 비밀번호」 화면이 뜨지 않게
  aws cognito-idp admin-set-user-password --user-pool-id $pool --username $user --password $p1 --permanent --region $region
  if ($LASTEXITCODE -ne 0) {
    if ($PasswordOnly) { throw "비밀번호를 바꾸지 못했습니다. 아이디가 맞는지 확인해 주세요. 아무것도 바뀌지 않았습니다(다시 하려면 Claude 에게 부탁하면 창을 다시 띄워 줍니다)." }
    throw "비밀번호를 넣지 못했습니다. -PasswordOnly 로 다시 실행해 주세요."
  }

  if ($PasswordOnly) {
    # 바꾸자마자 그 아이디로 나간 갱신 토큰을 모두 끊는다(비밀번호만 바꾸면 이미 들어가 있던 기기는 그대로 들어가 있다).
    # 순서는 꼭 비밀번호 먼저: 먼저 끊으면 그 사이 예전 비밀번호로 새로 들어간 기기가 남는다.
    # 둘 사이에는 다른 일을 두지 않는다(도중에 꺼져서 비밀번호만 바뀌고 끝나는 일이 없게).
    aws cognito-idp admin-user-global-sign-out --user-pool-id $pool --username $user --region $region
    if ($LASTEXITCODE -ne 0) { throw $signOutFail }

    if ($probeWanted) {
      # 「잃어버린 휴대폰」 흉내: 새 비밀번호로 한 번 들어가 갱신 토큰을 받고(그 토큰으로 갱신이 되는 것도 확인),
      # 같은 로그아웃을 한 번 더 한 뒤 그 토큰이 거절되는지 본다. 갱신 토큰 회전이 꺼져 있어(template.yaml)
      # 「로그아웃 전엔 갱신됨 → 뒤엔 NotAuthorizedException」이면 로그아웃이 먹은 것이다.
      $why = ''
      Start-Sleep -Seconds 2   # 로그아웃과 같은 때에 나간 토큰까지 끊긴 것으로 볼 수 있어 조금 띄운다
      try {
        $r = Invoke-Cognito 'InitiateAuth' @{ AuthFlow = 'USER_PASSWORD_AUTH'; ClientId = $client; AuthParameters = @{ USERNAME = $user; PASSWORD = $p1 } }
        $why = if ($r.ok) { '들어갔으나 토큰 없음' } else { "들어가기 $($r.type)" }
        if ($r.ok) { $probe = $r.data.AuthenticationResult.RefreshToken }
        if ($probe) {
          $r = Invoke-Cognito 'InitiateAuth' @{ AuthFlow = 'REFRESH_TOKEN_AUTH'; ClientId = $client; AuthParameters = @{ REFRESH_TOKEN = $probe } }
          $why = "로그아웃 전 갱신 $($r.type)"
          if (-not $r.ok) { [void](Invoke-Cognito 'RevokeToken' @{ Token = $probe; ClientId = $client }); $probe = $null }
        }
      } catch { if ($probe) { [void](Invoke-Cognito 'RevokeToken' @{ Token = $probe; ClientId = $client }) }; $probe = $null; $why = "오류 $($_.Exception.Message)" }
      $r = $null
      if ($probe) {
        aws cognito-idp admin-user-global-sign-out --user-pool-id $pool --username $user --region $region
        if ($LASTEXITCODE -ne 0) { $why = '확인용 두 번째 로그아웃 오류(첫 로그아웃은 됨)'; $probeOk = $false }
      }
      if ($probe -and $probeOk) {
        $cut = ''; $msg = ''
        foreach ($i in 1..6) {
          $r = Invoke-Cognito 'InitiateAuth' @{ AuthFlow = 'REFRESH_TOKEN_AUTH'; ClientId = $client; AuthParameters = @{ REFRESH_TOKEN = $probe } }
          $cut = if ($r.ok) { '아직 갱신됨' } else { $r.type }; $msg = $r.msg
          $r = $null
          if ($cut -eq 'NotAuthorizedException') { break }
          Start-Sleep -Seconds 2
        }
        if ($cut -eq 'NotAuthorizedException') {
          $probe = $null
          Write-Host "  통과  로그아웃 전에 들어가 둔 기기(흉내)가 끊김 — $cut ($msg)" -ForegroundColor Green
        } elseif ($cut -eq '아직 갱신됨') {
          # 로그아웃 명령은 됐다는데 들어가 있던 기기가 그대로 — 성공이라고 하지 않는다
          Write-Host "  실패  로그아웃 전에 들어가 둔 기기(흉내)가 끊기지 않음 — 10초 넘게 갱신됨" -ForegroundColor Red
          throw $signOutFail
        } else {
          $probeOk = $false
          Write-Host "  실패  끊겼는지 확인하지 못함 — $cut" -ForegroundColor Red
        }
      } else {
        $probeOk = $false
        Write-Host "  실패  끊김 확인 준비 — $why" -ForegroundColor Red
      }
    }
  }

  $status = aws cognito-idp admin-get-user --user-pool-id $pool --username $user --region $region --query "UserStatus" --output text
  Write-Host ""
  if ($PasswordOnly) { Write-Host "비밀번호를 바꾸고, 들어가 있던 모든 휴대폰·PC 를 로그아웃했습니다. (상태: $status)" -ForegroundColor Green } else { Write-Host "공용 아이디를 만들었습니다. (상태: $status)" -ForegroundColor Green }
  if ($PasswordOnly) {
    $more = if ($probeOk) { '' } else { "`n`n※ 끊겼는지 확인하는 시험은 하지 못했습니다(로그아웃 자체는 했습니다)." }
    # 이 서버에 아이디가 여럿이면, 다른 아이디로 들어가 있는 기기는 그대로다(개수만 읽음 — 아이디 이름은 안 읽음)
    $n = aws cognito-idp list-users --user-pool-id $pool --region $region --query 'length(Users)' --output text
    if ($LASTEXITCODE -eq 0 -and "$n" -match '^\d+$' -and [int]$n -gt 1) {
      Write-Host "  알림  이 서버의 아이디 $n 개 — 다른 아이디로 들어가 있는 기기는 그대로" -ForegroundColor Yellow
      $more += "`n`n※ 이 서버에는 아이디가 $n개 있습니다. 다른 아이디로 들어가 있는 기기는 로그아웃되지 않았습니다. 쓰지 않는 아이디는 정리해 주세요(Claude 에게 부탁)."
    }
    if ($probeWanted) { $more += "`n`n확인을 누르면 서버 확인이 이어서 돌아갑니다(1분쯤)." }
    Show-Done ("비밀번호를 바꾸고, 이 아이디로 들어가 있던 모든 휴대폰·PC 를 로그아웃했습니다.`n`n아이디: $user`n`n" +
      "새 비밀번호를 적어 두세요. 휴대폰·PC마다 새 비밀번호로 다시 「들어가기」 해 주세요" +
      "(휴대폰에 찍어 둔 사진은 그대로이고, 다시 들어가면 이어서 올라갑니다).`n" +
      "이미 열려 있던 화면은 길게는 45분쯤 더 쓰일 수 있고, 그 뒤 끊깁니다.`n" +
      "잃어버린 휴대폰 안에 이미 있던 기록·사진은 그 휴대폰에 그대로 남습니다.$more")
  }
  else { Show-Done "공용 아이디를 만들었습니다.`n`n아이디: $user`n`n이 아이디와 비밀번호를 적어 두세요.`n휴대폰·PC에서 「들어가기」할 때 씁니다.`n`n확인을 누르면 서버 확인이 이어서 돌아갑니다(1분쯤)." }

  if ($Check -and $Stage -eq 'dev') {
    Write-Host ""
    Write-Host "이어서 서버 확인을 합니다(비밀번호는 다시 묻지 않음)."
    $OutputEncoding = New-Object System.Text.UTF8Encoding $false
    $checker = Join-Path $PSScriptRoot 'live-check.mjs'
    (@{ u = $user; p = $p1 } | ConvertTo-Json -Compress) | node $checker $Stage
    $code = $LASTEXITCODE
  }
  if (-not $probeOk) { $code = 1 }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  Show-Done "하지 못했습니다.`n`n$($_.Exception.Message)"
  $code = 1
} finally {
  # 흉내 토큰이 남았으면(로그아웃 실패 등) 취소해 둔다
  if ($probe) { [void](Invoke-Cognito 'RevokeToken' @{ Token = $probe; ClientId = $client }) }
  $p1 = $null; $p2 = $null; $probe = $null
  Remove-Variable p1, p2, pw1, pw2, probe -ErrorAction SilentlyContinue
}
exit $code
