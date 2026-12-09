# 공용 아이디 만들기 / 비밀번호 바꾸기 (sangeo-inspection 서버)
#
#   powershell -ExecutionPolicy Bypass -File server\tools\new-shared-user.ps1 -Stage dev -Check
#     -Stage dev|prod   어느 서버(스택 sangeo-inspection-dev / -prod)
#     -PasswordOnly     아이디는 그대로, 비밀번호만 바꾸기(휴대폰을 잃었을 때 등)
#     -Check            만든 뒤 그 아이디로 server/tools/live-check.mjs 를 바로 돌림(비밀번호 다시 안 물음, dev 만)
#     -Window           터미널 대신 창으로 받기(아이디는 짐작하기 어려운 것을 미리 채움, 비밀번호만 넣으면 됨).
#                       Claude 가 대신 띄울 때: powershell -STA -ExecutionPolicy Bypass -File ... -Window -Check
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
  $f.ClientSize = New-Object Drawing.Size(560, 470)
  $pos = @{ y = 16 }
  $add = {
    param($ctl, $h)
    $ctl.Location = New-Object Drawing.Point(20, $pos.y); $ctl.Size = New-Object Drawing.Size(520, $h)
    $f.Controls.Add($ctl); $pos.y += $h + 6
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
  $ok = New-Object Windows.Forms.Button; $ok.Text = if ($PasswordOnly) { "바꾸기" } else { "만들기" }
  $ok.Location = New-Object Drawing.Point(300, 404); $ok.Size = New-Object Drawing.Size(240, 52)
  $no = New-Object Windows.Forms.Button; $no.Text = "그만두기"
  $no.Location = New-Object Drawing.Point(20, 404); $no.Size = New-Object Drawing.Size(160, 52)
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

if ($Window) {
  $chars = 'abcdefghjkmnpqrstuvwxyz23456789'.ToCharArray()
  $suggest = if ($PasswordOnly) { '' } else { 'sangeo-' + (-join (1..6 | ForEach-Object { $chars | Get-Random })) }
  $got = @(Show-InputWindow $suggest) | Where-Object { $_ -is [hashtable] } | Select-Object -Last 1
  if (-not $got) { Write-Host "그만뒀습니다(아무것도 바꾸지 않음)."; exit 2 }
  $user = $got.u; $p1 = $got.p; $p2 = $got.p; $got = $null
} else {
  Write-Host ""
  if ($PasswordOnly) { Write-Host "[$stack] 공용 아이디의 비밀번호를 바꿉니다." } else { Write-Host "[$stack] 공용 아이디를 만듭니다." }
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
try {
  $bad = Test-Input $user $p1 $p2
  if ($bad) { throw "$bad 다시 실행해 주세요." }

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
  if ($PasswordOnly) { Show-Done "비밀번호를 바꿨습니다.`n`n아이디: $user`n`n새 비밀번호를 적어 두세요." }
  else { Show-Done "공용 아이디를 만들었습니다.`n`n아이디: $user`n`n이 아이디와 비밀번호를 적어 두세요.`n휴대폰·PC에서 「들어가기」할 때 씁니다.`n`n확인을 누르면 서버 확인이 이어서 돌아갑니다(1분쯤)." }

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
  Show-Done "하지 못했습니다.`n`n$($_.Exception.Message)"
  $code = 1
} finally {
  $p1 = $null; $p2 = $null
  Remove-Variable p1, p2, pw1, pw2 -ErrorAction SilentlyContinue
}
exit $code
