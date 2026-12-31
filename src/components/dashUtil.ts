/**
 * 사무실 화면 여러 곳이 같이 쓰는 것: 받기 주소(15분) 묶음 받기, 작은 그림 고르기, 내려받기 폴더로 저장.
 */
import { formatDate, todayIso } from '../lib/naming';
import { officeClient, sendTags, type TagOp } from '../lib/officeUpload';
import { api } from '../lib/sync/api';
import { URLS_MAX, type FileKind, type ViewDocPage, type ViewPhoto } from '../shared/sync-model';

/** 「오전 10:14」 */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
/** 「2026.12.31 오후 11:05」 — 화면에서만. 파일에 적는 때는 formatDateTime 그대로 */
export const dayClock = (ms: number) => `${formatDate(todayIso(new Date(ms)))} ${clock(ms)}`;

export type UrlMap = Map<string, string | null>;
export const ukey = (kind: FileKind, id: string) => `${kind}|${id}`;

export async function fetchUrls(pid: string, files: { kind: FileKind; id: string }[]): Promise<UrlMap> {
  const out: UrlMap = new Map();
  for (let i = 0; i < files.length; i += URLS_MAX) {
    const r = await api.urls(pid, files.slice(i, i + URLS_MAX));
    for (const u of r.urls) out.set(ukey(u.kind, u.id), u.url);
  }
  return out;
}

/** 세움터 항목 붙이기·빼기(한 번에 보낼 수 있는 만큼씩) */
export const patchTags = (pid: string, body: { add?: TagOp[]; remove?: TagOp[] }): Promise<void> => sendTags(pid, body, officeClient);

/** 화면에 보일 작은 그림(없으면 원본) */
export const thumbFile = (p: ViewPhoto): { kind: FileKind; id: string } | null => (p.thumb ? { kind: 'thumb', id: p.id } : p.uploaded ? { kind: 'photo', id: p.id } : null);
/** 올린 자료 한 쪽의 작은 그림(없으면 쪽 그림) */
export const pageThumbFile = (p: ViewDocPage): { kind: FileKind; id: string } | null => (p.thumbUp ? { kind: 'thumb', id: p.id } : p.uploaded ? { kind: 'page', id: p.id } : null);

/** 받은 파일을 내려받기 폴더로(메모리 주소는 곧 푼다) */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
