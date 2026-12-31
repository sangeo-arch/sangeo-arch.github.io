/** 들어가기(H1): 공용 아이디·비밀번호 두 칸. 한 번 들어가면 1년 유지(휴대폰엔 로그아웃 단추 없음). */
import { useState } from 'preact/hooks';
import { go } from '../hooks';
import { LoginError, login } from '../lib/sync/auth';
import { Logo, toast } from './ui';

/** 돌아갈 곳: 앱 안 경로만(#/ 뒤) */
const safeBack = (b?: string) => (b && /^\/[A-Za-z0-9/_%-]*$/.test(b) ? b : undefined);

export function Login(props: { back?: string }) {
  const back = safeBack(props.back);
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!id.trim() || !pw) {
      setError('아이디와 비밀번호를 적어 주세요.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await login(id, pw);
      // PC(넓은 화면)는 올라간 점검 목록으로, 휴대폰은 처음 화면으로
      const dest = back ?? (window.matchMedia('(min-width: 900px)').matches ? '/d' : '/');
      // 사무실 화면으로 가면 현장 앱 안내(와이파이에서 올라감)는 맞지 않으므로 뺀다(2026-12-19 60대 재검토)
      toast(dest.startsWith('/d') ? '들어갔어요.' : '들어갔어요. 와이파이에서 기록이 저절로 올라가요.');
      go(dest);
    } catch (err) {
      setError(err instanceof LoginError ? err.message : '들어가지 못했어요. 잠시 뒤에 다시 해 주세요.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="page">
      <header class="topbar" style="padding-left:0;padding-right:0">
        <Logo />
      </header>
      <h1>들어가기</h1>
      <p class="lead">사무소에서 받은 아이디와 비밀번호를 적어 주세요. 한 번 들어가면 이 기기에서는 1년 동안 다시 안 적어도 돼요.</p>
      <form onSubmit={submit}>
        <label class="field">
          <span>아이디</span>
          <input class="input" name="username" autoComplete="username" autoCapitalize="none" spellcheck={false} value={id} onInput={(e) => setId(e.currentTarget.value)} />
        </label>
        <label class="field">
          <span>비밀번호</span>
          <input class="input" name="password" type={showPw ? 'text' : 'password'} autoCapitalize="none" spellcheck={false} autoComplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
        </label>
        <label class="check login-show">
          <input type="checkbox" checked={showPw} onChange={(e) => setShowPw(e.currentTarget.checked)} />
          <span>비밀번호 보이기</span>
        </label>
        {error && (
          <p class="field-error" role="alert">
            {error}
          </p>
        )}
        <button class="btn btn-primary btn-block btn-big" style="margin-top:16px" type="submit" disabled={busy}>
          {busy ? '들어가는 중…' : '들어가기'}
        </button>
      </form>
      <button class="link" style="margin-top:16px" type="button" onClick={() => go('/')}>
        처음 화면으로
      </button>
    </div>
  );
}
