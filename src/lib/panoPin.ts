/**
 * 360 자리(2026-12-30) — 360 카메라로 찍으려고 도면에 누른 자리. 화면·저장소를 모르는 작은 규칙만.
 *
 * 서버를 고치지 않으려고 핀으로 저장하고 id 앞 글자로 구분한다(「층 사진」 묶음 lib/floorPin.ts 와 같은 방식).
 * **하자 핀·보고서 사진과 섞이면 안 된다** → 화면마다 거르지 않고 들어오는 문에서 가른다:
 *   휴대폰은 hooks.ts useProjectData(splitPanos), 사무실은 sync/api.ts get(splitPanoView).
 * 서버로 보내기(uploader)와 파일로 보내기(pkg)는 저장소를 바로 읽으므로 360 자리도 함께 나간다.
 */
import type { ProjectView, ViewPhoto, WirePin } from '../shared/sync-model';
import type { Pin, ProjectData } from './types';

export const PANO_PIN = 'pano-';
export const isPano = (pin: { id: string }): boolean => pin.id.startsWith(PANO_PIN);
/** 360 원본 사진 id 앞 글자(뒤는 파일 내용으로) */
export const PANO_PHOTO = 'p360-';
const isPanoPhoto = (photo: { id: string }): boolean => photo.id.startsWith(PANO_PHOTO);
/** 360 에서 잘라 만든 보고서 사진 */
export const CUT_PHOTO = 'cut-';
export const isCut = (photo: { id: string }): boolean => photo.id.startsWith(CUT_PHOTO);

/** 화면에서 부르는 이름 */
export const panoName = (label: string | number): string => `360 자리 ${label}`;

/** 이 층의 다음 360 자리 번호(하자 핀과 따로 센다) */
export const nextPanoNumber = (panos: readonly Pick<Pin, 'sheetId' | 'number'>[], sheetId: string): number =>
  panos.reduce((m, p) => (p.sheetId === sheetId && p.number > m ? p.number : m), 0) + 1;

export function newPanoPin(id: string, sheet: { id: string; projectId: string }, panos: readonly Pin[], x: number, y: number, now: number): Pin {
  return { id: `${PANO_PIN}${id}`, projectId: sheet.projectId, sheetId: sheet.id, number: nextPanoNumber(panos, sheet.id), x, y, location: '', memo: '', createdAt: now, updatedAt: now };
}

// ── 누른 때 ──────────────────────────────────────────────
/** 다시 찍으려고 또 누른 때를 적는 이름(measures 칸 — 서버와 파일이 이미 아는 칸이라 그대로 지나간다) */
const AGAIN = '다시 누름';
/** 서버가 받는 잰 값 칸 수(30) 안에서 */
const AGAIN_MAX = 20;
export function pressAgain(pin: Pick<Pin, 'measures'>, now: number): Pick<Pin, 'measures'> {
  const all = pin.measures ?? [];
  return { measures: [...all.filter((m) => m.name === GONE), ...[...all.filter((m) => m.name === AGAIN), { name: AGAIN, value: String(now), unit: '' }].slice(-AGAIN_MAX)] };
}
/**
 * 지운 자리를 눌렀던 때 — 남은 자리 하나에 「누른 때~지운 때」로 적어 둔다.
 * 안 적으면 그사이 찍은 사진이 바로 앞에 누른 자리의 것으로 보여 엉뚱한 자리에 저절로 들어간다(2026-12-31).
 */
const GONE = '지운 자리';
const GONE_MAX = 10;
type Marks = NonNullable<Pin['measures']>;
const marksOf = (p: Pick<Pin, 'measures'>): Marks => (p.measures ?? []).filter((m) => m.name === GONE);
const goneAt = (at: number, now: number) => ({ name: GONE, value: `${at}~${now}`, unit: '' });
const addMarks = (keep: Pick<Pin, 'measures'>, add: Marks): Pick<Pin, 'measures'> => ({
  measures: [...(keep.measures ?? []).filter((m) => m.name !== GONE), ...[...marksOf(keep), ...add].slice(-GONE_MAX)],
});
export const noteGone = (keep: Pick<Pin, 'measures'>, gone: Pick<Pin, 'createdAt' | 'measures'>, now: number): Pick<Pin, 'measures'> =>
  addMarks(keep, [...marksOf(gone), ...pressTimes(gone).map((at) => goneAt(at, now))]);
/**
 * 층을 지워 자리가 한꺼번에 없어질 때, 남은 자리마다 적을 것. 한 자리에 적는 수에 끝이 있다 →
 * 잇달아 누른 자리들은 가장 이른 때 하나로 묶고(사이에 남은 자리를 누른 적이 없으면 뜻이 같다), 남은 자리에 나눠 적는다.
 */
export function shareGone<T extends Pick<Pin, 'id' | 'createdAt' | 'measures'>>(rest: readonly T[], gone: readonly T[], now: number): { id: string; note(p: Pick<Pin, 'measures'>): Pick<Pin, 'measures'> }[] {
  const kept = rest.flatMap(pressTimes);
  const from: number[] = [];
  for (const at of gone.flatMap(pressTimes).sort((a, b) => a - b)) {
    const last = from.at(-1);
    if (last === undefined || kept.some((k) => k > last && k <= at)) from.push(at);
  }
  const marks = [...gone.flatMap(marksOf), ...from.map((at) => goneAt(at, now))];
  return rest
    .map((r, i) => ({ id: r.id, mine: marks.filter((_, n) => n % rest.length === i) }))
    .filter((x) => x.mine.length)
    .map(({ id, mine }) => ({ id, note: (p) => addMarks(p, mine) }));
}
/** 지운 자리들을 눌러 둔 동안(이 사이에 찍은 사진은 임자가 없다) */
export function goneTimes(pins: readonly Pick<WirePin, 'measures'>[]): { from: number; to: number }[] {
  return pins.flatMap((p) => (p.measures ?? []).filter((m) => m.name === GONE).map((m) => m.value.split('~').map(Number)).flatMap(([from, to]) => (from > 0 && to > from ? [{ from, to }] : [])));
}
/** 이 자리를 누른 때 모두(이른 것부터) */
export function pressTimes(pin: Pick<WirePin, 'createdAt' | 'measures'>): number[] {
  const again = (pin.measures ?? []).filter((m) => m.name === AGAIN).map((m) => Number(m.value));
  return [pin.createdAt, ...again.filter((t) => Number.isFinite(t) && t > 0)].sort((a, b) => a - b);
}

// ── 들어오는 문에서 가르기 ────────────────────────────────
/** 휴대폰: pins 에는 하자 핀·층 사진만, 360 자리는 panos 로 */
export function splitPanos(d: ProjectData): ProjectData {
  return { ...d, pins: d.pins.filter((p) => !isPano(p)), panos: d.pins.filter(isPano) };
}

/** 사무실: pins·photos·사진 수에는 360 이 없고, panos 에만 있다. 서버가 준 점검 하나마다 꼭 한 번 거친다 */
export function splitPanoView(view: ProjectView): ProjectView {
  // 점검이 하나도 없는 답·예전 서버 답에도 멈추지 않게
  const pins = Array.isArray(view?.pins) ? view.pins : [];
  const list = Array.isArray(view?.photos) ? view.photos : [];
  if (!pins.some(isPano) && !list.some(isPanoPhoto)) return view && { ...view, panos: { pins: [], photos: [] } };
  const at = new Set(pins.filter(isPano).map((p) => p.id));
  // 옛 화면은 360 원본도 보통 사진으로 보여 다른 층으로 옮길 수 있었다 → 자리를 잃어도 보고서 사진이 되지 않게(「360 사진 넣기」에서 다시 넣는다)
  const is360 = (p: ViewPhoto) => at.has(p.pinId) || isPanoPhoto(p);
  const photos = list.filter(is360);
  return {
    ...view,
    pins: pins.filter((p) => !isPano(p)),
    photos: list.filter((p) => !is360(p)),
    panos: { pins: pins.filter(isPano), photos },
    counts: view.counts && { ...view.counts, photos: view.counts.photos - photos.length, photosUp: view.counts.photosUp - photos.filter((p) => p.uploaded).length },
  };
}

// ── 사무실에서 보여 줄 목록 ───────────────────────────────
export interface PanoSpot {
  pin: WirePin;
  sheet: { id: string; name: string } | undefined;
  /** 「4」. 두 휴대폰이 같은 층에서 같은 번호를 썼으면 뒤엣것은 「4-2」 */
  label: string;
  /** 「4층 360 자리 4」 */
  title: string;
  photos: ViewPhoto[];
}
/** 층 순서, 그 안에서 번호 순서대로 */
export function panoSpots(view: Pick<ProjectView, 'sheets' | 'panos'>): PanoSpot[] {
  const order = new Map(view.sheets.map((s, i) => [s.id, i]));
  const sheetOf = new Map(view.sheets.map((s) => [s.id, s]));
  const photos = view.panos?.photos ?? [];
  const seen = new Map<string, number>();
  const at = (p: WirePin) => order.get(p.sheetId) ?? Number.MAX_SAFE_INTEGER;
  return [...(view.panos?.pins ?? [])]
    .sort((a, b) => at(a) - at(b) || a.number - b.number || a.createdAt - b.createdAt)
    .map((pin): PanoSpot => {
      const key = `${pin.sheetId}|${pin.number}`;
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      const label = n === 1 ? String(pin.number) : `${pin.number}-${n}`;
      const sheet = sheetOf.get(pin.sheetId);
      return { pin, sheet, label, title: `${sheet?.name || '층 이름 모름'} ${panoName(label)}`, photos: photos.filter((p) => p.pinId === pin.id).sort((a, b) => a.takenAt - b.takenAt || a.createdAt - b.createdAt) };
    });
}
