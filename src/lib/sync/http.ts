/** 시간 제한이 있는 요청(응답 없는 서버에서 멈추지 않게) */

/** 인터넷이 끊겼거나 시간이 지남 — 잠시 뒤 다시 */
export class NetError extends Error {}
/** 서버가 오류로 답함 */
export class StatusError extends Error {
  constructor(
    public status: number,
    public code = '',
  ) {
    super(`HTTP ${status} ${code}`);
  }
}
/** 로그인이 풀림(다시 들어가야 함) */
export class AuthError extends Error {}

export const API_TIMEOUT_MS = 15_000;
export const FILE_TIMEOUT_MS = 120_000;

/** 응답 본문까지 시간 안에 받는다 */
export async function fetchBody(url: string, init: RequestInit, ms: number): Promise<{ status: number; ok: boolean; text: string; headers: Headers }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text, headers: res.headers };
  } catch (e) {
    throw new NetError(e instanceof Error ? e.name : 'fetch');
  } finally {
    clearTimeout(timer);
  }
}

export function parseJson(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
