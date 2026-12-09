/**
 * 서버 함수 본체 — API 7개(docs/설계-서버·대시보드.md §4-3). AWS 를 직접 모르고 ports.ts 창구만 쓴다.
 *
 *   PUT   /p/{pid}/field              현장 기록 + 휴대폰이 가진 파일 목록 → 서버에 없는 파일 목록
 *   POST  /p/{pid}/files/upload-url   파일 하나 올릴 15분 주소(이미 있으면 바로 「확인됨」)
 *   POST  /p/{pid}/files/done         S3 가 저장 때 확인한 SHA-256·크기를 대조 → 확인 기록
 *   GET   /p                          점검 목록
 *   GET   /p/{pid}                    점검 하나(보이는 것만 계산 + 세움터 항목)
 *   POST  /p/{pid}/files/urls         받기 주소(15분, 최대 200개)
 *   PATCH /p/{pid}/tags               세움터 항목 붙이기·빼기
 *
 * 서버는 파일을 지우지 않는다(권한도 없음). 서버 기록(로그)에 메모·설명 글을 남기지 않는다.
 */
import {
  DEC_MAX,
  FILE_KINDS,
  InputError,
  MAX_BYTES,
  TAGS_MAX,
  URLS_MAX,
  computeView,
  decEntry,
  fileKey,
  fileMime,
  hexToBase64,
  isCurrentTag,
  isId,
  isSha,
  isTagLike,
  mergeAudio,
  mergePhoto,
  mergePin,
  mergeProject,
  mergeSheet,
  mergeTomb,
  okEntry,
  okMatch,
  parseFieldRequest,
  parseOk,
  stable,
  storedSheetOf,
  type FieldResponse,
  type FileKind,
  type ProjectListItem,
  type ServerState,
  type StoredProject,
  type StoredSheet,
  type WireAudio,
  type WirePhoto,
  type WirePin,
  type WireTomb,
} from '../../src/shared/sync-model';
import type { FileStore, Item, Store } from './ports';

export interface HttpEvent {
  /** API Gateway HTTP API 의 경로 이름, 예: 'PUT /p/{pid}/field' */
  routeKey: string;
  pathParameters?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { authorizer?: { jwt?: { claims?: Record<string, unknown> } } };
}
export interface HttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}
export interface Deps {
  store: Store;
  files: FileStore;
  now(): number;
  /** 로그인 앱 id(Cognito 앱 클라이언트) — 사용 토큰의 client_id 와 같아야 한다 */
  clientId: string;
  /** 오류 기록(메모·설명 글은 넣지 않음) */
  log?(msg: string): void;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

const MAX_BODY = 5 * 1024 * 1024;
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (statusCode: number, body: unknown): HttpResult => ({ statusCode, headers: { ...HEADERS }, body: JSON.stringify(body) });

export async function handle(ev: HttpEvent, deps: Deps): Promise<HttpResult> {
  try {
    // API Gateway 가 서명·만료·앱 id 를 확인한 뒤 들어온다. ID 토큰도 그 검사는 통과하므로 여기서 「사용 토큰」인지 한 번 더.
    const claims = ev.requestContext?.authorizer?.jwt?.claims ?? {};
    if (claims.token_use !== 'access' || claims.client_id !== deps.clientId) throw new HttpError(403, 'access-token-required');
    const pid = ev.pathParameters?.pid;
    if (pid !== undefined && !isId(pid)) throw new HttpError(400, 'pid');
    const body = readBody(ev);
    switch (ev.routeKey) {
      case 'PUT /p/{pid}/field':
        return json(200, await putField(deps, pid!, body));
      case 'POST /p/{pid}/files/upload-url':
        return json(200, await uploadUrl(deps, pid!, body));
      case 'POST /p/{pid}/files/done':
        return json(200, await fileDone(deps, pid!, body));
      case 'GET /p':
        return json(200, await listProjects(deps));
      case 'GET /p/{pid}':
        return json(200, await getProject(deps, pid!));
      case 'POST /p/{pid}/files/urls':
        return json(200, await fileUrls(deps, pid!, body));
      case 'PATCH /p/{pid}/tags':
        return json(200, await patchTags(deps, pid!, body));
      default:
        throw new HttpError(404, 'route');
    }
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.code });
    if (e instanceof InputError) return json(400, { error: 'input', what: e.message });
    deps.log?.(`error route=${ev.routeKey} name=${e instanceof Error ? e.name : typeof e}`);
    return json(500, { error: 'server' });
  }
}

function readBody(ev: HttpEvent): unknown {
  if (!ev.body) return undefined;
  if (ev.body.length > MAX_BODY) throw new HttpError(413, 'body-too-large');
  let text = ev.body;
  if (ev.isBase64Encoded) {
    const bin = atob(text);
    text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'json');
  }
}

const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'body');
  return v as Record<string, unknown>;
};

/** 동시에 n 개씩 */
async function pool(n: number, tasks: (() => Promise<void>)[]): Promise<void> {
  let i = 0;
  const run = async () => {
    while (i < tasks.length) await tasks[i++]();
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, run));
}

const pkOf = (pid: string) => `P#${pid}`;
const fileSk = (kind: FileKind, id: string) => `F#${kind}#${id}`;

/**
 * 읽고-합치고-쓰기. 그사이 다른 요청이 먼저 썼으면(rev 가 바뀜) 다시 읽어 합친다.
 * 합친 결과가 지금과 같으면 쓰지 않는다(같은 것을 몇 번 보내도 표가 안 바뀜).
 */
async function upsert<T>(store: Store, pk: string, sk: string, cur: Item | undefined, incoming: T, merge: (a: T | undefined, b: T) => T, extra?: (v: T) => Record<string, unknown>): Promise<void> {
  let item = cur;
  for (let attempt = 0; attempt < 8; attempt++) {
    const curVal = item?.d ? (JSON.parse(item.d) as T) : undefined;
    const next = merge(curVal, incoming);
    if (curVal !== undefined && stable(next) === stable(curVal)) return;
    const rev = item?.rev ?? 0;
    const ok = await store.update(pk, sk, { set: { d: JSON.stringify(next), rev: rev + 1, ...extra?.(next) }, ifRev: item ? rev : null });
    if (ok) return;
    item = await store.get(pk, sk);
  }
  throw new HttpError(503, 'busy');
}

/** 표의 줄들 → 보일지 계산에 넣을 모양 */
export function toState(items: Item[]): { state: ServerState; meta?: Item; bySk: Map<string, Item> } {
  const state: ServerState = { sheets: [], pins: [], photos: [], audios: [], tombs: [], files: [], tags: [] };
  const bySk = new Map<string, Item>();
  let meta: Item | undefined;
  for (const it of items) {
    bySk.set(it.SK, it);
    const d = it.d ? JSON.parse(it.d) : undefined;
    if (it.SK === 'META') {
      meta = it;
      if (d) state.project = d as StoredProject;
    } else if (it.SK.startsWith('S#')) {
      if (d) state.sheets.push(d as StoredSheet);
    } else if (it.SK.startsWith('R#')) {
      if (d) state.pins.push(d as WirePin);
    } else if (it.SK.startsWith('T#')) {
      if (d) state.tombs.push(d as WireTomb);
    } else if (it.SK.startsWith('E#F#')) {
      state.tags.push({ photoId: it.SK.slice(4), tags: it.tags ?? [] });
    } else if (it.SK.startsWith('F#')) {
      const [, kind, id] = it.SK.split('#') as [string, FileKind, string];
      state.files.push({ kind, id, ok: it.ok ?? [], dec: it.dec ?? [] });
      if (d && kind === 'photo') state.photos.push(d as WirePhoto);
      if (d && kind === 'audio') state.audios.push(d as WireAudio);
    }
  }
  return { state, meta, bySk };
}

async function refreshCounts(deps: Deps, pid: string): Promise<void> {
  const { state, meta } = toState(await deps.store.query(pkOf(pid)));
  if (!meta) return;
  const { counts } = computeView(state);
  if (meta.photos === counts.photos && meta.photosUp === counts.photosUp && meta.files === counts.files && meta.filesUp === counts.filesUp) return;
  await deps.store.update(pkOf(pid), 'META', { set: { ...counts } });
}

// ── PUT /p/{pid}/field ─────────────────────────────────────
async function putField(deps: Deps, pid: string, body: unknown): Promise<FieldResponse> {
  const now = deps.now();
  const { req, dropped, altered } = parseFieldRequest(body, pid, now);
  const { store } = deps;
  const pk = pkOf(pid);
  const bySk = new Map((await store.query(pk)).map((i) => [i.SK, i]));
  const tasks: (() => Promise<void>)[] = [];
  tasks.push(() =>
    upsert<StoredProject>(store, pk, 'META', bySk.get('META'), req.project, mergeProject, (v) => ({
      pid,
      name: v.name,
      date: v.date,
      updatedAt: v.updatedAt,
      GPK: 'PLIST',
      GSK: `${v.date || '0000-00-00'}#${pid}`,
    })),
  );
  for (const s of req.sheets) tasks.push(() => upsert(store, pk, `S#${s.id}`, bySk.get(`S#${s.id}`), storedSheetOf(s), mergeSheet));
  for (const p of req.pins) tasks.push(() => upsert(store, pk, `R#${p.id}`, bySk.get(`R#${p.id}`), p, mergePin));
  for (const p of req.photos) tasks.push(() => upsert(store, pk, fileSk('photo', p.id), bySk.get(fileSk('photo', p.id)), p, mergePhoto));
  for (const a of req.audios) tasks.push(() => upsert(store, pk, fileSk('audio', a.id), bySk.get(fileSk('audio', a.id)), a, mergeAudio));
  for (const t of req.tombstones) tasks.push(() => upsert(store, pk, `T#${t.id}`, bySk.get(`T#${t.id}`), t, mergeTomb));
  for (const f of req.files) {
    const dec = decEntry(f.size, f.mime);
    const decs = bySk.get(fileSk(f.kind, f.id))?.dec ?? [];
    // 알린 판은 파일마다 DEC_MAX 개까지(끝없이 늘려 저장 공간을 키우지 못하게)
    if (!decs.includes(dec) && decs.length < DEC_MAX)
      tasks.push(async () => {
        await store.update(pk, fileSk(f.kind, f.id), { add: { dec: [dec] } });
      });
  }
  await pool(16, tasks);

  // 서버에 없는(확인 안 된) 파일 — 「이 휴대폰에서만 지우기」 전에는 S3 를 실제로 다시 열어 본다
  const missing: FieldResponse['missing'] = [];
  await pool(
    16,
    req.files.map((f) => async () => {
      const sk = fileSk(f.kind, f.id);
      const ok = bySk.get(sk)?.ok;
      // 도면은 같은 층이 그림을 바꿀 수 있어 해시까지 맞아야 한다
      let m = f.kind === 'sheet' && !f.sha256 ? null : okMatch(ok, f.size, f.sha256);
      // 지우기 전 확인: 도면은 서버의 층 기록이 가리키는 그림이 바로 이 그림이어야 한다
      if (m && req.verify && f.kind === 'sheet') {
        const sd = (await store.get(pk, `S#${f.id}`))?.d;
        const planSha = sd ? (JSON.parse(sd) as StoredSheet).plan?.sha256 : undefined;
        if (planSha !== f.sha256) m = null;
      }
      if (m && req.verify) {
        const h = await deps.files.head(fileKey(pid, f.kind, f.id, m.sha256));
        if (!h || h.size !== m.size || h.sha256b64 !== hexToBase64(m.sha256)) {
          await store.update(pk, sk, { remove: { ok: [okEntry(m.sha256, m.size)] } });
          m = null;
        }
      }
      if (!m) missing.push({ kind: f.kind, id: f.id });
    }),
  );
  await refreshCounts(deps, pid);
  return { missing, dropped, altered, serverTime: now };
}

function fileArgs(body: unknown): { kind: FileKind; id: string; sha256: string; size: number; raw: Record<string, unknown> } {
  const b = obj(body);
  const kind = b.kind as FileKind;
  if (!FILE_KINDS.includes(kind)) throw new HttpError(400, 'kind');
  if (!isId(b.id)) throw new HttpError(400, 'id');
  if (!isSha(b.sha256)) throw new HttpError(400, 'sha256');
  const size = b.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) throw new HttpError(400, 'size');
  if (size > MAX_BYTES[kind]) throw new HttpError(413, 'file-too-large');
  return { kind, id: b.id, sha256: b.sha256, size, raw: b };
}

/**
 * 사진·녹음 원본은 바뀌지 않는다 → 한 번 확인된 뒤에는 다른 내용을 받지 않는다
 * (아이디를 가진 사람이 같은 사진 자리에 다른 그림을 끼워 넣지 못하게). 도면·작은 그림은 바뀔 수 있어 그대로.
 */
function checkSameContent(kind: FileKind, ok: readonly string[] | undefined, sha256: string): void {
  if (kind !== 'photo' && kind !== 'audio') return;
  const shas = (ok ?? []).map((e) => parseOk(e)?.sha256).filter(Boolean);
  if (shas.length && !shas.includes(sha256)) throw new HttpError(409, 'conflict');
}

// ── POST /p/{pid}/files/upload-url ─────────────────────────
async function uploadUrl(deps: Deps, pid: string, body: unknown) {
  const { kind, id, sha256, size, raw } = fileArgs(body);
  const mime = fileMime(kind, raw.mime);
  const it = await deps.store.get(pkOf(pid), fileSk(kind, id));
  // 현장 기록으로 먼저 알린 파일만(모르는 파일을 마구 올려 비용이 나가지 않게)
  if (!it?.dec?.includes(decEntry(size, mime))) throw new HttpError(409, 'undeclared');
  if (it.ok?.includes(okEntry(sha256, size))) return { done: true };
  checkSameContent(kind, it.ok, sha256);
  // 이미 올라와 있으면(PUT 은 됐는데 확인이 끊긴 경우) 다시 올리지 않고 바로 확인 — 같은 판이 쌓이지 않게
  const key = fileKey(pid, kind, id, sha256);
  const h = await deps.files.head(key);
  if (h && h.size === size && h.sha256b64 === hexToBase64(sha256)) {
    await deps.store.update(pkOf(pid), fileSk(kind, id), { add: { ok: [okEntry(sha256, size)] } });
    return { done: true };
  }
  const { url, headers } = await deps.files.presignPut(key, { contentType: mime, sha256b64: hexToBase64(sha256), size });
  return { done: false, url, headers, expiresIn: 900 };
}

// ── POST /p/{pid}/files/done ───────────────────────────────
async function fileDone(deps: Deps, pid: string, body: unknown) {
  const { kind, id, sha256, size } = fileArgs(body);
  const sk = fileSk(kind, id);
  const it = await deps.store.get(pkOf(pid), sk);
  if (!it?.dec?.some((d) => d.startsWith(`${size}:`))) throw new HttpError(409, 'undeclared');
  if (!it.ok?.includes(okEntry(sha256, size))) checkSameContent(kind, it.ok, sha256);
  const h = await deps.files.head(fileKey(pid, kind, id, sha256));
  if (!h) throw new HttpError(409, 'absent');
  if (h.size !== size || h.sha256b64 !== hexToBase64(sha256)) throw new HttpError(409, 'mismatch');
  if (!it.ok?.includes(okEntry(sha256, size))) await deps.store.update(pkOf(pid), sk, { add: { ok: [okEntry(sha256, size)] } });
  return { verified: true };
}

// ── GET /p ─────────────────────────────────────────────────
async function listProjects(deps: Deps): Promise<{ projects: ProjectListItem[] }> {
  const items = await deps.store.listProjects();
  return {
    projects: items
      .filter((i) => !i.hidden)
      .map((i) => ({
        id: String(i.pid ?? i.PK.slice(2)),
        name: String(i.name ?? ''),
        date: String(i.date ?? ''),
        photos: Number(i.photos ?? 0),
        photosUp: Number(i.photosUp ?? 0),
        files: Number(i.files ?? 0),
        filesUp: Number(i.filesUp ?? 0),
        updatedAt: Number(i.updatedAt ?? 0),
      })),
  };
}

// ── GET /p/{pid} ───────────────────────────────────────────
async function getProject(deps: Deps, pid: string) {
  const { state, meta } = toState(await deps.store.query(pkOf(pid)));
  if (!meta || meta.hidden) throw new HttpError(404, 'project');
  return { view: computeView(state) };
}

// ── POST /p/{pid}/files/urls ───────────────────────────────
async function fileUrls(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  if (!Array.isArray(b.files) || b.files.length > URLS_MAX) throw new HttpError(400, 'files');
  const { bySk } = toState(await deps.store.query(pkOf(pid)));
  const urls: { kind: FileKind; id: string; url: string | null }[] = [];
  for (const f of b.files as unknown[]) {
    const x = obj(f);
    const kind = x.kind as FileKind;
    if (!FILE_KINDS.includes(kind) || !isId(x.id)) throw new HttpError(400, 'file');
    const oks = (bySk.get(fileSk(kind, x.id))?.ok ?? []).map(parseOk).filter((v): v is { sha256: string; size: number } => !!v);
    let pick: { sha256: string } | undefined;
    if (kind === 'sheet') {
      const sheetD = bySk.get(`S#${x.id}`)?.d;
      const sha = sheetD ? (JSON.parse(sheetD) as StoredSheet).plan?.sha256 : undefined;
      pick = oks.find((o) => o.sha256 === sha);
    } else if (kind === 'thumb') pick = oks.sort((p, q) => p.size - q.size)[0];
    else pick = oks[0];
    urls.push({ kind, id: x.id, url: pick ? await deps.files.presignGet(fileKey(pid, kind, x.id, pick.sha256)) : null });
  }
  return { urls, expiresIn: 900 };
}

// ── PATCH /p/{pid}/tags ────────────────────────────────────
async function patchTags(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  const add = b.add === undefined ? [] : b.add;
  const remove = b.remove === undefined ? [] : b.remove;
  if (!Array.isArray(add) || !Array.isArray(remove) || add.length + remove.length > TAGS_MAX) throw new HttpError(400, 'tags');
  const ops = new Map<string, { add: Set<string>; remove: Set<string> }>();
  const opOf = (photoId: string) => {
    let o = ops.get(photoId);
    if (!o) ops.set(photoId, (o = { add: new Set(), remove: new Set() }));
    return o;
  };
  for (const a of add) {
    const x = obj(a);
    if (!isId(x.photoId) || !isCurrentTag(x.tag)) throw new HttpError(400, 'tag');
    opOf(x.photoId).add.add(x.tag);
  }
  for (const r of remove) {
    const x = obj(r);
    if (!isId(x.photoId) || !isTagLike(x.tag)) throw new HttpError(400, 'tag');
    const o = opOf(x.photoId);
    if (o.add.has(x.tag)) throw new HttpError(400, 'tag-both');
    o.remove.add(x.tag);
  }
  // 집합에 더하기·빼기라서 두 PC 가 동시에 다른 항목을 붙여도 둘 다 남는다
  await pool(
    8,
    [...ops].map(([photoId, o]) => async () => {
      const sk = `E#F#${photoId}`;
      if (o.add.size) await deps.store.update(pkOf(pid), sk, { add: { tags: [...o.add] } });
      if (o.remove.size) await deps.store.update(pkOf(pid), sk, { remove: { tags: [...o.remove] } });
    }),
  );
  return { ok: true };
}
