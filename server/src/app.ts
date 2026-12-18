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
 *   PATCH /p/{pid}/building           건물 정보(+ 건축물대장 파일 알리기) — 사무실 화면
 *   PATCH /p/{pid}/stage              진행 상태(점검 중·보고서 작성·납품 완료) — 사무실 화면
 *   PATCH /p/{pid}/trash              점검을 휴지통으로 / 되살리기(숨김 표시만, 자료는 그대로)
 *   PATCH /p/{pid}/hide               기록·사진을 휴지통으로 / 되살리기
 *   GET   /trash                      휴지통에 있는 점검(기한 없음)
 *   PATCH /p/{pid}/docs               사무실에서 올린 자료(서류·소유자 제공 사진) 파일 알리기 → 다 올린 뒤 만들기·제목 고치기 — 2026-12-11
 *   PUT   /p/{pid}/prior              지난번 지적 목록 저장(사무실 화면, 겹치면 409 stale)
 *   GET   /p/{pid}/prior              지난번 지적 목록 읽기(휴대폰 — 목록 글뿐)
 *   PUT   /p/{pid}/check              받을 서류 확인표 저장(사무실 화면, 겹치면 409 stale)
 *
 * 서버는 파일을 지우지 않는다(권한도 없음). 서버 기록(로그)에 메모·설명 글을 남기지 않는다.
 */
import {
  DEC_MAX,
  DOCS_MAX,
  DOC_PAGES_TOTAL_MAX,
  FILE_KINDS,
  HIDE_KINDS,
  HIDE_MAX,
  parseCheckItems,
  parseDocInput,
  parsePriorItems,
  sameDocFiles,
  type CheckList,
  type DocInput,
  type HideKind,
  type PriorList,
  type StoredDoc,
  addressOf,
  cleanBuilding,
  mergeHide,
  hideSk,
  InputError,
  isStage,
  stageOf,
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
  type WireHide,
  type WireTomb,
  DOCS_HARD_MAX,
  DOC_PAGES_HARD_MAX,
  LOOSE_FRESH_MAX,
  LOOSE_FRESH_MS,
  LOOSE_HARD_MAX,
  ROWS_MAX,
  FUTURE_SKEW_MS,
  type FieldRecordKind,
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
      case 'PATCH /p/{pid}/building':
        return json(200, await patchBuilding(deps, pid!, body));
      case 'PATCH /p/{pid}/stage':
        return json(200, await patchStage(deps, pid!, body));
      case 'PATCH /p/{pid}/trash':
        return json(200, await patchTrash(deps, pid!, body));
      case 'PATCH /p/{pid}/hide':
        return json(200, await patchHide(deps, pid!, body));
      case 'GET /trash':
        return json(200, await listTrash(deps));
      case 'PATCH /p/{pid}/docs':
        return json(200, await patchDoc(deps, pid!, body));
      case 'PUT /p/{pid}/prior':
        return json(200, await putList(deps, pid!, body, 'PRIOR', parsePriorItems));
      case 'GET /p/{pid}/prior':
        return json(200, await getPrior(deps, pid!));
      case 'PUT /p/{pid}/check':
        return json(200, await putList(deps, pid!, body, 'CHECK', parseCheckItems));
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
async function pool(n: number, tasks: (() => Promise<unknown>)[]): Promise<void> {
  let i = 0;
  const run = async () => {
    while (i < tasks.length) await tasks[i++]();
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, run));
}

const pkOf = (pid: string) => `P#${pid}`;
const fileSk = (kind: FileKind, id: string) => `F#${kind}#${id}`;

/**
 * 시계가 빠른 기기의 기록 판을 처음 받은 서버 시각(줄의 `fut` 칸, 「판 시각:처음 받은 서버 시각」 글자들).
 * 같은 판이 다시 오면 그 시각으로 잘라 시각이 늘지 않게 한다(parseFieldRequest 의 baseOf). 기록마다 FUT_MAX 개까지(늦은 판부터).
 */
const FUT_MAX = 8;
const futParse = (list: unknown): { raw: number; at: number }[] =>
  (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === 'string' ? x.split(':').map(Number) : []))
    .filter((v) => v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]))
    .map(([raw, at]) => ({ raw, at }));
/**
 * 이 판을 자를 서버 시각. 기억한 판이면 처음 받은 때.
 * 처음 온 판인데 아직 미래 시각이면서 이 줄에 그보다 늦은 판이 이미 기억돼 있으면(같은 빠른 시계의 더 옛 판이 늦게 도착 — zip 으로 옮긴 사본 등),
 * 그 늦은 판을 받은 때보다 조금 이르게 — 옛 판이 새 판을 이기지 않게(2026-12-19 검토).
 * 미래가 아닌 시각(사무실 PC·바른 시계)에는 이 규칙을 쓰지 않는다: 시계가 다른 기기끼리는 판 시각 크기로 앞뒤를 정할 수 없다.
 */
export function futAt(list: unknown, raw: number, now: number): number | undefined {
  const es = futParse(list);
  const hit = es.find((e) => e.raw === raw);
  if (hit) return hit.at;
  if (raw <= now + FUTURE_SKEW_MS) return undefined;
  const newer = es.filter((e) => e.raw > raw).map((e) => e.at - 1);
  return newer.length ? Math.min(now, ...newer) : undefined;
}
/** 기억에 더한 새 목록. 이미 있거나(같은 판) 너무 옛 판이라 남지 못하면 undefined(쓸 것 없음) */
export function futAdd(list: unknown, e: { raw: number; at: number }): string[] | undefined {
  const cur = futParse(list);
  if (cur.some((x) => x.raw === e.raw)) return undefined;
  const next = [...cur, e].sort((a, b) => b.raw - a.raw).slice(0, FUT_MAX);
  return next.includes(e) ? next.map((x) => `${x.raw}:${x.at}`) : undefined;
}

/**
 * 읽고-합치고-쓰기. 그사이 다른 요청이 먼저 썼으면(rev 가 바뀜) 다시 읽어 합친다.
 * 합친 결과가 지금과 같으면 쓰지 않는다(같은 것을 몇 번 보내도 표가 안 바뀜).
 * mem = 이번에 처음 받아 시각을 자른 판(줄의 `fut` 에 기억). 기록이 지는 판이어도 기억은 남긴다(다시 와도 같은 시각으로 지게).
 * 합친 기록이 바뀌었을 때만 true(기억만 적은 것은 「받아 바꿈」이 아니다 — recvAt·fieldAt 을 올리지 않음).
 */
async function upsert<T>(
  store: Store,
  pk: string,
  sk: string,
  cur: Item | undefined,
  incoming: T,
  merge: (a: T | undefined, b: T) => T,
  extra?: (v: T) => Record<string, unknown>,
  mem?: { raw: number; at: number },
): Promise<boolean> {
  let item = cur;
  for (let attempt = 0; attempt < 8; attempt++) {
    const curVal = item?.d ? (JSON.parse(item.d) as T) : undefined;
    const next = merge(curVal, incoming);
    const fut = mem ? futAdd(item?.fut, mem) : undefined;
    const same = curVal !== undefined && stable(next) === stable(curVal);
    if (same && !fut) return false;
    const rev = item?.rev ?? 0;
    const set = same ? { fut, rev: rev + 1 } : { d: JSON.stringify(next), rev: rev + 1, ...extra?.(next), ...(fut ? { fut } : {}) };
    const ok = await store.update(pk, sk, { set, ifRev: item ? rev : null });
    if (ok) return !same;
    item = await store.get(pk, sk);
  }
  throw new HttpError(503, 'busy');
}

/** 새 줄을 만들 때: 한 점검의 줄 수 상한(있던 줄만 고치는 요청은 막지 않는다) */
function checkRows(have: number, adding: number): void {
  if (adding > 0 && have + adding > ROWS_MAX) throw new HttpError(409, 'too-many-rows');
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
      if (d && typeof it.recvAt === 'number') (state.recv ??= {})[`pin#${it.SK.slice(2)}`] = it.recvAt;
    } else if (it.SK.startsWith('T#')) {
      if (d) state.tombs.push(d as WireTomb);
    } else if (it.SK.startsWith('H#')) {
      if (d) (state.hides ??= []).push(d as WireHide);
    } else if (it.SK.startsWith('E#F#')) {
      state.tags.push({ photoId: it.SK.slice(4), tags: it.tags ?? [], off: Array.isArray(it.off) ? (it.off as string[]) : [] });
    } else if (it.SK.startsWith('D#')) {
      if (d) (state.docs ??= []).push(d as StoredDoc);
    } else if (it.SK === 'PRIOR') {
      if (d) state.prior = d as PriorList;
    } else if (it.SK === 'CHECK') {
      if (d) state.check = d as CheckList;
    } else if (it.SK.startsWith('F#')) {
      const [, kind, id] = it.SK.split('#') as [string, FileKind, string];
      state.files.push({ kind, id, ok: it.ok ?? [], dec: it.dec ?? [] });
      if (d && kind === 'photo') state.photos.push(d as WirePhoto);
      if (d && kind === 'photo' && typeof it.recvAt === 'number') (state.recv ??= {})[`photo#${id}`] = it.recvAt;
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

/** 점검 목록(PLIST)에서 바로 읽는 칸 — 휴지통 표시(hidden·trashedAt)는 여기서 건드리지 않는다 */
const metaExtra = (pid: string) => (v: StoredProject) => ({
  pid,
  name: v.name,
  date: v.date,
  updatedAt: v.updatedAt,
  addr: addressOf(v.building),
  // 목록 거르기용(진행 상태·주용도). 빈 글자 = 없음(지운 것도 지워지게 늘 적는다)
  stage: isStage(v.stage) ? v.stage : '',
  use: v.building?.mainUse ?? '',
  GPK: 'PLIST',
  GSK: `${v.date || '0000-00-00'}#${pid}`,
});

// ── PUT /p/{pid}/field ─────────────────────────────────────
/** 기록 종류·id → 서버 표의 줄 이름 */
const recordSk = (kind: FieldRecordKind, id: string): string =>
  kind === 'project' ? 'META' : kind === 'sheet' ? `S#${id}` : kind === 'pin' ? `R#${id}` : kind === 'photo' ? fileSk('photo', id) : kind === 'audio' ? fileSk('audio', id) : `T#${id}`;

async function putField(deps: Deps, pid: string, body: unknown): Promise<FieldResponse> {
  const now = deps.now();
  // 먼저 모양만 검사(표를 읽기 전에 거절)
  parseFieldRequest(body, pid, now);
  const { store } = deps;
  const pk = pkOf(pid);
  const bySk = new Map((await store.query(pk)).map((i) => [i.SK, i]));
  // 시계가 5분 넘게 빨랐던 기기의 판은 처음 받은 서버 시각으로 자른다 — 다시 보내도 시각이 늘지 않고,
  // 시간이 흘러 그 판의 시각이 더는 미래가 아니게 된 뒤에도 같다(그때 원래 시각을 쓰면 사무실에서 그사이 옮긴 것을 이긴다)
  const parsed = parseFieldRequest(body, pid, now, (kind, id, raw) => futAt(bySk.get(recordSk(kind, id))?.fut, raw, now));
  const { req, dropped, altered } = parsed;
  // 이번에 처음 자른 판 → 그 줄에 기억(이미 기억한 판은 futAdd 가 건너뜀)
  const memOf = new Map(parsed.clamped.map((c) => [recordSk(c.kind, c.id), { raw: c.raw, at: c.at }]));
  const mem = (sk: string) => memOf.get(sk);

  // 이 요청이 새로 만들 줄 수
  const adding = new Set<string>();
  const sks = [
    'META',
    ...req.sheets.map((s) => `S#${s.id}`),
    ...req.pins.map((p) => `R#${p.id}`),
    ...req.photos.map((p) => fileSk('photo', p.id)),
    ...req.audios.map((a) => fileSk('audio', a.id)),
    ...req.tombstones.map((t) => `T#${t.id}`),
    ...req.files.map((f) => fileSk(f.kind, f.id)),
  ];
  for (const sk of sks) if (!bySk.has(sk)) adding.add(sk);
  checkRows(bySk.size, adding.size);

  const tasks: (() => Promise<void>)[] = [];
  // 무엇이든 바뀌었는지(휴지통의 「지운 뒤 새로 올라옴」은 서버 시각끼리 견준다 — 휴대폰 시각은 틀릴 수 있다)
  let changed = false;
  const recv = () => ({ recvAt: now });
  const put = (p: Promise<boolean>) => p.then((w) => void (w && (changed = true)));
  tasks.push(() => put(upsert<StoredProject>(store, pk, 'META', bySk.get('META'), req.project, mergeProject, metaExtra(pid), mem('META'))));
  for (const s of req.sheets) tasks.push(() => put(upsert(store, pk, `S#${s.id}`, bySk.get(`S#${s.id}`), storedSheetOf(s), mergeSheet, undefined, mem(`S#${s.id}`))));
  for (const p of req.pins) tasks.push(() => put(upsert(store, pk, `R#${p.id}`, bySk.get(`R#${p.id}`), p, mergePin, recv, mem(`R#${p.id}`))));
  for (const p of req.photos) {
    const sk = fileSk('photo', p.id);
    tasks.push(() => put(upsert(store, pk, sk, bySk.get(sk), p, mergePhoto, recv, mem(sk))));
  }
  for (const a of req.audios) {
    const sk = fileSk('audio', a.id);
    tasks.push(() => put(upsert(store, pk, sk, bySk.get(sk), a, mergeAudio, undefined, mem(sk))));
  }
  for (const t of req.tombstones) tasks.push(() => put(upsert(store, pk, `T#${t.id}`, bySk.get(`T#${t.id}`), t, mergeTomb, undefined, mem(`T#${t.id}`))));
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
  if (changed) await store.update(pk, 'META', { set: { fieldAt: now } });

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
  return { missing, dropped, altered, serverTime: now, priorOk: true };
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
  // 건축물대장·사무실 자료(원본·쪽)도 올릴 때마다 새 id 라 한 id 의 내용은 바뀌지 않는다
  if (kind !== 'photo' && kind !== 'audio' && kind !== 'ledger' && kind !== 'doc' && kind !== 'page') return;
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
  if (it.ok?.includes(okEntry(sha256, size))) {
    await afterVerified(deps, pid, kind, id, sha256);
    return { done: true };
  }
  checkSameContent(kind, it.ok, sha256);
  // 이미 올라와 있으면(PUT 은 됐는데 확인이 끊긴 경우) 다시 올리지 않고 바로 확인 — 같은 판이 쌓이지 않게
  const key = fileKey(pid, kind, id, sha256);
  const h = await deps.files.head(key);
  if (h && h.size === size && h.sha256b64 === hexToBase64(sha256)) {
    await deps.store.update(pkOf(pid), fileSk(kind, id), { add: { ok: [okEntry(sha256, size)] } });
    await afterVerified(deps, pid, kind, id, sha256);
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
  await afterVerified(deps, pid, kind, id, sha256);
  return { verified: true };
}

/** 새 건축물대장이 다 올라가 확인되면 그때 「지금 건축물대장」으로 바꾼다(올리다 끊겨도 예전 파일은 받을 수 있게) */
async function afterVerified(deps: Deps, pid: string, kind: FileKind, id: string, sha256: string): Promise<void> {
  if (kind !== 'ledger') return;
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta?.d) return;
  const cur = JSON.parse(meta.d) as StoredProject;
  const n = cur.ledgerNext;
  if (!n || n.id !== id || n.sha256 !== sha256) return;
  const { ledgerNext: _done, ...rest } = cur;
  await upsert<StoredProject>(deps.store, pk, 'META', meta, { ...rest, ledger: n }, mergeProject, metaExtra(pid));
}

// ── GET /p ─────────────────────────────────────────────────
async function listProjects(deps: Deps): Promise<{ projects: ProjectListItem[] }> {
  const items = await deps.store.listProjects();
  return {
    projects: items
      .filter((i) => !i.hidden)
      .map(listItem),
  };
}

const listItem = (i: Item): ProjectListItem => {
  // stage·use 칸은 2026-12-09 분류 때 더함 → 그 전에 쓴 줄은 칸이 없어 기록(d)에서 읽는다(목록 색인은 모든 칸을 담음)
  let d: StoredProject | undefined;
  if ((typeof i.stage !== 'string' || typeof i.use !== 'string') && typeof i.d === 'string') {
    try {
      d = JSON.parse(i.d) as StoredProject;
    } catch {
      d = undefined;
    }
  }
  const use = typeof i.use === 'string' ? i.use : (d?.building?.mainUse ?? '');
  return {
    id: String(i.pid ?? i.PK.slice(2)),
    name: String(i.name ?? ''),
    date: String(i.date ?? ''),
    ...(i.addr ? { address: String(i.addr) } : {}),
    stage: stageOf(typeof i.stage === 'string' ? i.stage : d?.stage),
    ...(use ? { use } : {}),
    photos: Number(i.photos ?? 0),
    photosUp: Number(i.photosUp ?? 0),
    files: Number(i.files ?? 0),
    filesUp: Number(i.filesUp ?? 0),
    updatedAt: Number(i.updatedAt ?? 0),
  };
};

// ── GET /trash ─────────────────────────────────────────────
async function listTrash(deps: Deps): Promise<{ projects: ProjectListItem[] }> {
  // 기한 없음 — 서버가 지우지 않으므로 휴지통에서도 빼지 않는다(정말 지우기는 관리자 작업)
  const items = await deps.store.listProjects();
  return {
    projects: items
      .filter((i) => i.hidden)
      .map((i) => {
        const trashedAt = Number(i.trashedAt ?? 0);
        // 지운 뒤에도 휴대폰이 이 점검에 새 기록·사진을 올렸는지(서버가 받은 시각 fieldAt 으로)
        return { ...listItem(i), trashedAt, ...(trashedAt && Number(i.fieldAt ?? 0) > trashedAt ? { changedAfterTrash: true } : {}) };
      })
      .sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0)),
  };
}

// ── PATCH /p/{pid}/trash ───────────────────────────────────
/** 점검을 휴지통으로(목록·열기에서 숨김) 또는 되살리기. 자료·파일은 지우지 않는다. */
async function patchTrash(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  if (typeof b.trashed !== 'boolean') throw new HttpError(400, 'trashed');
  const meta = await deps.store.get(pkOf(pid), 'META');
  if (!meta) throw new HttpError(404, 'project');
  // 이미 그 상태면 그대로 ok(목록 색인이 늦게 바뀌어 「되살리기」를 두 번 눌러도 오류 아님)
  if (!!meta.hidden === b.trashed) return { ok: true };
  await deps.store.update(pkOf(pid), 'META', { set: b.trashed ? { hidden: true, trashedAt: deps.now() } : { hidden: false, trashedAt: 0 } });
  return { ok: true };
}

// ── PATCH /p/{pid}/building ────────────────────────────────
/**
 * 건물 정보 고치기. ledger 를 주면 그 파일을 「알린 파일」로 적어 두어 upload-url·done 으로 올릴 수 있게 한다.
 * 건물 정보는 이 요청이 보낸 것으로 통째로 바뀐다(빈 칸 = 지움). ledger 를 안 주면 전에 올린 파일을 그대로 둔다.
 * 새 파일은 ledgerNext 로 두었다가 다 올라가 확인되면(afterVerified) ledger 로 바뀐다.
 */
async function patchBuilding(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  const now = deps.now();
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta?.d || meta.hidden) throw new HttpError(404, 'project');
  // building 이 빠진 요청으로 건물 정보를 통째로 지우지 않게
  if (!b.building || typeof b.building !== 'object' || Array.isArray(b.building)) throw new HttpError(400, 'building');
  const cur = JSON.parse(meta.d) as StoredProject;
  const next: StoredProject = { ...cur, building: cleanBuilding(b.building), buildingAt: now };
  if (b.ledger !== undefined) {
    const l = obj(b.ledger);
    if (!isId(l.id)) throw new HttpError(400, 'ledger.id');
    if (!isSha(l.sha256)) throw new HttpError(400, 'ledger.sha256');
    const size = l.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) throw new HttpError(400, 'ledger.size');
    if (size > MAX_BYTES.ledger) throw new HttpError(413, 'file-too-large');
    const mime = fileMime('ledger', l.mime);
    const name = (typeof l.name === 'string' ? l.name : '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) || '건축물대장';
    // 한 번 확인된 건축물대장 id 에는 다른 내용을 알리지 못하게(사진 원본과 같은 규칙)
    const existing = await deps.store.get(pk, fileSk('ledger', l.id));
    if (existing?.ok?.length && !existing.ok.some((e) => parseOk(e)?.sha256 === l.sha256)) throw new HttpError(409, 'conflict');
    // 올릴 때마다 새 id(새 줄) — 한 점검의 줄 수 상한
    if (!existing) checkRows((await deps.store.query(pk)).length, 1);
    const dec = decEntry(size, mime);
    if (!existing?.dec?.includes(dec)) {
      if ((existing?.dec?.length ?? 0) >= DEC_MAX) throw new HttpError(409, 'too-many');
      await deps.store.update(pk, fileSk('ledger', l.id), { add: { dec: [dec] } });
    }
    next.ledgerNext = { id: l.id, name, mime, size, sha256: l.sha256, at: now };
  }
  await upsert<StoredProject>(deps.store, pk, 'META', meta, next, mergeProject, metaExtra(pid));
  return { ok: true };
}

// ── PATCH /p/{pid}/stage ───────────────────────────────────
/**
 * 진행 상태 바꾸기(점검 중·보고서 작성·납품 완료). 두 PC 가 동시에 바꾸면 서버 시각이 늦은 쪽이 이긴다.
 * 이미 그 상태면 쓰지 않는다(두 번 눌러도 ok). 휴대폰 기록이 META 를 다시 써도 mergeProject 가 남긴다.
 */
async function patchStage(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  if (!isStage(b.stage)) throw new HttpError(400, 'stage');
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta?.d || meta.hidden) throw new HttpError(404, 'project');
  const cur = JSON.parse(meta.d) as StoredProject;
  if (isStage(cur.stage) ? cur.stage === b.stage : b.stage === stageOf(undefined)) return { ok: true, stage: b.stage };
  await upsert<StoredProject>(deps.store, pk, 'META', meta, { ...cur, stage: b.stage, stageAt: deps.now() }, mergeProject, metaExtra(pid));
  return { ok: true, stage: b.stage };
}

// ── PATCH /p/{pid}/hide ────────────────────────────────────
/** 기록·사진을 휴지통으로(hidden:true) 또는 되살리기(hidden:false). 휴대폰 기록·파일은 그대로 둔다. */
async function patchHide(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > HIDE_MAX) throw new HttpError(400, 'items');
  const now = deps.now();
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta || meta.hidden) throw new HttpError(404, 'project');
  const want = new Map<string, WireHide>();
  for (const raw of b.items as unknown[]) {
    const x = obj(raw);
    if (!HIDE_KINDS.includes(x.kind as HideKind) || !isId(x.id) || typeof x.hidden !== 'boolean') throw new HttpError(400, 'item');
    const kind = x.kind as HideKind;
    want.set(hideSk(kind, x.id), { id: x.id, kind, hidden: x.hidden, at: now });
  }
  const bySk = new Map((await deps.store.query(pk)).map((i) => [i.SK, i]));
  // 서버에 있는 기록·사진·자료만(서버는 줄을 지우지 않으므로 사무실 화면에 보였던 것은 늘 있다)
  const target = (h: WireHide) => (h.kind === 'pin' ? `R#${h.id}` : h.kind === 'photo' ? fileSk('photo', h.id) : `D#${h.id}`);
  if ([...want.values()].some((h) => !bySk.has(target(h)))) throw new HttpError(400, 'item-unknown');
  checkRows(bySk.size, [...want.keys()].filter((sk) => !bySk.has(sk)).length);
  await pool(
    8,
    [...want.entries()].map(([sk, h]) => () => upsert<WireHide>(deps.store, pk, sk, bySk.get(sk), h, mergeHide)),
  );
  await refreshCounts(deps, pid);
  return { ok: true };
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
    } else if (kind === 'ledger') {
      // 지금 건물 정보가 가리키는 그 파일만
      const md = bySk.get('META')?.d;
      const led = md ? (JSON.parse(md) as StoredProject).ledger : undefined;
      pick = led?.id === x.id ? oks.find((o) => o.sha256 === led.sha256) : undefined;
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
  // 서버에 있는 사진·쪽에만 붙인다(사진 파일만 먼저 올라오고 기록이 아직 없는 것도 — 합치기는 항목을 기록보다 먼저 붙인다)
  const pk = pkOf(pid);
  const bySk = new Map((await deps.store.query(pk)).map((i) => [i.SK, i]));
  if ([...ops.keys()].some((id) => !bySk.has(fileSk('photo', id)) && !bySk.has(fileSk('page', id)))) throw new HttpError(400, 'tag-unknown');
  checkRows(bySk.size, [...ops.keys()].filter((id) => !bySk.has(`E#F#${id}`)).length);
  // 집합에 더하기·빼기라서 두 PC 가 동시에 다른 항목을 붙여도 둘 다 남는다.
  // 기록(「지난번 지적」)에서 따라온 항목은 tags 에 없으므로, 빼면 off 에 적어 그 사진에서만 안 보이게 한다(다시 붙이면 off 에서 지움)
  await pool(
    8,
    [...ops].map(([photoId, o]) => async () => {
      const sk = `E#F#${photoId}`;
      if (o.add.size) await deps.store.update(pkOf(pid), sk, { add: { tags: [...o.add] }, remove: { off: [...o.add] } });
      if (o.remove.size) await deps.store.update(pkOf(pid), sk, { remove: { tags: [...o.remove] }, add: { off: [...o.remove] } });
    }),
  );
  return { ok: true };
}

// ── PATCH /p/{pid}/docs ────────────────────────────────────
/**
 * 사무실에서 올린 자료(서류·소유자 제공 사진). 두 번에 나눈다(2026-12-11 검토 — 올리다 끊기면 고칠 수 없는 반쪽 자료가 남던 문제):
 *  1) { doc, declare: true } — 원본 PDF·쪽 그림·작은 그림을 「알린 파일」로만 적는다(화면에는 아직 안 보임)
 *  2) upload-url·done 으로 모두 올린 뒤 { doc } — 원본·쪽이 다 확인됐을 때만 D#{id} 를 만든다(아니면 409 not-uploaded)
 * 이미 있는 자료에 { doc } 를 보내면 제목·확인 방법만 바뀐다(쪽 목록은 처음 것 그대로 — 다르면 409 pages-fixed).
 */
async function patchDoc(deps: Deps, pid: string, body: unknown) {
  const b = obj(body);
  const inp = parseDocInput(b.doc);
  const declareOnly = b.declare === true;
  const pk = pkOf(pid);
  const now = deps.now();
  const sk = `D#${inp.id}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const items = await deps.store.query(pk);
    const bySk = new Map(items.map((i) => [i.SK, i]));
    const meta = bySk.get('META');
    if (!meta?.d || meta.hidden) throw new HttpError(404, 'project');
    const cur = bySk.get(sk);
    if (cur?.d) {
      const d = JSON.parse(cur.d) as StoredDoc;
      if ((inp.pages || inp.file) && !sameDocFiles(d, inp)) throw new HttpError(409, 'pages-fixed');
      // 만든 뒤 다시 누른 「알리기」·「만들기」는 그대로 ok
      if (declareOnly || (d.title === inp.title && d.method === inp.method)) return { ok: true };
      const rev = cur.rev ?? 0;
      const next: StoredDoc = { ...d, title: inp.title, method: inp.method, updatedAt: Math.max(now, d.updatedAt) };
      if (await deps.store.update(pk, sk, { set: { d: JSON.stringify(next), rev: rev + 1 }, ifRev: rev })) return { ok: true };
      continue;
    }
    if (!inp.pages) throw new HttpError(400, 'pages');
    checkNewDoc(items, bySk, pid, inp, now);
    if (declareOnly) {
      await declareDocFiles(deps, pid, inp, bySk, now);
      return { ok: true };
    }
    const verified = (kind: FileKind, id: string, sha256: string) => (bySk.get(fileSk(kind, id))?.ok ?? []).some((e) => parseOk(e)?.sha256 === sha256);
    if (inp.file && !verified('doc', inp.id, inp.file.sha256)) throw new HttpError(409, 'not-uploaded');
    if (!inp.pages.every((p) => verified('page', p.id, p.sha256))) throw new HttpError(409, 'not-uploaded');
    const doc: StoredDoc = { id: inp.id, title: inp.title, method: inp.method, ...(inp.file ? { file: inp.file } : {}), pages: inp.pages, createdAt: now, updatedAt: now };
    if (await deps.store.update(pk, sk, { set: { d: JSON.stringify(doc), rev: 1 }, ifRev: null })) return { ok: true };
    // 그사이 같은 id 가 만들어짐 → 다시 읽어 「이미 있음」으로
  }
  throw new HttpError(503, 'busy');
}

/** 새 자료를 받아도 되는지: 자료 수·쪽 합계·아직 자료가 안 된 쪽 줄 수, 그리고 id 가 현장 사진·다른 자료와 겹치지 않는지 */
function checkNewDoc(items: Item[], bySk: Map<string, Item>, pid: string, inp: DocInput, now: number): void {
  const docs = items.filter((i) => i.SK.startsWith('D#') && i.d).map((i) => JSON.parse(i.d!) as StoredDoc);
  const trashed = (id: string) => {
    const h = bySk.get(`H#doc#${id}`);
    return !!h?.d && (JSON.parse(h.d) as WireHide).hidden === true;
  };
  const pagesOf = (list: StoredDoc[]) => list.reduce((n, d) => n + d.pages.length, 0);
  const add = inp.pages!.length;
  // 휴지통까지 모두 — 서버 줄 수가 끝없이 늘지 않게
  if (docs.length >= DOCS_HARD_MAX || pagesOf(docs) + add > DOC_PAGES_HARD_MAX) throw new HttpError(409, 'too-many-all');
  // 사무실이 보는 상한 — 휴지통 자료는 빼고(지우면 다시 올릴 수 있게)
  const shown = docs.filter((d) => !trashed(d.id));
  if (shown.length >= DOCS_MAX || pagesOf(shown) + add > DOC_PAGES_TOTAL_MAX) throw new HttpError(409, 'too-many');
  const claimed = new Set<string>();
  for (const d of docs) for (const p of d.pages) claimed.add(p.id);
  const docIds = new Set(docs.map((d) => d.id));
  // 알리기만 하고 자료가 안 된 원본·쪽 줄(끊김·창 닫기·쪽을 바꿔 다시 준비). 이 요청의 줄은 빼고 센다.
  // 원본(F#doc#) 줄도 세야 쪽 id 를 돌려 쓰며 새 자료 id 로 줄을 늘리는 길이 막힌다
  const mine = new Set([fileSk('doc', inp.id), ...inp.pages!.map((p) => fileSk('page', p.id))]);
  const loose = items.filter(
    (i) => !mine.has(i.SK) && ((i.SK.startsWith('F#page#') && !claimed.has(i.SK.slice(7))) || (i.SK.startsWith('F#doc#') && !docIds.has(i.SK.slice(6)))),
  );
  const mineAdd = add + (inp.file ? 1 : 0);
  if (loose.length + mineAdd > LOOSE_HARD_MAX) throw new HttpError(409, 'too-many-all');
  // 하루 지난 것은 버려진 것으로 보고 세지 않는다(줄은 남지만 위 LOOSE_HARD_MAX 로 묶임). 시각이 없는 줄은 새것으로
  const fresh = loose.filter((i) => typeof i.decAt !== 'number' || i.decAt > now - LOOSE_FRESH_MS).length;
  if (fresh + mineAdd > LOOSE_FRESH_MAX) throw new HttpError(409, 'too-many-loose');
  // 쪽 id 는 세움터 항목 줄(E#F#{id})·작은 그림 줄을 현장 사진과 같이 쓰므로 겹치면 안 된다
  const bad = (id: string) => id === pid || bySk.has(`F#photo#${id}`) || claimed.has(id) || docIds.has(id);
  if (bad(inp.id) || inp.pages!.some((p) => bad(p.id))) throw new HttpError(409, 'id');
}

/** 자료의 원본·쪽·작은 그림을 「알린 파일」로(이미 확인된 원본·쪽 자리에 다른 내용은 409) */
async function declareDocFiles(deps: Deps, pid: string, inp: DocInput, bySk: Map<string, Item>, now: number): Promise<void> {
  const pk = pkOf(pid);
  const want: { kind: FileKind; id: string; size: number; mime: string; sha256: string }[] = [];
  if (inp.file) want.push({ kind: 'doc', id: inp.id, size: inp.file.size, mime: inp.file.mime, sha256: inp.file.sha256 });
  for (const p of inp.pages ?? []) {
    want.push({ kind: 'page', id: p.id, size: p.size, mime: p.mime, sha256: p.sha256 });
    if (p.thumb) want.push({ kind: 'thumb', id: p.id, size: p.thumb.size, mime: 'image/jpeg', sha256: p.thumb.sha256 });
  }
  for (const w of want) {
    const it = bySk.get(fileSk(w.kind, w.id));
    if (w.kind !== 'thumb' && it?.ok?.length && !it.ok.some((e) => parseOk(e)?.sha256 === w.sha256)) throw new HttpError(409, 'conflict');
    if (!it?.dec?.includes(decEntry(w.size, w.mime)) && (it?.dec?.length ?? 0) >= DEC_MAX) throw new HttpError(409, 'too-many');
  }
  await pool(
    8,
    want.map((w) => async () => {
      const dec = decEntry(w.size, w.mime);
      // 원본·쪽 줄에는 알린 서버 시각(decAt)도 — 버려진 올리기를 하루 뒤부터 세지 않으려고
      if (!bySk.get(fileSk(w.kind, w.id))?.dec?.includes(dec))
        await deps.store.update(pk, fileSk(w.kind, w.id), { add: { dec: [dec] }, ...(w.kind === 'thumb' ? {} : { set: { decAt: now } }) });
    }),
  );
}

// ── PUT /p/{pid}/prior · PUT /p/{pid}/check ────────────────
/**
 * 목록 통째로 저장. 불러올 때의 저장 시각(base)이 지금 서버 것과 다르면 409 stale — 다른 PC 가 그사이 고친 것을
 * 조용히 덮지 않게(화면은 다시 불러온다). 저장 시각은 서버 시각(늘 앞 값보다 큼).
 */
async function putList<T>(deps: Deps, pid: string, body: unknown, sk: 'PRIOR' | 'CHECK', parse: (raw: unknown) => T[]) {
  const b = obj(body);
  const items = parse(b.items);
  if (typeof b.base !== 'number' || !Number.isFinite(b.base)) throw new HttpError(400, 'base');
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta?.d || meta.hidden) throw new HttpError(404, 'project');
  const cur = await deps.store.get(pk, sk);
  const curAt = cur?.d ? Number((JSON.parse(cur.d) as { at?: number }).at ?? 0) : 0;
  if (curAt !== b.base) throw new HttpError(409, 'stale');
  const at = Math.max(deps.now(), curAt + 1);
  const rev = cur?.rev ?? 0;
  const ok = await deps.store.update(pk, sk, { set: { d: JSON.stringify({ items, at }), rev: rev + 1 }, ifRev: cur ? rev : null });
  if (!ok) throw new HttpError(409, 'stale');
  return { ok: true, at };
}

// ── GET /p/{pid}/prior ─────────────────────────────────────
/** 휴대폰용: 지난번 지적 목록 글뿐(자료·서류는 주지 않음). 없는 점검·휴지통 점검은 「목록 없음」 */
async function getPrior(deps: Deps, pid: string): Promise<{ prior: PriorList | null }> {
  const pk = pkOf(pid);
  const meta = await deps.store.get(pk, 'META');
  if (!meta?.d || meta.hidden) return { prior: null };
  const cur = await deps.store.get(pk, 'PRIOR');
  if (!cur?.d) return { prior: null };
  const p = JSON.parse(cur.d) as PriorList;
  return { prior: p.items.length ? p : null };
}
