/**
 * 사무실 PC 에서 현장 사진 자리로 올리기(2026-12-15) — 휴대폰 카메라 사진 넣기·점검 합치기가 같이 쓴다.
 * 서버는 그대로(휴대폰이 쓰는 길 그대로): 파일 알리기 → 올리기 주소 → S3 → 확인 → **확인된 것만** 기록 만들기.
 * 기록을 먼저 만들지 않는 까닭: 올리다 창이 닫히면 열리지 않는 사진이 남는다.
 */
import { FIELD_BATCH, HIDE_MAX, TAGS_MAX, type FieldRequest, type FieldResponse, type FileKind, type HideKind, type WireProject } from '../shared/sync-model';
import type { FieldItems } from './officePhotos';
import { api, fetchFile, putFile, type UploadTicket } from './sync/api';
import { AuthError, StatusError } from './sync/http';

export type TagOp = { photoId: string; tag: string };
export type HideOp = { kind: HideKind; id: string; hidden: boolean };
/** 서버와 말하는 부분(시험에서 바꿔 끼움) */
export interface OfficeClient {
  putField(pid: string, body: Partial<FieldRequest> & { project: WireProject }): Promise<FieldResponse>;
  uploadUrl(pid: string, f: { kind: FileKind; id: string; sha256: string; size: number; mime: string }): Promise<UploadTicket>;
  done(pid: string, f: { kind: FileKind; id: string; sha256: string; size: number }): Promise<unknown>;
  putFile(url: string, headers: Record<string, string>, blob: Blob): Promise<void>;
  urls(pid: string, files: { kind: FileKind; id: string }[]): Promise<{ urls: { kind: FileKind; id: string; url: string | null }[] }>;
  fetchFile(url: string, size?: number): Promise<Blob>;
  tags(pid: string, body: { add: TagOp[]; remove: TagOp[] }): Promise<unknown>;
  hide(pid: string, items: HideOp[]): Promise<unknown>;
}
export const officeClient: OfficeClient = {
  putField: (pid, body) => api.putField(pid, body),
  uploadUrl: (pid, f) => api.uploadUrl(pid, f),
  done: (pid, f) => api.done(pid, f),
  putFile,
  urls: (pid, files) => api.urls(pid, files),
  tags: (pid, body) => api.tags(pid, body),
  hide: (pid, items) => api.hide(pid, items),
  // 2분 + 초당 100KB 로 받을 시간(큰 사진이 느린 인터넷에서 영영 실패하지 않게)
  fetchFile: (url, size = 0) => fetchFile(url, 120_000 + Math.ceil(size / 100)),
};

export const fkey = (f: { kind: FileKind; id: string }): string => `${f.kind}|${f.id}`;
const RETRY_WAIT_MS = [500, 2000];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** 다시 해도 되는 실패인가(로그인 풀림·서버가 거절한 것은 다시 해도 같다. 408·429 는 「지금 바쁨」이라 다시) */
const retryable = (e: unknown) => !(e instanceof AuthError) && !(e instanceof StatusError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429);

/**
 * n 개씩 동시에. 한 개가 실패해도 나머지는 계속하고, 로그인이 풀리면 새 일은 시작하지 않는다.
 * 돌던 일이 **모두 끝난 뒤에** 돌아온다(먼저 돌아오면 남은 일이 끝나며 「진행 중」 창을 다시 띄움).
 */
export async function eachOf<T>(n: number, items: readonly T[], run: (t: T) => Promise<void>, onFail: (t: T, e: unknown) => void): Promise<void> {
  let i = 0;
  let auth: AuthError | null = null;
  const worker = async () => {
    while (!auth && i < items.length) {
      const it = items[i++];
      try {
        await run(it);
      } catch (e) {
        if (e instanceof AuthError) auth ??= e;
        onFail(it, e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  if (auth) throw auth;
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      return await fn();
    } catch (e) {
      if (k >= RETRY_WAIT_MS.length || !retryable(e)) throw e;
      await sleep(RETRY_WAIT_MS[k]);
    }
  }
}

export interface UploadFile {
  kind: FileKind;
  id: string;
  blob: Blob;
  mime: string;
  sha256: string;
}

/** 파일들을 알리고 올린다. 서버가 확인한 파일만 돌려준다(실패한 것은 빠짐). 이미 올라가 있으면 다시 올리지 않는다 */
export async function uploadFiles(pid: string, project: WireProject, files: readonly UploadFile[], client: OfficeClient, onFile?: () => void): Promise<Set<string>> {
  const ok = new Set<string>();
  for (let i = 0; i < files.length; i += FIELD_BATCH) {
    const part = files.slice(i, i + FIELD_BATCH);
    const r = await retry(() => client.putField(pid, { project, files: part.map((f) => ({ kind: f.kind, id: f.id, size: f.blob.size, mime: f.mime, sha256: f.sha256 })) }));
    // 서버가 받지 않은 줄이 있으면 「이미 올라감」으로 잘못 세지 않게 멈춘다
    if (r.dropped) throw new Error('서버가 받지 않은 파일이 있어요. 화면을 다시 불러온 뒤 다시 해 주세요.');
    const missing = new Set(r.missing.map(fkey));
    const todo: UploadFile[] = [];
    for (const f of part) {
      if (missing.has(fkey(f))) todo.push(f);
      else {
        ok.add(fkey(f));
        onFile?.();
      }
    }
    await eachOf(
      3,
      todo,
      async (f) => {
        const ref = { kind: f.kind, id: f.id, sha256: f.sha256, size: f.blob.size };
        await retry(async () => {
          const t = await client.uploadUrl(pid, { ...ref, mime: f.mime });
          if (t.done) return;
          if (!t.url || !t.headers) throw new StatusError(502, 'bad-ticket');
          await client.putFile(t.url, t.headers, f.blob);
          await client.done(pid, ref);
        });
        ok.add(fkey(f));
        onFile?.();
      },
      () => onFile?.(),
    );
  }
  return ok;
}

/** 기록(층·핀·사진·녹음 줄) 보내기 — 200개씩. 층·핀을 맨 앞에 두어 사진이 갈 자리가 먼저 생기게 */
export async function sendItems(pid: string, project: WireProject, items: FieldItems, client: OfficeClient): Promise<void> {
  type Part = keyof FieldItems;
  const list: [Part, unknown][] = [
    ...items.sheets.map((x): [Part, unknown] => ['sheets', x]),
    ...items.pins.map((x): [Part, unknown] => ['pins', x]),
    ...items.photos.map((x): [Part, unknown] => ['photos', x]),
    ...items.audios.map((x): [Part, unknown] => ['audios', x]),
  ];
  for (let i = 0; i < list.length; i += FIELD_BATCH) {
    const body: FieldItems = { sheets: [], pins: [], photos: [], audios: [] };
    for (const [k, v] of list.slice(i, i + FIELD_BATCH)) (body[k] as unknown[]).push(v);
    const r = await retry(() => client.putField(pid, { project, ...body }));
    if (r.dropped) throw new Error('서버가 받지 않은 기록이 있어요. 화면을 다시 불러온 뒤 다시 해 주세요.');
  }
}

/** 세움터 항목 붙이기·빼기(한 번에 보낼 수 있는 만큼씩) */
export async function sendTags(pid: string, body: { add?: TagOp[]; remove?: TagOp[] }, client: OfficeClient): Promise<void> {
  const list = [...(body.add ?? []).map((x) => ({ ...x, op: 'add' as const })), ...(body.remove ?? []).map((x) => ({ ...x, op: 'remove' as const }))];
  for (let i = 0; i < list.length; i += TAGS_MAX) {
    const part = list.slice(i, i + TAGS_MAX);
    const of = (op: 'add' | 'remove') => part.filter((x) => x.op === op).map(({ photoId, tag }) => ({ photoId, tag }));
    await retry(() => client.tags(pid, { add: of('add'), remove: of('remove') }));
  }
}
/** 휴지통에 넣기·되살리기 */
export async function sendHides(pid: string, items: readonly HideOp[], client: OfficeClient): Promise<void> {
  for (let i = 0; i < items.length; i += HIDE_MAX) await retry(() => client.hide(pid, items.slice(i, i + HIDE_MAX)));
}

/** 한 번에 받는 주소 수 — 주소는 15분이라 많이 받아 두면 뒤엣것이 끊긴다 */
const URL_CHUNK = 50;
export interface WantFile {
  kind: FileKind;
  id: string;
  /** 알면 받은 크기까지 맞는지 본다(받다 끊긴 파일을 온전한 것으로 치지 않게) */
  size?: number;
}

/** 파일들을 받는다. 세 번까지 다시 받고, 그래도 안 된 것은 missing 으로 */
export async function downloadFiles(pid: string, files: readonly WantFile[], client: OfficeClient, onFile?: (done: number) => void): Promise<{ blobs: Map<string, Blob>; missing: WantFile[] }> {
  const blobs = new Map<string, Blob>();
  const uniq = [...new Map(files.map((f) => [fkey(f), f])).values()];
  let left = uniq;
  for (let round = 0; round < 3 && left.length; round++) {
    if (round) await sleep(RETRY_WAIT_MS[round - 1]);
    const failed: WantFile[] = [];
    for (let i = 0; i < left.length; i += URL_CHUNK) {
      const part = left.slice(i, i + URL_CHUNK);
      let urls: Map<string, string | null>;
      try {
        urls = new Map((await client.urls(pid, part.map(({ kind, id }) => ({ kind, id })))).urls.map((u) => [fkey(u), u.url]));
      } catch (e) {
        if (e instanceof AuthError) throw e;
        failed.push(...part);
        continue;
      }
      await eachOf(
        4,
        part,
        async (f) => {
          const url = urls.get(fkey(f));
          if (!url) throw new Error('no-url');
          const b = await client.fetchFile(url, f.size);
          if (f.size !== undefined && f.size > 0 && b.size !== f.size) throw new Error('size');
          blobs.set(fkey(f), b);
          onFile?.(blobs.size);
        },
        (f) => failed.push(f),
      );
    }
    left = failed;
  }
  return { blobs, missing: left };
}
