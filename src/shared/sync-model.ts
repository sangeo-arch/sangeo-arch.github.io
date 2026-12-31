/**
 * 앱(휴대폰·PC)과 서버가 **같이 쓰는** 「올리기 자료」 코드 — 모양, 들어온 값 검사, 합치기, 「읽을 때 보일지 계산」.
 * 화면·IndexedDB·AWS 를 모르는 순수 함수만 둔다(서버 함수가 이 파일을 그대로 묶어 간다).
 *
 * 원칙(docs/설계-서버·대시보드.md §4-1)
 * - 서버는 받은 것을 다 저장하고, 보일지 말지는 읽을 때 계산한다 → 도착 순서와 상관없이 같은 결과.
 * - 합치기는 모두 「더 큰 쪽 고르기」라서 순서를 바꿔도·두 번 받아도 같다(같은 시각이면 내용 글자 순서로 정함).
 * - 들어온 시각은 서버 시각 + 5분까지로 자른다(휴대폰 시계가 틀려도 영영 이기지 않게).
 *   같은 판을 다시 보내면 그 판을 처음 받은 서버 시각으로 자른다(다시 보낼 때마다 시각이 늘어나지 않게 — `parseFieldRequest` `baseOf`).
 * - 지운 id·모르는 파일 형식도 거절하지 않는다(저장하고 숨김 / application/octet-stream).
 *   단 「층 사진」 묶음(FLOOR_PIN)의 지운 기록은 받지도 쓰지도 않는다(모든 기기에서 같은 id).
 */
import { CHECK_METHODS, type CheckMethod, type ItemKind, type Measure, type PinPrior } from '../lib/types';
import itemsV1 from '../data/seumteo-items.v1.json';

// ── 공용 상수 ─────────────────────────────────────────────
export const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const FUTURE_SKEW_MS = 5 * 60 * 1000;
/** PUT /field 한 번에 보내는 항목 수(기록 + 파일 목록) */
export const FIELD_BATCH = 200;
/** 서버가 받는 한 번의 최대 항목 수(조금 여유) */
export const FIELD_MAX_ITEMS = 250;
/** 받기 주소 한 번에 최대 */
export const URLS_MAX = 200;
/** 항목 붙이기·빼기 한 번에 최대 */
export const TAGS_MAX = 400;
/**
 * 한 점검(서버 표의 한 묶음)의 줄 수 상한 — 사진 한 장에 줄 3~4개(기록·작은 그림·항목·휴지통)라 사진 7천 장쯤.
 * 새 줄을 만드는 요청이 이것을 넘기면 409 `too-many-rows`(있던 줄 고치기는 된다). 끝없이 늘어 점검이 안 열리지 않게.
 * 요청마다 읽은 줄 수로 재므로 동시에 온 요청은 조금 넘길 수 있다(한 번에 수만 줄 안쪽) → 읽기 상한 ROWS_READ_MAX 는 넉넉히 둔다.
 * 읽기 상한을 넘으면 자르지 않고 오류를 낸다(일부만 읽고 판단하지 않게 — 정상으로는 닿지 않는 안전장치).
 */
export const ROWS_MAX = 30_000;
export const ROWS_READ_MAX = 100_000;
/**
 * 「층 사진」 묶음 기록 id 의 앞 글자(`lib/floorPin.ts`). id 가 층마다 정해져 모든 기기에서 같으므로,
 * 한 기기의 지운 기록이 다른 휴대폰 사진까지 숨긴다 → 서버는 이 id 의 지운 기록을 받지도 쓰지도 않는다.
 */
export const FLOOR_PIN = 'floor-';
export const isFloorPinId = (id: string): boolean => id.startsWith(FLOOR_PIN);

/**
 * ledger = 건축물대장(사무실 화면에서 올림, 2026-12-09)
 * doc = 사무실에서 올린 자료의 원본 PDF, page = 그 자료의 쪽 그림(PDF 를 바꾼 JPG 또는 올린 JPG·PNG 원본) — 2026-12-11.
 * 쪽의 작은 그림은 thumb 종류를 쪽 id 로 쓴다.
 */
export type FileKind = 'photo' | 'thumb' | 'audio' | 'sheet' | 'ledger' | 'doc' | 'page';
export const FILE_KINDS: readonly FileKind[] = ['photo', 'thumb', 'audio', 'sheet', 'ledger', 'doc', 'page'];
/** 사무실 화면만 알리는 파일 종류 — 휴대폰 PUT /field 로는 못 알린다 */
export const OFFICE_KINDS: readonly FileKind[] = ['ledger', 'doc', 'page'];
const MB = 1024 * 1024;
/** 파일 크기 상한 — 넘는 파일은 올리지 않고 「남음」 수에 남는다(「PC로 보낼 파일」로 옮김) */
export const MAX_BYTES: Record<FileKind, number> = { photo: 50 * MB, thumb: 50 * MB, audio: 50 * MB, sheet: 100 * MB, ledger: 30 * MB, doc: 50 * MB, page: 30 * MB };
/**
 * 글자 길이 상한(서버가 자른다). 넉넉하게 두어 실제 입력은 넘지 않고, 넘으면 응답 altered 로 알려
 * 휴대폰은 「기록 남음」으로 남긴다(잘린 채로 휴대폰 원본을 지우지 않게 — 2026-12-09 검토).
 */
export const TEXT_MAX = { projectName: 200, sheetName: 200, location: 500, memo: 20000, parts: 10, partName: 20, place: 50, reason: 2000, measures: 50, measureName: 50, measureValue: 50, measureUnit: 20, origName: 300, priorText: 200, priorTags: 5 } as const;
/** 파일 하나에 휴대폰이 알릴 수 있는 판(크기·형식) 수 — 끝없이 늘지 않게 */
export const DEC_MAX = 20;

/** 그림·소리 형식 — 「PC로 보낼 파일」(pkg.ts)과 서버가 같이 쓴다. 목록에 없으면 application/octet-stream */
export const IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif']);
export const SHEET_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
export const AUDIO_MIMES = new Set(['audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'video/webm', 'video/mp4']);
export const LEDGER_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
/** 사무실에서 올린 자료: 원본은 PDF, 쪽 그림은 JPG·PNG */
export const DOC_MIMES = new Set(['application/pdf']);
export const PAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png']);
export const OCTET = 'application/octet-stream';

export const baseMime = (m: unknown): string => (typeof m === 'string' ? m.slice(0, 100) : '').split(';')[0].trim().toLowerCase();

/** 파일 종류에 맞는 형식만 그대로, 나머지는 application/octet-stream(거절하지 않음) */
export function fileMime(kind: FileKind, raw: unknown): string {
  const m = baseMime(raw);
  if (kind === 'audio') return AUDIO_MIMES.has(m) ? m : OCTET;
  if (kind === 'sheet') return SHEET_MIMES.has(m) ? m : OCTET;
  if (kind === 'ledger') return LEDGER_MIMES.has(m) ? m : OCTET;
  if (kind === 'doc') return DOC_MIMES.has(m) ? m : OCTET;
  if (kind === 'page') return PAGE_MIMES.has(m) ? m : OCTET;
  return IMAGE_MIMES.has(m) ? m : OCTET;
}

/** S3 안 경로: p/{점검}/{종류}/{id}/{sha256} — 해시가 경로에 있어 그 자리엔 같은 내용만 들어간다 */
export function fileKey(pid: string, kind: FileKind, id: string, sha256: string): string {
  return `p/${pid}/${kind}/${id}/${sha256}`;
}

// ── 16진수 ↔ base64(S3 x-amz-checksum-sha256 은 base64) ──────────────
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function hexToBase64(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
  }
  return out;
}

// ── 세움터 항목 ─────────────────────────────────────────────
export interface SeumteoItem {
  code: string;
  name: string;
  group: string;
}
export const SEUMTEO_VERSION = itemsV1.version;
export const SEUMTEO_GROUPS: { code: string; name: string; items: SeumteoItem[] }[] = itemsV1.groups.map((g) => ({
  code: g.code,
  name: g.name,
  items: g.items.map((i) => ({ code: i.code, name: i.name, group: g.name })),
}));
export const SEUMTEO_ITEMS: SeumteoItem[] = SEUMTEO_GROUPS.flatMap((g) => g.items);
/** 사진에 붙이는 꼬리표 글자: 「3.2.1 급수성능」(번호 + 이름 — 서식이 바뀌어도 그때 이름이 남게) */
export const tagOf = (i: Pick<SeumteoItem, 'code' | 'name'>): string => `${i.code} ${i.name}`;
const TAG_SET = new Set(SEUMTEO_ITEMS.map(tagOf));
export const isCurrentTag = (t: unknown): t is string => typeof t === 'string' && TAG_SET.has(t);
/** 예전 판 꼬리표도 뺄 수는 있게 — 「번호 이름」 모양만 확인 */
export const isTagLike = (t: unknown): t is string => typeof t === 'string' && t.length <= 60 && /^\d+\.\d+\.\d+ \S/.test(t);
/** 꼬리표의 번호 부분 */
export const tagCode = (t: string): string => t.split(' ')[0];
/** 세움터 순서(3.1.1 → 3.5.10)로 비교 */
export function compareCode(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

// ── 건물 정보(건축물대장에서) ─────────────────────────────────
/** 건축물대장에 적힌 그대로의 글자(단위 포함). 칸이 없으면 안 적힘. */
export interface BuildingInfo {
  name?: string;
  address?: string;
  roadAddress?: string;
  mainUse?: string;
  structure?: string;
  floors?: string;
  totalArea?: string;
  buildingArea?: string;
  siteArea?: string;
  height?: string;
  approvalDate?: string;
  uniqueNo?: string;
}
/** 화면에 보이는 순서·이름(건축물대장에 적힌 이름) */
export const BUILDING_FIELDS: { key: keyof BuildingInfo; label: string; hint?: string }[] = [
  { key: 'roadAddress', label: '도로명주소' },
  { key: 'address', label: '지번 주소', hint: '대지위치 + 지번' },
  { key: 'name', label: '건물 이름', hint: '건축물대장의 「명칭」' },
  { key: 'approvalDate', label: '사용승인일', hint: '예: 1996.07.26' },
  { key: 'mainUse', label: '주용도' },
  { key: 'structure', label: '주구조' },
  { key: 'floors', label: '층수', hint: '예: 지하 1층, 지상 5층' },
  { key: 'totalArea', label: '연면적' },
  { key: 'buildingArea', label: '건축면적' },
  { key: 'siteArea', label: '대지면적' },
  { key: 'height', label: '높이' },
  { key: 'uniqueNo', label: '고유번호' },
];
export const BUILDING_TEXT_MAX = 200;
/** 아는 칸의 글자만, 앞뒤 빈칸 없이, 200자까지. 빈 칸은 빠진다. */
export function cleanBuilding(raw: unknown): BuildingInfo {
  const out: BuildingInfo = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const f of BUILDING_FIELDS) {
    const v = r[f.key];
    if (typeof v !== 'string') continue;
    const t = v.replace(/\s+/g, ' ').trim().slice(0, BUILDING_TEXT_MAX);
    if (t) out[f.key] = t;
  }
  return out;
}
/** 목록·찾기에 쓰는 주소 한 줄(도로명 먼저) */
export const addressOf = (b: BuildingInfo | undefined): string => b?.roadAddress || b?.address || '';

// ── 진행 상태(사무실 화면에서만 바꿈, 2026-12-09 사장님) ─────────────
/** 점검 중 → 보고서 작성 → 납품 완료. 칸이 없는 점검(예전 점검·처음 올라온 점검)은 「점검 중」 */
export type Stage = 'inspect' | 'report' | 'delivered';
export const STAGES: readonly { key: Stage; label: string }[] = [
  { key: 'inspect', label: '점검 중' },
  { key: 'report', label: '보고서 작성' },
  { key: 'delivered', label: '납품 완료' },
];
export const DEFAULT_STAGE: Stage = 'inspect';
export const isStage = (v: unknown): v is Stage => v === 'inspect' || v === 'report' || v === 'delivered';
export const stageOf = (v: unknown): Stage => (isStage(v) ? v : DEFAULT_STAGE);
export const stageLabel = (s: Stage): string => STAGES.find((x) => x.key === s)?.label ?? STAGES[0].label;

/** 사무실 화면에서 올린 건축물대장 파일 */
export interface LedgerRef {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  at: number;
}

/** 사무실 화면에서 휴지통으로 옮긴 기록·사진·사무실 자료(종류+id 마다 at 이 가장 늦은 것이 이김 — 되살리기 = hidden:false) */
export type HideKind = 'pin' | 'photo' | 'doc';
export const HIDE_KINDS: readonly HideKind[] = ['pin', 'photo', 'doc'];
export interface WireHide {
  id: string;
  kind: HideKind;
  hidden: boolean;
  at: number;
}
/**
 * 휴지통은 기한이 없다(2026-12-09 검토: 서버는 지우지 않는데 30일 뒤 목록에서만 빠지면, 그 뒤 휴대폰이 올린 사진이
 * 아무 데서도 안 보이게 된다). 언제든 되살릴 수 있고, 정말 지우는 것은 관리자 작업.
 */
export const HIDE_MAX = 200;
export const hideSk = (kind: WireHide['kind'], id: string) => `H#${kind}#${id}`;

// ── 사무실 화면이 쓰는 것(2026-12-11): 올린 자료 · 지난번 지적 · 받을 서류 확인표 ─────
// 모두 휴대폰 현장 기록과 따로 둔 줄(D#·PRIOR·CHECK)이라 휴대폰 PUT /field 가 덮지 못한다.

/** 한 줄 글: 줄바꿈·안 보이는 글자는 빈칸으로, 빈칸 여러 개는 하나로, 앞뒤 빈칸 없이, max 자까지 */
export function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** 기록의 「지난번 지적」 칸 검사(휴대폰 → 서버, 파일 가져오기). 모양이 틀리면 null, 잘랐으면 cut */
export function parsePinPrior(raw: unknown): { prior: PinPrior; cut: boolean } | null {
  if (!isObj(raw) || !isId(raw.id) || typeof raw.text !== 'string' || !Array.isArray(raw.tags)) return null;
  let cut = raw.tags.length > TEXT_MAX.priorTags || raw.text.length > TEXT_MAX.priorText;
  const tags = [...new Set(raw.tags.slice(0, TEXT_MAX.priorTags).filter(isTagLike))];
  if (tags.length !== Math.min(raw.tags.length, TEXT_MAX.priorTags)) cut = true;
  return { prior: { id: raw.id, tags, text: raw.text.slice(0, TEXT_MAX.priorText) }, cut };
}

/** 사무실에서 올린 자료의 확인 방법 — 서류 / 소유자 제공 사진(12-09 「PC에서 나중에 추가」로 미뤄 둔 것) */
export type DocMethod = 'document' | 'owner';
export const DOC_METHODS: readonly { value: DocMethod; label: string }[] = [
  { value: 'document', label: '서류' },
  { value: 'owner', label: '소유자 제공 사진' },
];
export const isDocMethod = (v: unknown): v is DocMethod => v === 'document' || v === 'owner';
/**
 * 자료 하나의 쪽 그림 수 · 점검 하나의 자료 수 · 점검 하나의 쪽 합계 · 제목 글자 수.
 * 쪽 합계를 막는 까닭: 쪽마다 서버 줄이 2~3개 생기는데, 점검 하나를 읽는 함수는 2만 줄에서 자른다(2026-12-11 검토)
 * - `DOCS_MAX`·`DOC_PAGES_TOTAL_MAX`: 사무실이 보는 상한 — **휴지통 자료는 빼고** 센다(지우면 다시 올릴 수 있게). 넘으면 409 `too-many`.
 * - `DOCS_HARD_MAX`·`DOC_PAGES_HARD_MAX`: 휴지통까지 모두 — 서버 줄 수가 끝없이 늘지 않게. 넘으면 409 `too-many-all`.
 * - 알리기만 하고 자료가 안 된 파일(끊김·창 닫기·고른 쪽을 바꿔 다시 준비): 하루 안의 것만 `LOOSE_FRESH_MAX`(30쪽 PDF 10번, 원본 포함)
 *   넘으면 409 `too-many-loose`(하루 뒤 다시) · 오래된 것까지 `LOOSE_HARD_MAX` 넘으면 `too-many-all` (2026-12-11 2차 검토)
 */
export const DOC_PAGES_MAX = 30;
export const DOCS_MAX = 100;
export const DOC_PAGES_TOTAL_MAX = 300;
export const DOCS_HARD_MAX = 200;
export const DOC_PAGES_HARD_MAX = 600;
export const LOOSE_FRESH_MAX = DOC_PAGES_TOTAL_MAX + DOC_PAGES_TOTAL_MAX / DOC_PAGES_MAX;
export const LOOSE_FRESH_MS = 24 * 3600_000;
export const LOOSE_HARD_MAX = 1500;
export const DOC_TITLE_MAX = 100;
export const DOC_NAME_MAX = 200;

export interface DocPage {
  id: string;
  mime: string;
  size: number;
  sha256: string;
  width: number;
  height: number;
  /** 작은 그림(thumb 종류, 같은 id). 원본이 이미 작으면 없음 */
  thumb?: { size: number; sha256: string };
}
/** 원본 PDF(doc 종류, 자료 id 와 같은 id) */
export interface DocFileRef {
  name: string;
  mime: string;
  size: number;
  sha256: string;
}
export interface StoredDoc {
  id: string;
  title: string;
  method: DocMethod;
  file?: DocFileRef;
  pages: DocPage[];
  /** 서버 시각 */
  createdAt: number;
  updatedAt: number;
}
export interface DocInput {
  id: string;
  title: string;
  method: DocMethod;
  file?: DocFileRef;
  pages?: DocPage[];
}

const posInt = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max ? v : null);

/** PATCH /p/{pid}/docs 의 doc 검사 — 틀리면 InputError(400) */
export function parseDocInput(raw: unknown): DocInput {
  if (!isObj(raw)) throw new InputError('doc');
  if (!isId(raw.id)) throw new InputError('doc.id');
  if (!isDocMethod(raw.method)) throw new InputError('doc.method');
  const out: DocInput = { id: raw.id, title: cleanLine(raw.title, DOC_TITLE_MAX) || '자료', method: raw.method };
  if (raw.file !== undefined) {
    const f = raw.file;
    if (!isObj(f) || !isSha(f.sha256) || fileMime('doc', f.mime) === OCTET) throw new InputError('doc.file');
    const size = posInt(f.size, MAX_BYTES.doc);
    if (size === null) throw new InputError('doc.file.size');
    out.file = { name: cleanLine(f.name, DOC_NAME_MAX).replace(/[\\/:*?"<>|]/g, '') || '자료.pdf', mime: fileMime('doc', f.mime), size, sha256: f.sha256 };
  }
  if (raw.pages !== undefined) {
    if (!Array.isArray(raw.pages) || raw.pages.length === 0 || raw.pages.length > DOC_PAGES_MAX) throw new InputError('doc.pages');
    const seen = new Set<string>([raw.id]);
    out.pages = raw.pages.map((p) => {
      if (!isObj(p) || !isId(p.id) || seen.has(p.id) || !isSha(p.sha256) || fileMime('page', p.mime) === OCTET) throw new InputError('doc.page');
      seen.add(p.id);
      const size = posInt(p.size, MAX_BYTES.page);
      if (size === null) throw new InputError('doc.page.size');
      const dim = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : 0);
      const page: DocPage = { id: p.id, mime: fileMime('page', p.mime), size, sha256: p.sha256, width: dim(p.width), height: dim(p.height) };
      if (p.thumb !== undefined) {
        const t = p.thumb;
        const ts = isObj(t) ? posInt(t.size, MAX_BYTES.thumb) : null;
        if (!isObj(t) || ts === null || !isSha(t.sha256)) throw new InputError('doc.page.thumb');
        page.thumb = { size: ts, sha256: t.sha256 };
      }
      return page;
    });
  }
  return out;
}

/** 쪽 목록·원본이 같은지(끊긴 뒤 다시 보낸 것인지) */
export function sameDocFiles(a: Pick<StoredDoc, 'file' | 'pages'>, b: Pick<DocInput, 'file' | 'pages'>): boolean {
  return stable(a.pages) === stable(b.pages ?? []) && stable(a.file ?? null) === stable(b.file ?? null);
}

/** 지난번 지적 한 줄 — 세움터 항목(0~5개) + 한 줄 글. 손으로 적는다(지난 보고서 PDF 자동 분석은 하지 않음) */
export interface PriorItem {
  id: string;
  tags: string[];
  text: string;
}
export interface PriorList {
  items: PriorItem[];
  /** 저장한 서버 시각 — 두 PC 가 동시에 고칠 때 겹침 확인(base) */
  at: number;
}
export const PRIOR_MAX = 100;

/** PUT /p/{pid}/prior 의 items 검사. 글도 항목도 없는 줄은 뺀다. 지금 47개 항목 목록에 없는 꼬리표는 400 */
export function parsePriorItems(raw: unknown): PriorItem[] {
  if (!Array.isArray(raw) || raw.length > PRIOR_MAX) throw new InputError('items');
  const seen = new Set<string>();
  const out: PriorItem[] = [];
  for (const x of raw) {
    if (!isObj(x) || !isId(x.id) || seen.has(x.id)) throw new InputError('item');
    seen.add(x.id);
    const tagsRaw = x.tags === undefined ? [] : x.tags;
    if (!Array.isArray(tagsRaw) || tagsRaw.length > TEXT_MAX.priorTags || !tagsRaw.every(isCurrentTag)) throw new InputError('item.tags');
    const tags = [...new Set(tagsRaw as string[])].sort((a, b) => compareCode(tagCode(a), tagCode(b)));
    const text = cleanLine(x.text, TEXT_MAX.priorText);
    if (!text && tags.length === 0) continue;
    out.push({ id: x.id, tags, text });
  }
  return out;
}

/** 휴대폰이 서버에서 받은 지난번 지적을 너그럽게 검사(휴대폰 앱이 서버보다 예전 판일 수 있어 꼬리표는 모양만 봄) */
export function sanitizePrior(raw: unknown): PriorList | null {
  if (!isObj(raw) || !Array.isArray(raw.items)) return null;
  const items: PriorItem[] = [];
  const seen = new Set<string>();
  for (const x of raw.items.slice(0, PRIOR_MAX)) {
    if (!isObj(x) || !isId(x.id) || seen.has(x.id)) continue;
    seen.add(x.id);
    const tags = Array.isArray(x.tags) ? [...new Set(x.tags.slice(0, TEXT_MAX.priorTags).filter(isTagLike))] : [];
    const text = cleanLine(x.text, TEXT_MAX.priorText);
    if (text || tags.length) items.push({ id: x.id, tags, text });
  }
  return items.length ? { items, at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0 } : null;
}

/** 받을 서류 확인표 한 줄 */
export interface CheckItem {
  id: string;
  name: string;
  got: boolean;
  /** 서류 날짜(검사일·청소일) YYYY-MM-DD, 없으면 빈 칸 */
  date: string;
}
export interface CheckList {
  items: CheckItem[];
  at: number;
}
export const CHECK_MAX = 40;
export const CHECK_NAME_MAX = 60;
/** 저장한 적이 없을 때 보이는 목록(사장님 2026-12-11). id 가 정해져 있어 처음 저장해도 같은 줄 */
export const DEFAULT_CHECK: readonly CheckItem[] = [
  ['check-elevator', '승강기 검사'],
  ['check-electric', '전기 정기검사'],
  ['check-citygas', '도시가스'],
  ['check-boiler00', '보일러 등 검사대상기기'],
  ['check-firesafe', '소방 자체점검'],
  ['check-septic00', '정화조 청소'],
  ['check-watertnk', '저수조 청소'],
  ['check-ledger00', '건축물대장'],
  // 2026-12-18 사장님 「권장진행」(수정안 — 보고서 검토에서 가져온 것)
  ['check-strsafe0', '구조안전확인서'],
  ['check-strcalc0', '구조계산서'],
].map(([id, name]) => ({ id, name, got: false, date: '' }));

/** PUT /p/{pid}/check 의 items 검사. 이름 없는 줄은 뺀다 */
export function parseCheckItems(raw: unknown): CheckItem[] {
  if (!Array.isArray(raw) || raw.length > CHECK_MAX) throw new InputError('items');
  const seen = new Set<string>();
  const out: CheckItem[] = [];
  for (const x of raw) {
    if (!isObj(x) || !isId(x.id) || seen.has(x.id)) throw new InputError('item');
    seen.add(x.id);
    const name = cleanLine(x.name, CHECK_NAME_MAX);
    if (!name) continue;
    const date = typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : '';
    out.push({ id: x.id, name, got: x.got === true, date });
  }
  return out;
}

// ── 오가는 자료 모양 ───────────────────────────────────────
export interface WireProject {
  id: string;
  name: string;
  date: string;
  createdAt: number;
  updatedAt: number;
  /** 이름·점검일을 마지막으로 고친 때(없던 옛 점검은 만든 때) */
  metaUpdatedAt: number;
}
export interface WireSheet {
  id: string;
  name: string;
  order: number;
  kind: 'plan' | 'noplan';
  mime: string;
  width: number;
  height: number;
  /** 지금 도면 그림의 해시(도면 있는 층, 휴대폰이 읽을 수 있을 때) */
  sha256?: string;
  createdAt: number;
  updatedAt: number;
}
export interface WirePin {
  id: string;
  sheetId: string;
  number: number;
  x: number;
  y: number;
  location: string;
  memo: string;
  /** 부위(여러 개, 2026-12-09) — 기록은 통째로 바뀌므로 없으면 「부위 없음」 */
  parts?: string[];
  place?: string;
  method?: CheckMethod;
  reason?: string;
  measures?: Measure[];
  /** 「지난번 지적」에서 시작한 기록(2026-12-11) — 그 사진에 지적의 세움터 항목이 저절로 붙어 보인다 */
  prior?: PinPrior;
  createdAt: number;
  updatedAt: number;
}
export interface WirePhoto {
  id: string;
  pinId: string;
  mime: string;
  origName: string;
  size: number;
  takenAt: number;
  createdAt: number;
  updatedAt: number;
}
export interface WireAudio {
  id: string;
  pinId: string;
  mime: string;
  durationMs: number;
  createdAt: number;
}
export interface WireTomb {
  id: string;
  kind: ItemKind;
  deletedAt: number;
}
/** 휴대폰이 가진 파일 하나(크기·형식, 알면 해시) */
export interface WireFile {
  kind: FileKind;
  id: string;
  size: number;
  mime: string;
  sha256?: string;
}
export interface FieldRequest {
  project: WireProject;
  sheets: WireSheet[];
  pins: WirePin[];
  photos: WirePhoto[];
  audios: WireAudio[];
  tombstones: WireTomb[];
  files: WireFile[];
  /** 「이 휴대폰에서만 지우기」 전 확인: 서버가 파일을 실제로 다시 열어 본다 */
  verify?: boolean;
}
export interface FieldResponse {
  /** 이 요청의 파일 중 서버에 없는(확인 안 된) 것 */
  missing: { kind: FileKind; id: string }[];
  /** 모양이 틀려 받지 않은 항목 수 */
  dropped: number;
  /** 받았지만 글자가 길어 잘렸거나 값이 틀려 바뀐 항목 수 — 0 이 아니면 휴대폰은 「기록 남음」(지우기 막힘) */
  altered: number;
  serverTime: number;
  /** 기록의 「지난번 지적」 칸을 아는 서버(2026-12-11~). 없으면 휴대폰은 그 칸이 든 기록을 「안 받음」으로 센다 */
  priorOk?: boolean;
}

// ── 들어온 값 검사(서버) ─────────────────────────────────────
export class InputError extends Error {}

const METHOD_VALUES = new Set<CheckMethod>(CHECK_METHODS.map((m) => m.value));
const ITEM_KINDS: ItemKind[] = ['sheet', 'pin', 'photo', 'audio'];
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
export const isSha = (v: unknown): v is string => typeof v === 'string' && SHA256_HEX_RE.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 시각: 음수·이상한 값은 0, 서버 시각 + 5분보다 미래면 거기까지 */
export function clampTime(v: unknown, now: number): number {
  const t = num(v);
  if (t < 0) return 0;
  return Math.min(t, now + FUTURE_SKEW_MS);
}

/** 기록 하나의 종류(서버가 시각을 기억하는 단위) */
export type FieldRecordKind = 'project' | 'sheet' | 'pin' | 'photo' | 'audio' | 'tomb';
/**
 * 시각을 자른 기록 하나 — 그 판의 「판 시각」(기록이 마지막으로 고쳐진 시각, 기기가 보낸 그대로)과 자를 때 쓴 서버 시각.
 * 서버는 이것을 그 줄에 기억해 두었다가 같은 판이 다시 오면 at 으로 다시 자른다(`baseOf`).
 */
export interface ClampedRecord {
  kind: FieldRecordKind;
  id: string;
  raw: number;
  at: number;
}
/** 이 기록의 이 판을 자를 때 쓸 서버 시각(처음 받은 때). 모르면 undefined → 이번 요청의 서버 시각 */
export type BaseOf = (kind: FieldRecordKind, id: string, raw: number) => number | undefined;

/**
 * PUT /p/{pid}/field 본문 검사. 점검 id 가 틀리면 요청 전체를 거절하고,
 * 항목 하나의 모양이 틀리면 그것만 빼고(dropped) 나머지는 받는다 — 한 장 때문에 영영 못 올리는 일이 없게.
 *
 * 미래 시각(시계가 5분 넘게 빠른 기기): 기록마다 「판 시각」(사진·기록·층·점검 = updatedAt, 녹음 = createdAt, 지운 기록 = deletedAt)으로
 * 판을 알아보고, `baseOf` 가 그 판을 처음 받은 서버 시각을 알려 주면 그 시각 + 5분으로 자른다. 모르는 판(처음 온 판)은 지금 + 5분.
 * 예전에는 요청 때마다 「지금 + 5분」이라, 시계가 빠른 휴대폰이 같은 사진을 다시 보낼 때마다 시각이 늘어나
 * 사무실에서 옮긴 사진을 이기고 되돌렸다(2026-12-18 재검토). 휴대폰이 정말 다시 고치면 판 시각이 바뀌어 새 판으로 받는다.
 * 잘린 기록은 `clamped` 로 알린다(서버가 기억해 둠).
 */
export function parseFieldRequest(
  body: unknown,
  pid: string,
  now: number,
  baseOf?: BaseOf,
): { req: FieldRequest; dropped: number; altered: number; clamped: ClampedRecord[] } {
  if (!isObj(body) || !isObj(body.project)) throw new InputError('project');
  const p = body.project;
  if (p.id !== pid || !isId(pid)) throw new InputError('project.id');
  let dropped = 0;
  let altered = 0;
  const clamped: ClampedRecord[] = [];
  /** 기록 하나의 시각 자르개: 판 시각으로 기준 서버 시각을 정하고, 하나라도 잘렸으면 끝낼 때 알린다 */
  const timer = (kind: FieldRecordKind, id: string, order: unknown) => {
    const raw = Math.max(0, num(order));
    const at = baseOf?.(kind, id, raw) ?? now;
    let cut = false;
    const t = (v: unknown): number => {
      const x = clampTime(v, at);
      if (x < num(v)) cut = true;
      return x;
    };
    const end = () => void (cut && clamped.push({ kind, id, raw, at }));
    return { t, end };
  };
  /** 사람이 적은 글: 길면 자르고 「바뀜」으로 센다 */
  const txt = (v: unknown, max: number): string => {
    if (typeof v !== 'string') return '';
    if (v.length > max) altered += 1;
    return v.slice(0, max);
  };
  const list = <T>(v: unknown, f: (x: Record<string, unknown>) => T | null): T[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new InputError('list');
    const out: T[] = [];
    for (const x of v) {
      const r = isObj(x) ? f(x) : null;
      if (r) out.push(r);
      else dropped += 1;
    }
    return out;
  };
  const total = ['sheets', 'pins', 'photos', 'audios', 'tombstones', 'files'].reduce((s, k) => s + (Array.isArray(body[k]) ? (body[k] as unknown[]).length : 0), 0);
  if (total > FIELD_MAX_ITEMS) throw new InputError('too many');
  const pt = timer('project', pid, p.updatedAt);
  const t = pt.t;
  const createdAt = t(p.createdAt);
  const project: WireProject = {
    id: pid,
    name: txt(p.name, TEXT_MAX.projectName),
    date: typeof p.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? p.date : (p.date ? (altered++, '') : ''),
    createdAt,
    updatedAt: t(p.updatedAt),
    metaUpdatedAt: p.metaUpdatedAt === undefined ? createdAt : t(p.metaUpdatedAt),
  };
  pt.end();
  const sheets = list<WireSheet>(body.sheets, (s) => {
    if (!isId(s.id)) return null;
    const noplan = s.kind === 'noplan';
    const { t, end } = timer('sheet', s.id, s.updatedAt);
    const out: WireSheet = {
      id: s.id,
      name: txt(s.name, TEXT_MAX.sheetName),
      order: Math.round(num(s.order)),
      kind: noplan ? 'noplan' : 'plan',
      mime: noplan ? '' : fileMime('sheet', s.mime),
      width: noplan ? 0 : Math.max(0, Math.round(num(s.width))),
      height: noplan ? 0 : Math.max(0, Math.round(num(s.height))),
      ...(!noplan && isSha(s.sha256) ? { sha256: s.sha256 } : {}),
      createdAt: t(s.createdAt),
      updatedAt: t(s.updatedAt),
    };
    end();
    return out;
  });
  const pins = list<WirePin>(body.pins, (x) => {
    if (!isId(x.id) || !isId(x.sheetId)) return null;
    const { t, end } = timer('pin', x.id, x.updatedAt);
    const pin: WirePin = {
      id: x.id,
      sheetId: x.sheetId,
      number: Math.max(1, Math.round(num(x.number, 1))),
      x: clamp01(num(x.x, 0.5)),
      y: clamp01(num(x.y, 0.5)),
      location: txt(x.location, TEXT_MAX.location),
      memo: txt(x.memo, TEXT_MAX.memo),
      createdAt: t(x.createdAt),
      updatedAt: t(x.updatedAt),
    };
    if (Array.isArray(x.parts)) {
      if (x.parts.length > TEXT_MAX.parts) altered += 1;
      pin.parts = x.parts.slice(0, TEXT_MAX.parts).filter((v): v is string => typeof v === 'string').map((v) => txt(v, TEXT_MAX.partName)).filter(Boolean);
    }
    if (typeof x.place === 'string') pin.place = txt(x.place, TEXT_MAX.place);
    if (METHOD_VALUES.has(x.method as CheckMethod)) pin.method = x.method as CheckMethod;
    if (typeof x.reason === 'string') pin.reason = txt(x.reason, TEXT_MAX.reason);
    if (Array.isArray(x.measures)) {
      if (x.measures.length > TEXT_MAX.measures) altered += 1;
      pin.measures = x.measures.slice(0, TEXT_MAX.measures).map((m) => {
        if (!isObj(m)) {
          altered += 1;
          return { name: '', value: '', unit: '' };
        }
        return { name: txt(m.name, TEXT_MAX.measureName), value: txt(m.value, TEXT_MAX.measureValue), unit: txt(m.unit, TEXT_MAX.measureUnit) };
      });
    }
    if (x.prior !== undefined) {
      // 모양이 틀린 지적 칸은 빼고 「바뀜」으로 센다(휴대폰은 「기록 남음」 — 그 기록을 지우지 않게)
      const pr = parsePinPrior(x.prior);
      if (pr) {
        if (pr.cut) altered += 1;
        pin.prior = pr.prior;
      } else altered += 1;
    }
    end();
    return pin;
  });
  const photos = list<WirePhoto>(body.photos, (x) => {
    if (!isId(x.id) || !isId(x.pinId)) return null;
    const { t, end } = timer('photo', x.id, x.updatedAt === undefined ? x.createdAt : x.updatedAt);
    const created = t(x.createdAt);
    const out: WirePhoto = {
      id: x.id,
      pinId: x.pinId,
      mime: fileMime('photo', x.mime),
      origName: str(x.origName, TEXT_MAX.origName),
      size: Math.max(0, Math.round(num(x.size))),
      takenAt: t(x.takenAt),
      createdAt: created,
      updatedAt: x.updatedAt === undefined ? created : t(x.updatedAt),
    };
    end();
    return out;
  });
  const audios = list<WireAudio>(body.audios, (x) => {
    if (!isId(x.id) || !isId(x.pinId)) return null;
    const { t, end } = timer('audio', x.id, x.createdAt);
    const out: WireAudio = { id: x.id, pinId: x.pinId, mime: fileMime('audio', x.mime), durationMs: Math.max(0, num(x.durationMs)), createdAt: t(x.createdAt) };
    end();
    return out;
  });
  // 「층 사진」 묶음의 지운 기록은 받지 않는다(빠진 것으로도 세지 않음 — 휴대폰이 「기록 남음」에 묶이지 않게)
  const tombsIn = Array.isArray(body.tombstones) ? body.tombstones.filter((x) => !(isObj(x) && typeof x.id === 'string' && isFloorPinId(x.id))) : body.tombstones;
  const tombstones = list<WireTomb>(tombsIn, (x) => {
    if (!isId(x.id) || !ITEM_KINDS.includes(x.kind as ItemKind)) return null;
    const { t, end } = timer('tomb', x.id, x.deletedAt);
    const out: WireTomb = { id: x.id, kind: x.kind as ItemKind, deletedAt: t(x.deletedAt) };
    end();
    return out;
  });
  const files = list<WireFile>(body.files, (x) => {
    const kind = x.kind as FileKind;
    // 건축물대장(ledger)·사무실에서 올린 자료(doc·page)는 사무실 화면으로만 알린다
    if (!FILE_KINDS.includes(kind) || OFFICE_KINDS.includes(kind) || !isId(x.id)) return null;
    const size = num(x.size, -1);
    // 크기 0·상한 넘음은 받지 않는다(휴대폰도 올리지 않고 「남음」에 남김)
    if (!Number.isInteger(size) || size <= 0 || size > MAX_BYTES[kind]) return null;
    return { kind, id: x.id, size, mime: fileMime(kind, x.mime), ...(isSha(x.sha256) ? { sha256: x.sha256 } : {}) };
  });
  return { req: { project, sheets, pins, photos, audios, tombstones, files, verify: body.verify === true }, dropped, altered, clamped };
}

// ── 서버에 저장하는 모양 ───────────────────────────────────
export interface StoredProject extends WireProject {
  /** 사무실 화면에서 적은 건물 정보와 그 시각(휴대폰 기록이 덮지 않게 따로) */
  building?: BuildingInfo;
  buildingAt?: number;
  /** 다 올라간(서버가 확인한) 건축물대장 */
  ledger?: LedgerRef;
  /** 알렸지만 아직 다 안 올라간 새 건축물대장 — 확인되면 ledger 로 바뀐다(그 전까지 예전 파일을 받을 수 있게) */
  ledgerNext?: LedgerRef;
  /** 진행 상태와 바꾼 서버 시각(사무실 화면에서만 — 휴대폰 기록이 덮지 않게 따로). 없으면 「점검 중」 */
  stage?: Stage;
  stageAt?: number;
}
export interface PlanPart {
  mime: string;
  width: number;
  height: number;
  sha256?: string;
  /** 이 그림이 들어온 층 기록의 updatedAt */
  at: number;
}
export interface StoredSheet {
  id: string;
  name: string;
  order: number;
  createdAt: number;
  updatedAt: number;
  /** 도면 그림(한 번이라도 그림이 있었으면 남는다 — 그림 있는 층을 도면 없는 곳으로 되돌리지 않음) */
  plan?: PlanPart;
}

export function storedSheetOf(w: WireSheet): StoredSheet {
  const s: StoredSheet = { id: w.id, name: w.name, order: w.order, createdAt: w.createdAt, updatedAt: w.updatedAt };
  if (w.kind === 'plan') s.plan = { mime: w.mime, width: w.width, height: w.height, ...(w.sha256 ? { sha256: w.sha256 } : {}), at: w.updatedAt };
  return s;
}

// ── 합치기(순서 무관: 모두 「더 큰 쪽」) ───────────────────────
/** 칸 순서와 상관없는 글자로 — 같은 시각일 때 정하는 기준 */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObj(v))
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 사진 순서(찍은 시각 → 만든 시각 → id) — 사무실 화면의 「몇 번째 사진」도 이 순서 */
export const byTaken = (a: { takenAt?: number; createdAt: number; id: string }, b: { takenAt?: number; createdAt: number; id: string }) =>
  (a.takenAt ?? a.createdAt) - (b.takenAt ?? b.createdAt) || a.createdAt - b.createdAt || cmp(a.id, b.id);
/** 시각이 늦은 쪽, 같으면 글자 순서가 뒤인 쪽 */
function later<T>(a: T | undefined, b: T, at: (x: T) => number): T {
  if (a === undefined) return b;
  const d = at(b) - at(a);
  if (d !== 0) return d > 0 ? b : a;
  return cmp(stable(b), stable(a)) > 0 ? b : a;
}
const minPos = (a: number, b: number) => (a > 0 && b > 0 ? Math.min(a, b) : Math.max(a, b));
/** 도면 그림: 늦은 쪽, 같은 시각이면 해시가 있는 쪽(해시 없는 기록이 해시를 지우지 못하게) */
function laterPlan(a: PlanPart, b: PlanPart): PlanPart {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (!!a.sha256 !== !!b.sha256) return a.sha256 ? a : b;
  return later(a, b, (x) => x.at);
}

export function mergeProject(a: StoredProject | undefined, b: StoredProject): StoredProject {
  if (!a) return b;
  const meta = later(a, b, (x) => x.metaUpdatedAt);
  const out: StoredProject = {
    id: b.id,
    name: meta.name,
    date: meta.date,
    metaUpdatedAt: Math.max(a.metaUpdatedAt, b.metaUpdatedAt),
    createdAt: minPos(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  };
  // 건물 정보·건축물대장: 휴대폰 기록(이 칸 없음)이 지우지 않게, 있는 쪽 중 늦은 것
  const withB = [a, b].filter((x) => x.building !== undefined && x.buildingAt !== undefined);
  if (withB.length) {
    const w = withB.length === 2 ? later(withB[0], withB[1], (x) => x.buildingAt ?? 0) : withB[0];
    out.building = w.building;
    out.buildingAt = w.buildingAt;
  }
  const laterRef = (x?: LedgerRef, y?: LedgerRef) => (x && y ? later(x, y, (r) => r.at) : (x ?? y));
  const ledger = laterRef(a.ledger, b.ledger);
  const ledgerNext = laterRef(a.ledgerNext, b.ledgerNext);
  if (ledger) out.ledger = ledger;
  // 올라가는 중인 파일은 확인된 파일보다 늦게 알린 것일 때만 남긴다
  if (ledgerNext && !(ledger && ledger.at >= ledgerNext.at)) out.ledgerNext = ledgerNext;
  // 진행 상태: 건물 정보와 같게 — 휴대폰 기록(이 칸 없음)이 지우지 않게, 있는 쪽 중 늦게 바꾼 것
  const withS = [a, b].filter((x) => isStage(x.stage) && typeof x.stageAt === 'number');
  if (withS.length) {
    const w = withS.length === 2 ? later(withS[0], withS[1], (x) => x.stageAt ?? 0) : withS[0];
    out.stage = w.stage;
    out.stageAt = w.stageAt;
  }
  return out;
}

export const mergeHide = (a: WireHide | undefined, b: WireHide): WireHide => later(a, b, (x) => x.at);

export function mergeSheet(a: StoredSheet | undefined, b: StoredSheet): StoredSheet {
  if (!a) return b;
  const meta = later(a, b, (x) => x.updatedAt);
  const plan = a.plan && b.plan ? laterPlan(a.plan, b.plan) : (a.plan ?? b.plan);
  const out: StoredSheet = { id: b.id, name: meta.name, order: meta.order, createdAt: minPos(a.createdAt, b.createdAt), updatedAt: meta.updatedAt };
  if (plan) out.plan = plan;
  return out;
}

/**
 * 기록: 늦게 고친 쪽. 단 「지난번 지적」(prior)은 기록을 시작할 때 한 번 정해지고 휴대폰에서 바꾸지 않으므로, 한쪽에만 있으면 남긴다
 * (이 칸을 모르는 옛 판 앱·서버를 거친 기록이 같은 시각으로 오면 정렬상 prior 없는 쪽이 이겨 사진의 항목이 조용히 사라지던 문제 — 2026-12-11 검토)
 */
export function mergePin(a: WirePin | undefined, b: WirePin): WirePin {
  const w = later(a, b, (x) => x.updatedAt);
  const prior = w.prior ?? a?.prior ?? b.prior;
  return prior && !w.prior ? { ...w, prior } : w;
}
export const mergePhoto = (a: WirePhoto | undefined, b: WirePhoto): WirePhoto => later(a, b, (x) => x.updatedAt);
export const mergeAudio = (a: WireAudio | undefined, b: WireAudio): WireAudio => later(a, b, (x) => x.createdAt);
export const mergeTomb = (a: WireTomb | undefined, b: WireTomb): WireTomb => later(a, b, (x) => x.deletedAt);

// ── 파일 확인 기록 ────────────────────────────────────────────
/** 서버가 확인한 파일 한 판: 「{sha256}:{크기}」 */
export const okEntry = (sha256: string, size: number): string => `${sha256}:${size}`;
export function parseOk(e: string): { sha256: string; size: number } | null {
  const [sha256, size] = e.split(':');
  return isSha(sha256) && /^\d+$/.test(size ?? '') ? { sha256, size: Number(size) } : null;
}
/** 확인 기록에 그 파일이 있는지(해시를 모르면 크기만으로 — 원본은 바뀌지 않으므로) */
export function okMatch(ok: readonly string[] | undefined, size: number, sha256?: string): { sha256: string; size: number } | null {
  for (const e of ok ?? []) {
    const p = parseOk(e);
    if (p && p.size === size && (!sha256 || p.sha256 === sha256)) return p;
  }
  return null;
}
/** 휴대폰이 알린 파일 한 판: 「{크기}:{형식}」 */
export const decEntry = (size: number, mime: string): string => `${size}:${mime}`;

// ── 읽을 때 보일지 계산 ───────────────────────────────────────
export interface ServerState {
  project?: StoredProject;
  sheets: StoredSheet[];
  pins: WirePin[];
  photos: WirePhoto[];
  audios: WireAudio[];
  tombs: WireTomb[];
  /** 파일마다 서버가 확인한 판(「sha:크기」)과 휴대폰이 알린 판(「크기:형식」) */
  files: { kind: FileKind; id: string; ok: string[]; dec: string[] }[];
  /** 사진·쪽 id 마다 붙인 항목(tags)과, 기록에서 따라온 항목 중 이 사진에서 뺀 것(off) */
  tags: { photoId: string; tags: string[]; off?: string[] }[];
  /** 사무실에서 올린 자료(2026-12-11) */
  docs?: StoredDoc[];
  prior?: PriorList;
  check?: CheckList;
  /** 사무실 화면에서 휴지통으로 옮긴 것(없으면 빈 목록) */
  hides?: WireHide[];
  /** 서버가 그 기록·사진을 마지막으로 받아 바꾼 시각(「pin#id」·「photo#id」) — 휴지통에서 「지운 뒤 새로 올라옴」을 서버 시각끼리 견주려고 */
  recv?: Record<string, number>;
}

export interface ViewSheet {
  id: string;
  name: string;
  order: number;
  kind: 'plan' | 'noplan';
  uploaded: boolean;
}
export interface ViewPhoto extends WirePhoto {
  uploaded: boolean;
  /** 작은 그림이 따로 올라와 있음(없으면 원본으로 보여 줌) */
  thumb: boolean;
  tags: string[];
}
export interface ViewAudio extends WireAudio {
  uploaded: boolean;
}
export interface ViewCounts {
  photos: number;
  photosUp: number;
  files: number;
  filesUp: number;
}
export interface ProjectView {
  project: StoredProject | null;
  sheets: ViewSheet[];
  pins: WirePin[];
  photos: ViewPhoto[];
  audios: ViewAudio[];
  counts: ViewCounts;
  /** 건축물대장 파일이 서버에 다 올라왔는지 */
  ledgerUploaded?: boolean;
  /** 새 건축물대장을 알렸는데 아직 다 안 올라감 */
  ledgerPending?: boolean;
  /** 휴지통(사무실 화면에서 지운 기록·사진·자료, 옮긴 때 hiddenAt) */
  trash?: {
    pins: (WirePin & { hiddenAt: number; photos: number; newPhotos: number; changedAfter: boolean })[];
    photos: (ViewPhoto & { hiddenAt: number })[];
    docs?: (ViewDoc & { hiddenAt: number })[];
  };
  /** 사무실에서 올린 자료(올린 순서). 예전 서버는 없음 */
  docs?: ViewDoc[];
  /** 지난번 지적(저장한 적 없으면 null). 예전 서버는 없음 */
  prior?: PriorList | null;
  /** 받을 서류 확인표(저장한 적 없으면 null). 예전 서버는 없음 */
  check?: CheckList | null;
  /** 360 자리와 360 원본 — 서버가 주는 칸이 아니다. 앱이 받자마자 pins·photos 에서 갈라낸 것(lib/panoPin.ts splitPanoView) */
  panos?: { pins: WirePin[]; photos: ViewPhoto[] };
}
export interface ViewDocPage extends DocPage {
  uploaded: boolean;
  thumbUp: boolean;
  tags: string[];
}
export interface ViewDoc extends Omit<StoredDoc, 'pages'> {
  /** 원본 PDF 가 다 올라옴 */
  fileUp: boolean;
  pages: ViewDocPage[];
}

/** 사진 하나에 보이는 항목 = 붙인 항목 ∪ (기록에서 따라온 항목 − 이 사진에서 뺀 항목). 세움터 순서로 정렬 */
export function visibleTags(own: readonly string[], fromPin: readonly string[], off: readonly string[]): string[] {
  const offSet = new Set(off);
  const all = new Set([...own, ...fromPin.filter((t) => !offSet.has(t))]);
  return [...all].sort((a, b) => compareCode(tagCode(a), tagCode(b)) || cmp(a, b));
}

/**
 * 보일 것만 계산한다(앱 pkg.ts 가져오기와 같은 규칙).
 * - 기록·사진·녹음: 지운 기록이 마지막 고침보다 늦거나 같으면 숨김(지운 뒤에 고쳤으면 보임)
 * - 층: 지운 기록이 마지막 고침보다 늦고, 보이는 기록이 하나도 없을 때만 숨김
 * - 사진·녹음은 그 기록이 보일 때만
 */
export function computeView(s: ServerState): ProjectView {
  const tomb = new Map<string, number>();
  // 「층 사진」 묶음의 지운 기록은 쓰지 않는다(이 판 전에 받아 둔 것도 — 다른 휴대폰 사진까지 숨기므로)
  for (const t of s.tombs) if (!isFloorPinId(t.id)) tomb.set(t.id, Math.max(tomb.get(t.id) ?? -Infinity, t.deletedAt));
  const gone = (id: string, at: number) => tomb.has(id) && tomb.get(id)! >= at;
  const files = new Map(s.files.map((f) => [`${f.kind}#${f.id}`, f]));
  const fileOf = (kind: FileKind, id: string) => files.get(`${kind}#${id}`);
  // 원본은 바뀌지 않으므로 「확인된 판이 하나라도」, 작은 그림은 알린 크기 중 하나가 확인되면
  const uploadedAny = (kind: FileKind, id: string) => (fileOf(kind, id)?.ok.length ?? 0) > 0;
  const declared = (kind: FileKind, id: string) => (fileOf(kind, id)?.dec.length ?? 0) > 0;

  // 사무실 화면에서 휴지통으로 옮긴 것(가장 늦은 기록이 「숨김」인 것)
  const hideLatest = new Map<string, WireHide>();
  for (const h of s.hides ?? []) hideLatest.set(`${h.kind}#${h.id}`, mergeHide(hideLatest.get(`${h.kind}#${h.id}`), h));
  const hiddenAt = (kind: WireHide['kind'], id: string): number | null => {
    const h = hideLatest.get(`${kind}#${id}`);
    return h && h.hidden ? h.at : null;
  };
  const alivePins = s.pins.filter((p) => !gone(p.id, p.updatedAt));
  const pins = alivePins.filter((p) => hiddenAt('pin', p.id) === null);
  const livePinSheets = new Set(pins.map((p) => p.sheetId));
  const pinIds = new Set(pins.map((p) => p.id));
  const sheets: ViewSheet[] = s.sheets
    .filter((sh) => !(gone(sh.id, sh.updatedAt) && !livePinSheets.has(sh.id)))
    .map((sh) => ({
      id: sh.id,
      name: sh.name,
      order: sh.order,
      kind: sh.plan ? 'plan' : 'noplan',
      uploaded: !sh.plan || (!!sh.plan.sha256 && (fileOf('sheet', sh.id)?.ok ?? []).some((e) => parseOk(e)?.sha256 === sh.plan!.sha256)),
    }));
  const tagRows = new Map(s.tags.map((t) => [t.photoId, t]));
  // 기록이 「지난번 지적」에서 시작했으면 그 지적의 항목이 사진에 따라온다(이 사진에서 뺀 것은 off)
  const pinTags = new Map(s.pins.map((p) => [p.id, (p.prior?.tags ?? []).filter(isTagLike)]));
  const tagsOf = (id: string, pinId?: string) => {
    const row = tagRows.get(id);
    return visibleTags(row?.tags ?? [], pinId ? (pinTags.get(pinId) ?? []) : [], row?.off ?? []);
  };
  const toViewPhoto = (p: WirePhoto): ViewPhoto => ({ ...p, uploaded: uploadedAny('photo', p.id), thumb: uploadedAny('thumb', p.id), tags: tagsOf(p.id, p.pinId) });
  const photos: ViewPhoto[] = s.photos.filter((p) => pinIds.has(p.pinId) && !gone(p.id, p.updatedAt) && hiddenAt('photo', p.id) === null).map(toViewPhoto);
  const audios: ViewAudio[] = s.audios.filter((a) => pinIds.has(a.pinId) && !gone(a.id, a.createdAt)).map((a) => ({ ...a, uploaded: uploadedAny('audio', a.id) }));

  sheets.sort((a, b) => a.order - b.order || cmp(a.id, b.id));
  pins.sort((a, b) => a.number - b.number || a.createdAt - b.createdAt || cmp(a.id, b.id));
  photos.sort(byTaken);
  audios.sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id));

  // 수: 사진 원본, (알려 온) 작은 그림, 녹음, 그림 있는 층
  const planSheets = sheets.filter((x) => x.kind === 'plan');
  const thumbs = photos.filter((p) => declared('thumb', p.id));
  const counts: ViewCounts = {
    photos: photos.length,
    photosUp: photos.filter((p) => p.uploaded).length,
    files: photos.length + thumbs.length + audios.length + planSheets.length,
    filesUp: photos.filter((p) => p.uploaded).length + thumbs.filter((p) => p.thumb).length + audios.filter((a) => a.uploaded).length + planSheets.filter((x) => x.uploaded).length,
  };
  // 휴지통: 숨긴 기록(그 안 사진 수와 함께), 보이는 기록 안에서 숨긴 사진
  // newPhotos = 지운 뒤에 서버가 그 기록에서 새로 받은(바뀐) 사진, changedAfter = 지운 뒤 기록 자체가 바뀜(사무실 화면에 「되살려 확인」 안내)
  // 서버가 받은 시각(recv)끼리 견준다 — 휴대폰 시각은 틀릴 수 있고, 지하에서 찍은 사진이 나중에 올라올 수 있다. 예전 자료(recv 없음)만 찍은 시각으로.
  const recvOf = (kind: 'pin' | 'photo', id: string, fallback: number) => s.recv?.[`${kind}#${id}`] ?? fallback;
  const trashPins = alivePins
    .filter((p) => hiddenAt('pin', p.id) !== null)
    .map((p) => {
      const at = hiddenAt('pin', p.id)!;
      const inPin = s.photos.filter((ph) => ph.pinId === p.id && !gone(ph.id, ph.updatedAt) && hiddenAt('photo', ph.id) === null);
      const newPhotos = inPin.filter((ph) => recvOf('photo', ph.id, ph.createdAt) > at).length;
      return { ...p, hiddenAt: at, photos: inPin.length, newPhotos, changedAfter: recvOf('pin', p.id, 0) > at };
    });
  const trashPhotos = s.photos
    .filter((p) => pinIds.has(p.pinId) && !gone(p.id, p.updatedAt) && hiddenAt('photo', p.id) !== null)
    .map((p) => ({ ...toViewPhoto(p), hiddenAt: hiddenAt('photo', p.id)! }));
  trashPins.sort((a, b) => b.hiddenAt - a.hiddenAt);
  trashPhotos.sort((a, b) => b.hiddenAt - a.hiddenAt);
  const ledger = s.project?.ledger;
  const ledgerUploaded = !!ledger && (fileOf('ledger', ledger.id)?.ok ?? []).some((e) => parseOk(e)?.sha256 === ledger.sha256);
  const ledgerPending = !!s.project?.ledgerNext;
  // 사무실에서 올린 자료 — 현장 파일 수(counts)에는 넣지 않는다(휴대폰 「모두 올라갔어요」와 상관없게)
  const okSha = (kind: FileKind, id: string, sha256: string) => (fileOf(kind, id)?.ok ?? []).some((e) => parseOk(e)?.sha256 === sha256);
  const toViewDoc = (d: StoredDoc): ViewDoc => ({
    ...d,
    fileUp: !!d.file && okSha('doc', d.id, d.file.sha256),
    pages: d.pages.map((pg) => ({ ...pg, uploaded: okSha('page', pg.id, pg.sha256), thumbUp: !!pg.thumb && okSha('thumb', pg.id, pg.thumb.sha256), tags: tagsOf(pg.id) })),
  });
  const allDocs = [...(s.docs ?? [])].sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id));
  const docs = allDocs.filter((d) => hiddenAt('doc', d.id) === null).map(toViewDoc);
  const trashDocs = allDocs
    .filter((d) => hiddenAt('doc', d.id) !== null)
    .map((d) => ({ ...toViewDoc(d), hiddenAt: hiddenAt('doc', d.id)! }))
    .sort((a, b) => b.hiddenAt - a.hiddenAt);
  return {
    project: s.project ?? null,
    sheets,
    pins,
    photos,
    audios,
    counts,
    ledgerUploaded,
    ledgerPending,
    trash: { pins: trashPins, photos: trashPhotos, docs: trashDocs },
    docs,
    prior: s.prior ?? null,
    check: s.check ?? null,
  };
}

// ── 점검 목록 한 줄 ──────────────────────────────────────────
export interface ProjectListItem {
  id: string;
  name: string;
  date: string;
  /** 건물 정보의 주소(도로명 먼저) — 찾기·지역 거르기용 */
  address?: string;
  /** 진행 상태(칸이 없던 점검은 「점검 중」) */
  stage: Stage;
  /** 건축물대장 주용도 — 용도 거르기용 */
  use?: string;
  /** 휴지통으로 옮긴 때(휴지통 목록에서만) */
  trashedAt?: number;
  /** 휴지통에 간 뒤에도 휴대폰이 새 기록을 올림(사무실 화면에 「되살려 확인」 안내) */
  changedAfterTrash?: boolean;
  photos: number;
  photosUp: number;
  files: number;
  filesUp: number;
  updatedAt: number;
}
