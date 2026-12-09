/**
 * 들어가기(로그인) — 공용 아이디 하나(Cognito). 한 번 들어가면 갱신 토큰으로 1년 유지.
 * 휴대폰엔 로그아웃 단추가 없고, PC 「로그아웃」은 그 기기의 갱신 토큰만 취소한다.
 * 비밀번호는 저장하지 않는다. 갱신 토큰만 이 브라우저(localStorage)에, 사용 토큰(30분)은 메모리에만.
 */
import { AuthError, NetError, API_TIMEOUT_MS, fetchBody, parseJson } from './http';
import { SYNC } from './config';

interface Saved {
  refreshToken: string;
  at: number;
}

const key = () => `inspection-login:${SYNC?.clientId ?? ''}`;
let access: { token: string; exp: number } | null = null;
let refreshing: Promise<string> | null = null;

function load(): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(key()) ?? 'null');
    return v && typeof v.refreshToken === 'string' ? v : null;
  } catch {
    return null;
  }
}
function save(v: Saved | null) {
  try {
    if (v) localStorage.setItem(key(), JSON.stringify(v));
    else localStorage.removeItem(key());
  } catch {
    /* 저장 못 하면 이번 실행 동안만 */
  }
}

// ── 바뀜 알림 ───────────────────────────────────────────
const listeners = new Set<(loggedIn: boolean) => void>();
export function onAuthChange(fn: (loggedIn: boolean) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = () => listeners.forEach((f) => f(isLoggedIn()));

export function isLoggedIn(): boolean {
  return !!SYNC && !!load();
}

/** 로그인 실패 — 화면에 그대로 보여 줄 쉬운 말 */
export class LoginError extends Error {}

async function cognito(target: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!SYNC) throw new LoginError('서버가 설정되지 않았어요.');
  const r = await fetchBody(
    SYNC.authUrl,
    { method: 'POST', headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` }, body: JSON.stringify(body), cache: 'no-store' },
    API_TIMEOUT_MS,
  );
  const data = parseJson(r.text);
  if (!r.ok) {
    const type = String(data.__type ?? r.headers.get('x-amzn-errortype') ?? 'Error').split('#').pop()!.split(':')[0];
    const err = new LoginError(type);
    (err as LoginError & { type: string; detail: string }).type = type;
    (err as LoginError & { type: string; detail: string }).detail = String(data.message ?? '');
    throw err;
  }
  return data;
}

function loginMessage(e: unknown): string {
  if (e instanceof NetError) return '인터넷 연결을 확인하고 다시 눌러 주세요.';
  const t = (e as { type?: string }).type ?? '';
  const detail = (e as { detail?: string }).detail ?? '';
  if (t === 'NotAuthorizedException' && /attempts/i.test(detail)) return '여러 번 틀려서 잠시 막혔어요. 15분쯤 뒤에 다시 해 주세요.';
  if (t === 'NotAuthorizedException' || t === 'UserNotFoundException') return '아이디나 비밀번호가 맞지 않아요.';
  if (t === 'TooManyRequestsException' || t === 'LimitExceededException') return '잠시 뒤에 다시 해 주세요.';
  return '들어가지 못했어요. 잠시 뒤에 다시 해 주세요.';
}

export async function login(username: string, password: string): Promise<void> {
  if (!SYNC) throw new LoginError('서버가 설정되지 않았어요.');
  let r: Record<string, unknown>;
  try {
    r = await cognito('InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: SYNC.clientId, AuthParameters: { USERNAME: username.trim(), PASSWORD: password } });
  } catch (e) {
    throw new LoginError(loginMessage(e));
  }
  if (r.ChallengeName) throw new LoginError('이 아이디는 비밀번호를 새로 정해야 해요. 아이디를 관리하시는 분께 말씀해 주세요.');
  const a = r.AuthenticationResult as { AccessToken: string; RefreshToken: string; ExpiresIn: number } | undefined;
  if (!a?.AccessToken || !a.RefreshToken) throw new LoginError('들어가지 못했어요. 잠시 뒤에 다시 해 주세요.');
  save({ refreshToken: a.RefreshToken, at: Date.now() });
  access = { token: a.AccessToken, exp: Date.now() + (a.ExpiresIn - 60) * 1000 };
  emit();
}

/** 사용 토큰(30분). 지났으면 갱신 토큰으로 새로 받는다. 갱신이 거절되면 로그인이 풀린 것 → AuthError */
export async function accessToken(force = false): Promise<string> {
  if (!force && access && access.exp > Date.now()) return access.token;
  refreshing ??= (async () => {
    const saved = load();
    if (!SYNC || !saved) throw new AuthError('logged-out');
    let r: Record<string, unknown>;
    try {
      r = await cognito('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: SYNC.clientId, AuthParameters: { REFRESH_TOKEN: saved.refreshToken } });
    } catch (e) {
      if ((e as { type?: string }).type === 'NotAuthorizedException') {
        // 1년이 지났거나, 비밀번호를 바꾸고 모든 기기를 로그아웃함 → 「들어가기」 단추가 다시 보인다
        save(null);
        access = null;
        emit();
        throw new AuthError('expired');
      }
      throw e instanceof NetError ? e : new NetError('cognito');
    }
    const a = r.AuthenticationResult as { AccessToken: string; ExpiresIn: number };
    access = { token: a.AccessToken, exp: Date.now() + (a.ExpiresIn - 60) * 1000 };
    return a.AccessToken;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** PC 「로그아웃」: 이 기기의 갱신 토큰만 취소(다른 기기는 그대로) */
export async function logout(): Promise<void> {
  const saved = load();
  save(null);
  access = null;
  emit();
  if (saved && SYNC) {
    try {
      await cognito('RevokeToken', { Token: saved.refreshToken, ClientId: SYNC.clientId });
    } catch {
      /* 인터넷이 없어도 이 기기에서는 나간 것 */
    }
  }
}
