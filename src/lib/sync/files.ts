/**
 * 휴대폰이 가진 실제 파일 목록과 해시. 「남은 것」 = 이 목록 중 서버 확인 기록에 없는 것(따로 대기열 없음).
 * 사진·녹음은 원본이 안 바뀌므로 (종류, id) 로, 작은 그림은 크기로, 도면만 해시로(updatedAt 마다) 같은지 본다.
 */
import { MAX_BYTES, isId, type FileKind } from '../../shared/sync-model';
import { isNoPlan, type ProjectData } from '../types';
import { getHashes, putHash, type HashMemo, type VerifiedFile } from './localdb';

export interface LocalFile {
  kind: FileKind;
  id: string;
  blob: Blob;
  mime: string;
  size: number;
  /** 같은 파일인지 판단용(해시 기억) */
  stamp: string;
}

export function localFiles(d: ProjectData): LocalFile[] {
  const out: LocalFile[] = [];
  for (const s of d.sheets) {
    // 도면 없는 곳은 파일이 없다
    if (isNoPlan(s)) continue;
    out.push({ kind: 'sheet', id: s.id, blob: s.blob, mime: s.mime, size: s.blob.size, stamp: `${s.blob.size}@${s.updatedAt}` });
  }
  for (const p of d.photos) {
    out.push({ kind: 'photo', id: p.id, blob: p.blob, mime: p.mime, size: p.blob.size, stamp: `${p.blob.size}` });
    // 작은 그림을 아직 못 만들었으면 원본 그대로가 들어 있다 → 따로 올리지 않는다(내보내기와 같은 규칙)
    if (p.thumb && p.thumb.size > 0 && p.thumb.size !== p.blob.size) out.push({ kind: 'thumb', id: p.id, blob: p.thumb, mime: p.thumb.type || 'image/jpeg', size: p.thumb.size, stamp: `${p.thumb.size}` });
  }
  for (const a of d.audios) out.push({ kind: 'audio', id: a.id, blob: a.blob, mime: a.mime, size: a.blob.size, stamp: `${a.blob.size}` });
  return out;
}

/** 서버에 보낼 수 있는가(0 이거나 상한 넘거나 id 가 서버 규칙에 안 맞으면 「남음」에 남는다 — 지우기도 막힘) */
export const sendable = (f: Pick<LocalFile, 'kind' | 'size' | 'id'>): boolean => f.size > 0 && f.size <= MAX_BYTES[f.kind] && isId(f.id);

export const hashKey = (pid: string, f: Pick<LocalFile, 'kind' | 'id'>) => `${pid}|${f.kind}|${f.id}`;

/** 기억해 둔 해시(같은 파일일 때만) */
export function knownHash(memo: Map<string, HashMemo>, pid: string, f: LocalFile): string | undefined {
  const h = memo.get(hashKey(pid, f));
  return h && h.stamp === f.stamp ? h.sha256 : undefined;
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  let s = '';
  for (const x of d) s += x.toString(16).padStart(2, '0');
  return s;
}

/** 해시를 구한다(기억에 있으면 그것). 읽지 못하면 null — 그 파일은 「남음」에 남는다 */
export async function hashOf(memo: Map<string, HashMemo>, pid: string, f: LocalFile): Promise<string | null> {
  const known = knownHash(memo, pid, f);
  if (known) return known;
  try {
    const sha256 = await sha256Hex(f.blob);
    const h = { key: hashKey(pid, f), pid, stamp: f.stamp, sha256 };
    memo.set(h.key, h);
    await putHash(h);
    return sha256;
  } catch {
    return null;
  }
}

export { getHashes };

/** 서버가 확인한 파일인가 — 도면은 지금 그림의 해시까지 같아야 한다 */
export function isVerified(v: Map<string, VerifiedFile>, memo: Map<string, HashMemo>, pid: string, f: LocalFile): boolean {
  const r = v.get(`${f.kind}|${f.id}`);
  if (!r || r.size !== f.size) return false;
  if (f.kind !== 'sheet') return true;
  const sha = knownHash(memo, pid, f);
  return !!sha && r.sha256 === sha;
}
