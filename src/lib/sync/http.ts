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
/** 사진 저장소(S3)가 올리기를 받지 않음 — 느린 연결·주소 만료 등이 많아 「잠깐 오류」로 다룬다(점검을 건너뛰지 않음) */
export class FileStoreError extends Error {
  constructor(
    public status: number,
    public code = '',
  ) {
    super(`S3 ${status} ${code}`);
  }
}

export const API_TIMEOUT_MS = 15_000;
export const FILE_TIMEOUT_MS = 120_000;
/** 파일 한 장 시간 제한: 2분 + 초당 100KB 로 보낼 시간(큰 도면·녹음이 느린 와이파이에서 영영 실패하지 않게) */
export const fileTimeoutMs = (size: number): number => FILE_TIMEOUT_MS + Math.ceil(size / 100);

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
