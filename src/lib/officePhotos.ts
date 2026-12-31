/**
 * 사무실 화면 「층별로 보기」의 계산 부분(2026-12-15) — 층·핀·사진 묶기, 받을 파일 이름, 다른 층으로 옮기기.
 * 화면·서버를 모르는 순수 함수만. 사진을 잃지 않게 지키는 것:
 * - 옮기기는 **사진만**(핀은 그대로) — 핀을 옮기면 휴대폰에서 메모 하나만 고쳐도 되돌아간다.
 * - 사무실은 지운 기록(tombstone)을 절대 보내지 않는다 — 다른 사람이 그사이 넣은 사진까지 사라질 수 있다.
 */
import {
  byTaken,
  isCurrentTag,
  type FileKind,
  type ProjectView,
  type StoredProject,
  type ViewAudio,
  type ViewPhoto,
  type ViewSheet,
  type WireAudio,
  type WirePhoto,
  type WirePin,
  type WireProject,
  type WireSheet,
} from '../shared/sync-model';
import { FLOOR_PIN, floorPinId, isUnplaced } from './floorPin';
import { cleanForFileName, extFromMime, makeUniquePaths, padNumber } from './naming';
import { defaultPlace, fileLocation, locationLabel, recordText } from './record';
import { docCaption, photoExt, seumteoCaption } from './seumteo';
import { isPriorDoc } from './priorDocs';

// ── 「층 사진」 기록 ───────────────────────────────────────
// 규칙은 휴대폰과 같이 쓰므로 lib/floorPin.ts 에 있다
export { FLOOR_PIN, floorPinId, isUnplaced };

/** 글이나 지난번 지적이 적힌 기록인가(저절로 들어가는 위치 낱말 「지하」 등은 글로 치지 않는다) */
export const hasText = (p: WirePin): boolean => !!(locationLabel(p) || recordText({ ...p, place: '' }) || p.prior);
/** 보여 줄 것이 있는 묶음(사진·녹음·글). 사진을 모두 옮겨 간 「층 사진」 기록은 빈 것 */
export const hasContent = (g: PinGroup): boolean => g.photos.length > 0 || g.audios.length > 0 || hasText(g.pin);

// ── 층 기록이 서버에 없는 사진 ─────────────────────────────
/** 휴대폰이 도면 그림을 읽지 못하면 그 층은 안 보내고 핀·사진만 올린다 — 안 보이게 두지 않고 이 이름의 층에 모은다 */
export const LOST_SHEET = 'lost-sheet';
export function withLost(view: ProjectView): ProjectView {
  const known = new Set(view.sheets.map((s) => s.id));
  const pano = view.panos?.pins ?? [];
  if (view.pins.every((p) => known.has(p.sheetId)) && pano.every((p) => known.has(p.sheetId))) return view;
  const lost: ViewSheet = { id: LOST_SHEET, name: '층 정보 없는 사진', order: Math.max(-1, ...view.sheets.map((s) => s.order)) + 1, kind: 'noplan', uploaded: true };
  const put = (p: WirePin) => (known.has(p.sheetId) ? p : { ...p, sheetId: LOST_SHEET });
  return { ...view, sheets: [...view.sheets, lost], pins: view.pins.map(put), ...(view.panos ? { panos: { ...view.panos, pins: pano.map(put) } } : {}) };
}

// ── 층마다 핀·사진 묶기 ────────────────────────────────────
export interface PinGroup {
  pin: WirePin;
  /** 화면·파일 이름의 번호: 「3」, 같은 층에 같은 번호가 둘이면 「1」·「1-2」. 자리 없는 기록은 빈 글자 */
  label: string;
  /** 「핀 3 · 기계실 벽」·「층 사진」 */
  title: string;
  placed: boolean;
  photos: ViewPhoto[];
  audios: ViewAudio[];
}
export interface OfficeFloor {
  sheet: ViewSheet;
  /** 도면 핀(번호 순) 다음에 자리 없는 기록 */
  groups: PinGroup[];
  /** 이 층 사진 모두(묶음 순서대로) */
  photos: ViewPhoto[];
  /** 받을 때 폴더·파일 이름 앞에 쓰는 층 이름(같은 이름의 층이 둘이면 뒤엣것에 (2)) */
  folder: string;
}

export function officeFloors(raw: ProjectView): OfficeFloor[] {
  const view = withLost(raw);
  const photosByPin = groupBy(view.photos, (p) => p.pinId);
  const audiosByPin = groupBy(view.audios, (a) => a.pinId);
  const folders = makeUniquePaths(view.sheets.map((s) => cleanForFileName(s.name, 20) || '도면'));
  return view.sheets.map((sheet, i) => {
    const seen = new Map<number, number>();
    const groups = view.pins
      .filter((p) => p.sheetId === sheet.id)
      .map((pin): PinGroup => {
        const placed = !isUnplaced(pin);
        let label = '';
        if (placed) {
          const n = (seen.get(pin.number) ?? 0) + 1;
          seen.set(pin.number, n);
          label = n === 1 ? String(pin.number) : `${pin.number}-${n}`;
        }
        const loc = locationLabel(pin);
        const title = placed ? `${pinWord(sheet)} ${label}${loc ? ` · ${loc}` : ''}` : loc ? `층 사진 · ${loc}` : '층 사진';
        return { pin, label, title, placed, photos: photosByPin.get(pin.id) ?? [], audios: audiosByPin.get(pin.id) ?? [] };
      })
      .sort((a, b) => Number(b.placed) - Number(a.placed));
    return { sheet, groups, photos: groups.flatMap((g) => g.photos), folder: folders[i] };
  });
}

/** 사진마다 화면에 보일 이름: 「지하1층 · 핀 1 · 화장실 바닥」 */
export const photoTitles = (floors: readonly OfficeFloor[]): Map<string, string> => new Map(floors.flatMap((f) => f.groups.flatMap((g) => g.photos.map((p) => [p.id, `${f.sheet.name} · ${g.title}`] as const))));

/** 도면이 없는 곳(외부 등)에서는 핀이 아니라 「기록」 */
export const pinWord = (s: Pick<ViewSheet, 'kind'>): string => (s.kind === 'noplan' ? '기록' : '핀');

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = m.get(k);
    if (list) list.push(it);
    else m.set(k, [it]);
  }
  return m;
}

// ── 받을 파일 이름 ────────────────────────────────────────
export interface PhotoPlace {
  /** 파일 이름: 「지하2층_핀3_방화문_1.jpg」·「지하2층_001.jpg」 */
  name: string;
  /** 층 폴더 */
  folder: string;
  sheetId: string;
}

/**
 * 사진마다 받을 이름. 전체·층·고른 것·한 장 어느 것으로 받아도 같은 이름이 되게 늘 점검 전체로 정한다.
 * 휴지통에 간 사진도 번호를 차지한다(한 장 지워도 뒤 사진 이름이 안 바뀌게).
 */
export function photoPlaces(view: ProjectView, floors = officeFloors(view)): Map<string, PhotoPlace> {
  const all = groupBy([...view.photos, ...(view.trash?.photos ?? [])].sort(byTaken), (p) => p.pinId);
  const out = new Map<string, PhotoPlace>();
  for (const f of floors) {
    for (const g of f.groups.filter((x) => x.placed)) {
      const loc = cleanForFileName(fileLocation(g.pin));
      const head = `${f.folder}_${pinWord(f.sheet)}${g.label}${loc ? `_${loc}` : ''}`;
      (all.get(g.pin.id) ?? []).forEach((p, i) => out.set(p.id, { name: `${head}_${i + 1}.${photoExt(p)}`, folder: f.folder, sheetId: f.sheet.id }));
    }
    const loose = f.groups
      .filter((x) => !x.placed)
      .flatMap((g) => all.get(g.pin.id) ?? [])
      .sort(byTaken);
    loose.forEach((p, i) => out.set(p.id, { name: `${f.folder}_${padNumber(i + 1, 3)}.${photoExt(p)}`, folder: f.folder, sheetId: f.sheet.id }));
  }
  return out;
}

/** 녹음마다 받을 이름: 「지하2층_핀3_방화문_녹음1.m4a」 */
export function audioPlaces(view: ProjectView, floors = officeFloors(view)): Map<string, PhotoPlace> {
  const out = new Map<string, PhotoPlace>();
  for (const f of floors) {
    let loose = 0;
    for (const g of f.groups) {
      const loc = cleanForFileName(fileLocation(g.pin));
      g.audios.forEach((a, i) => {
        const head = g.placed ? `${f.folder}_${pinWord(f.sheet)}${g.label}${loc ? `_${loc}` : ''}` : f.folder;
        const n = g.placed ? i + 1 : ++loose;
        out.set(a.id, { name: `${head}_녹음${n}.${extFromMime(a.mime)}`, folder: f.folder, sheetId: f.sheet.id });
      });
    }
  }
  return out;
}

// ── 세움터 순서에 들어갈 것 ────────────────────────────────
/** 세움터 순서에 들어갈 한 장 — 현장 사진 먼저(찍은 순서), 그다음 사무실에서 올린 자료의 쪽(올린 순서) */
export interface OrderEntry {
  kind: 'photo' | 'page';
  id: string;
  tags: string[];
  caption: string;
  ext: string;
  size: number;
  uploaded: boolean;
  thumb: { kind: FileKind; id: string } | null;
}

export function orderEntries(view: ProjectView): OrderEntry[] {
  const sheetName = new Map(view.sheets.map((s) => [s.id, s.name]));
  const pinOf = new Map(view.pins.map((p) => [p.id, p]));
  const photos = view.photos.map((p): OrderEntry => {
    const pin = pinOf.get(p.pinId);
    return {
      kind: 'photo',
      id: p.id,
      tags: p.tags,
      caption: pin ? seumteoCaption(pin, sheetName.get(pin.sheetId) ?? '') : '',
      ext: photoExt(p),
      size: p.size,
      uploaded: p.uploaded,
      thumb: p.thumb ? { kind: 'thumb', id: p.id } : p.uploaded ? { kind: 'photo', id: p.id } : null,
    };
  });
  // 「지난 점검 …」 자료(지난 보고서 사진)는 올해 사진이 아니므로 넣지 않는다(항목을 붙여도) — lib/priorDocs.ts
  const pages = (view.docs ?? [])
    .filter((d) => !isPriorDoc(d.title))
    .flatMap((d) =>
      d.pages.map(
        (p): OrderEntry => ({
          kind: 'page',
          id: p.id,
          tags: p.tags,
          caption: docCaption(d),
          ext: extFromMime(p.mime, ''),
          size: p.size,
          uploaded: p.uploaded,
          thumb: p.thumbUp ? { kind: 'thumb', id: p.id } : p.uploaded ? { kind: 'page', id: p.id } : null,
        }),
      ),
    );
  return [...photos, ...pages];
}

// ── 서버에 보낼 모양 ─────────────────────────────────────
/** PUT /field 에 꼭 들어가는 점검 줄 — 서버에 있는 값을 그대로 돌려보내 이름·점검일이 바뀌지 않게 */
export function wireProjectOf(p: StoredProject): WireProject {
  return { id: p.id, name: p.name, date: p.date, createdAt: p.createdAt, updatedAt: p.updatedAt, metaUpdatedAt: p.metaUpdatedAt };
}
/** 화면용 칸(올라옴·항목)을 뗀 사진 기록 */
export function wirePhotoOf(p: ViewPhoto, patch: Partial<WirePhoto> = {}): WirePhoto {
  return { id: p.id, pinId: p.pinId, mime: p.mime, origName: p.origName, size: p.size, takenAt: p.takenAt, createdAt: p.createdAt, updatedAt: p.updatedAt, ...patch };
}
export function wireAudioOf(a: ViewAudio, patch: Partial<WireAudio> = {}): WireAudio {
  return { id: a.id, pinId: a.pinId, mime: a.mime, durationMs: a.durationMs, createdAt: a.createdAt, ...patch };
}

/** 서버에 있던 시각보다 꼭 늦게 — 이 PC 시계가 느려도 옮긴 것이 이기게 */
export const laterThan = (now: number, old: number): number => Math.max(now, old + 1);
/**
 * 사람이 옮긴 사진의 고친 시각은 전보다 적어도 이만큼 늦다. 합치기가 자리를 바꿀 때는 1/1000초만 늦춘다
 * → 점검을 다시 합칠 때 손으로 옮겨 둔 사진을 알아보고 그대로 둔다(lib/officeMerge.ts).
 */
export const HAND_MOVE_MS = 2000;

// ── 층 고르기 ────────────────────────────────────────────
/** 층 이름 견주기: 빈칸 없이(「지하 2층」 = 「지하2층」) */
const floorKey = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toLowerCase();
export function findFloor<T extends { name: string }>(sheets: readonly T[], name: string): T | undefined {
  const k = floorKey(name);
  return k ? sheets.find((s) => floorKey(s.name) === k) : undefined;
}
/** 목록에 없는 층을 사무실에서 더할 때: 도면 없는 곳으로, 맨 뒤에 */
export function newFloor(id: string, name: string, sheets: readonly { order: number }[], now: number): WireSheet {
  return { id, name: name.trim().replace(/\s+/g, ' '), order: Math.max(-1, ...sheets.map((s) => s.order)) + 1, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now };
}

/** 그 층의 「층 사진」 기록. 이미 있으면 pin 은 null(새로 보낼 것 없음) */
export function floorPin(view: Pick<ProjectView, 'pins' | 'trash'>, sheet: { id: string; name: string }, now: number): { id: string; pin: WirePin | null } {
  const trashed = new Set((view.trash?.pins ?? []).map((p) => p.id));
  let n = 1;
  while (trashed.has(floorPinId(sheet.id, n))) n++;
  const id = floorPinId(sheet.id, n);
  if (view.pins.some((p) => p.id === id)) return { id, pin: null };
  const max = Math.max(0, ...view.pins.filter((p) => p.sheetId === sheet.id).map((p) => p.number));
  return { id, pin: { id, sheetId: sheet.id, number: max + 1, x: 0.5, y: 0.5, location: '', memo: '', place: defaultPlace(sheet.name), createdAt: now, updatedAt: now } };
}

// ── 다른 층으로 옮기기 ────────────────────────────────────
export interface FieldItems {
  sheets: WireSheet[];
  pins: WirePin[];
  photos: WirePhoto[];
  audios: WireAudio[];
}
export interface MovePlan extends FieldItems {
  /** 「지난번 지적」 기록에서 따라온 항목 — 기록을 떠나도 사진에 남게 직접 붙인다 */
  tags: { photoId: string; tag: string }[];
  /** 되돌리기용: 사진 id → 옮기기 전 기록 id */
  from: Map<string, string>;
  /** 이미 그 층에 있어 옮기지 않은 사진 수 */
  same: number;
}

/** 고른 사진을 그 층의 「층 사진」 기록으로. target 이 새 층이면 그 층 줄(newFloor)을 넘긴다 */
export function planMove(view: ProjectView, ids: ReadonlySet<string>, target: ViewSheet | WireSheet, now: number): MovePlan {
  const pinOf = new Map(view.pins.map((p) => [p.id, p]));
  const isNew = !view.sheets.some((s) => s.id === target.id);
  const bucket = floorPin(view, target, now);
  const plan: MovePlan = { sheets: [], pins: [], photos: [], audios: [], tags: [], from: new Map(), same: 0 };
  for (const p of view.photos) {
    if (!ids.has(p.id)) continue;
    const pin = pinOf.get(p.pinId);
    if (pin?.sheetId === target.id) {
      plan.same += 1;
      continue;
    }
    plan.photos.push(wirePhotoOf(p, { pinId: bucket.id, updatedAt: laterThan(now, p.updatedAt + HAND_MOVE_MS) }));
    plan.from.set(p.id, p.pinId);
    for (const t of pin?.prior?.tags ?? []) if (p.tags.includes(t) && isCurrentTag(t)) plan.tags.push({ photoId: p.id, tag: t });
  }
  if (plan.photos.length) {
    if (isNew) plan.sheets.push(target as WireSheet);
    if (bucket.pin) plan.pins.push(bucket.pin);
  }
  return plan;
}

/** 방금 옮긴 것을 원래 기록으로(원래 기록이 휴지통에 갔거나 그사이 또 옮겨진 사진은 빼고) */
export function planMoveBack(view: ProjectView, moved: Pick<MovePlan, 'from' | 'photos'>, now: number): FieldItems {
  const pins = new Set(view.pins.map((p) => p.id));
  const to = new Map(moved.photos.map((p) => [p.id, p.pinId]));
  const photos = view.photos
    .filter((p) => to.get(p.id) === p.pinId && pins.has(moved.from.get(p.id) ?? ''))
    .map((p) => wirePhotoOf(p, { pinId: moved.from.get(p.id)!, updatedAt: laterThan(now, p.updatedAt + HAND_MOVE_MS) }));
  return { sheets: [], pins: [], photos, audios: [] };
}

/**
 * 옮긴 뒤 다시 읽은 점검에서, 보낸 대로 되지 않은 사진 id(휴대폰이 그사이 고쳤거나 다른 PC 가 옮김).
 * 휴대폰 시계가 5분 넘게 빠르면 휴대폰이 다음에 올릴 때 되돌아간다(서버 규칙: 늦은 시각이 이김) — 화면이 다시 읽을 때마다 본다.
 */
export function notMoved(view: ProjectView, sent: Pick<FieldItems, 'photos'>): string[] {
  const at = new Map(view.photos.map((p) => [p.id, p.pinId]));
  return sent.photos.filter((p) => at.get(p.id) !== p.pinId).map((p) => p.id);
}
