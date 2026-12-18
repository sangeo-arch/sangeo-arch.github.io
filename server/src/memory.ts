/**
 * 가짜 표·가짜 S3(메모리). 자동 시험과 가짜 서버(fake-server.ts)가 쓴다.
 * 실제와 같게 하려는 것: 조건부 쓰기(rev), 집합 더하기·빼기, 그리고 S3 가 올리기 때
 * 서명된 형식·해시·크기를 확인하고 내용의 SHA-256 이 다르면 거절(BadDigest)하는 것.
 */
import { hexToBase64, ROWS_READ_MAX } from '../../src/shared/sync-model';
import type { FileHead, FileStore, Item, Store, UpdateOp } from './ports';

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
/** 다른 요청이 끼어들 틈(실제 네트워크처럼) */
const gap = () => Promise.resolve();

export class MemoryStore implements Store {
  private data = new Map<string, Map<string, Item>>();
  /** 시험용: 쓰기 횟수 */
  writes = 0;

  async query(pk: string): Promise<Item[]> {
    await gap();
    const part = this.data.get(pk);
    // 실제(aws.ts)와 같게: 한 점검의 줄이 읽기 상한을 넘으면 자르지 않고 오류
    if ((part?.size ?? 0) > ROWS_READ_MAX) throw new Error('too-many-rows');
    return [...(part?.values() ?? [])].map(clone).sort((a, b) => (a.SK < b.SK ? -1 : a.SK > b.SK ? 1 : 0));
  }

  async get(pk: string, sk: string): Promise<Item | undefined> {
    await gap();
    return clone(this.data.get(pk)?.get(sk));
  }

  async update(pk: string, sk: string, op: UpdateOp): Promise<boolean> {
    await gap();
    let part = this.data.get(pk);
    const cur = part?.get(sk);
    // DynamoDB 조건과 같게: null = 줄이 없을 때만, 숫자 = rev 가 그 값(0 이면 rev 칸이 없을 때도)
    if (op.ifRev === null && cur) return false;
    if (typeof op.ifRev === 'number') {
      const rev = cur?.rev;
      if (!(rev === op.ifRev || (op.ifRev === 0 && rev === undefined))) return false;
    }
    const next: Item = cur ? clone(cur) : { PK: pk, SK: sk };
    for (const [k, v] of Object.entries(op.set ?? {})) next[k] = clone(v);
    for (const [k, vals] of Object.entries(op.add ?? {})) next[k] = [...new Set([...((next[k] as string[] | undefined) ?? []), ...vals])].sort();
    for (const [k, vals] of Object.entries(op.remove ?? {})) {
      const left = ((next[k] as string[] | undefined) ?? []).filter((x) => !vals.includes(x));
      if (left.length) next[k] = left;
      else delete next[k]; // DynamoDB 도 빈 집합은 칸을 없앤다
    }
    if (!part) this.data.set(pk, (part = new Map()));
    part.set(sk, next);
    this.writes += 1;
    return true;
  }

  async listProjects(): Promise<Item[]> {
    await gap();
    const metas: Item[] = [];
    for (const part of this.data.values()) {
      const m = part.get('META');
      if (m && m.GPK === 'PLIST') metas.push(clone(m));
    }
    return metas.sort((a, b) => String(b.GSK).localeCompare(String(a.GSK)));
  }

  /** 시험용: 표 전체 */
  dump(): Item[] {
    return [...this.data.values()].flatMap((p) => [...p.values()]).map(clone);
  }

  /** 시험용: 줄 하나를 손으로 바꾸기 */
  poke(pk: string, sk: string, patch: Record<string, unknown>): void {
    const it = this.data.get(pk)?.get(sk);
    if (it) Object.assign(it, patch);
  }
}

interface Grant {
  method: 'PUT' | 'GET';
  key: string;
  exp: number;
  contentType?: string;
  sha256b64?: string;
  size?: number;
}

export async function sha256Base64(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return hexToBase64(Array.from(d, (b) => b.toString(16).padStart(2, '0')).join(''));
}

export interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
  sha256b64: string;
}

/** 가짜 S3. 주소는 `${base}/files/{key}?t={표}` 모양 — 실제 서명 대신 메모리 속 허가 표를 쓴다. */
export class MemoryFiles implements FileStore {
  objects = new Map<string, StoredObject>();
  private grants = new Map<string, Grant>();

  constructor(
    private base: string,
    private now: () => number,
  ) {}

  private grant(g: Grant): string {
    const t = crypto.randomUUID();
    this.grants.set(t, g);
    return `${this.base}/files/${encodeURIComponent(g.key)}?t=${t}`;
  }

  async presignPut(key: string, o: { contentType: string; sha256b64: string; size: number }) {
    const url = this.grant({ method: 'PUT', key, exp: this.now() + 900_000, ...o });
    return { url, headers: { 'content-type': o.contentType, 'x-amz-checksum-sha256': o.sha256b64 } };
  }

  async presignGet(key: string): Promise<string> {
    return this.grant({ method: 'GET', key, exp: this.now() + 900_000 });
  }

  async head(key: string): Promise<FileHead | null> {
    const o = this.objects.get(key);
    return o ? { size: o.bytes.length, sha256b64: o.sha256b64 } : null;
  }

  private check(url: string, method: 'PUT' | 'GET'): Grant | null {
    const u = new URL(url, 'http://x');
    const g = this.grants.get(u.searchParams.get('t') ?? '');
    const key = decodeURIComponent(u.pathname.replace(/^.*?\/files\//, ''));
    if (!g || g.method !== method || g.key !== key || g.exp < this.now()) return null;
    return g;
  }

  /** S3 처럼 올리기를 받는다(머리글 이름은 소문자로) */
  async put(url: string, headers: Record<string, string | undefined>, body: Uint8Array): Promise<{ status: number; code?: string }> {
    const g = this.check(url, 'PUT');
    if (!g) return { status: 403, code: 'AccessDenied' };
    // 서명에 묶인 머리글이 다르면 서명 불일치
    if (headers['content-type'] !== g.contentType || headers['x-amz-checksum-sha256'] !== g.sha256b64 || body.length !== g.size)
      return { status: 403, code: 'SignatureDoesNotMatch' };
    const actual = await sha256Base64(body);
    if (actual !== g.sha256b64) return { status: 400, code: 'BadDigest' };
    this.objects.set(g.key, { bytes: body.slice(), contentType: g.contentType!, sha256b64: actual });
    return { status: 200 };
  }

  async get(url: string): Promise<{ status: number; object?: StoredObject }> {
    const g = this.check(url, 'GET');
    if (!g) return { status: 403 };
    const o = this.objects.get(g.key);
    return o ? { status: 200, object: o } : { status: 404 };
  }
}
