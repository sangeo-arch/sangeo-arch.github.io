/** 서버 API 16개를 부르는 곳(요청마다 시간 제한: API 15초, 파일 한 장 2분) */
import type { BuildingInfo, CheckItem, DocInput, FieldRequest, FieldResponse, FileKind, HideKind, PriorItem, ProjectListItem, ProjectView, Stage } from '../../shared/sync-model';
import { accessToken } from './auth';
import { SYNC } from './config';
import { splitPanoView } from '../panoPin';
import { API_TIMEOUT_MS, AuthError, FILE_TIMEOUT_MS, FileStoreError, NetError, StatusError, fetchBody, fileTimeoutMs, parseJson } from './http';

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!SYNC) throw new AuthError('no-server');
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(attempt > 0);
    const r = await fetchBody(
      `${SYNC.apiUrl}${path}`,
      {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      },
      API_TIMEOUT_MS,
    );
    // 사용 토큰이 막 끝났으면 한 번 새로 받아 다시
    if (r.status === 401 && attempt === 0) continue;
    if (r.status === 401) throw new AuthError('unauthorized');
    const data = parseJson(r.text);
    if (!r.ok) throw new StatusError(r.status, String(data.error ?? ''));
    return data as T;
  }
  throw new AuthError('unauthorized');
}

const p = (pid: string) => `/p/${encodeURIComponent(pid)}`;

export interface UploadTicket {
  done: boolean;
  url?: string;
  headers?: Record<string, string>;
}

export const api = {
  putField: (pid: string, body: Partial<FieldRequest> & { project: FieldRequest['project'] }) => call<FieldResponse>('PUT', `${p(pid)}/field`, body),
  uploadUrl: (pid: string, f: { kind: FileKind; id: string; sha256: string; size: number; mime: string }) => call<UploadTicket>('POST', `${p(pid)}/files/upload-url`, f),
  done: (pid: string, f: { kind: FileKind; id: string; sha256: string; size: number }) => call<{ verified: boolean }>('POST', `${p(pid)}/files/done`, f),
  list: () => call<{ projects: ProjectListItem[] }>('GET', '/p'),
  /** 360 자리와 360 원본은 여기서 갈라 view.panos 에만 둔다(하자 핀·보고서 사진과 섞이지 않게) */
  get: async (pid: string): Promise<{ view: ProjectView }> => ({ view: splitPanoView((await call<{ view: ProjectView }>('GET', p(pid))).view) }),
  urls: (pid: string, files: { kind: FileKind; id: string }[]) => call<{ urls: { kind: FileKind; id: string; url: string | null }[] }>('POST', `${p(pid)}/files/urls`, { files }),
  tags: (pid: string, body: { add?: { photoId: string; tag: string }[]; remove?: { photoId: string; tag: string }[] }) => call<{ ok: boolean }>('PATCH', `${p(pid)}/tags`, body),
  building: (pid: string, body: { building: BuildingInfo; ledger?: { id: string; name: string; mime: string; size: number; sha256: string } }) =>
    call<{ ok: boolean }>('PATCH', `${p(pid)}/building`, body),
  stage: (pid: string, stage: Stage) => call<{ ok: boolean; stage: Stage }>('PATCH', `${p(pid)}/stage`, { stage }),
  trash: (pid: string, trashed: boolean) => call<{ ok: boolean }>('PATCH', `${p(pid)}/trash`, { trashed }),
  hide: (pid: string, items: { kind: HideKind; id: string; hidden: boolean }[]) => call<{ ok: boolean }>('PATCH', `${p(pid)}/hide`, { items }),
  trashList: () => call<{ projects: ProjectListItem[] }>('GET', '/trash'),
  // 2026-12-11: 사무실에서 올린 자료 · 지난번 지적 · 받을 서류 확인표
  /** declare = 파일 알리기만(1단계). 다 올린 뒤 declare 없이 다시 보내면 자료가 생긴다(2단계) */
  doc: (pid: string, doc: DocInput, declare = false) => call<{ ok: boolean }>('PATCH', `${p(pid)}/docs`, declare ? { doc, declare: true } : { doc }),
  prior: (pid: string) => call<{ prior: unknown }>('GET', `${p(pid)}/prior`),
  putPrior: (pid: string, items: PriorItem[], base: number) => call<{ ok: boolean; at: number }>('PUT', `${p(pid)}/prior`, { items, base }),
  putCheck: (pid: string, items: CheckItem[], base: number) => call<{ ok: boolean; at: number }>('PUT', `${p(pid)}/check`, { items, base }),
};

/** 미리 서명된 주소로 파일 하나 올리기(사진 한 장 2분 + 크기만큼) */
export async function putFile(url: string, headers: Record<string, string>, blob: Blob): Promise<void> {
  const r = await fetchBody(url, { method: 'PUT', headers, body: blob, cache: 'no-store' }, fileTimeoutMs(blob.size));
  if (!r.ok) throw new FileStoreError(r.status, (r.text.match(/<Code>([^<]+)<\/Code>/) ?? [])[1] ?? 's3');
}

/** 받기 주소에서 파일을 메모리로 받는다(디스크 캐시에 남기지 않게 no-store) */
export async function fetchFile(url: string, timeoutMs = FILE_TIMEOUT_MS): Promise<Blob> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctl.signal });
    if (!res.ok) throw new StatusError(res.status, 'download');
    return await res.blob();
  } catch (e) {
    if (e instanceof StatusError) throw e;
    throw new NetError('download');
  } finally {
    clearTimeout(timer);
  }
}
