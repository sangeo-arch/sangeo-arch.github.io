/**
 * 휴대폰 카메라 사진 넣기(사무실 PC, 2026-12-15) — 앱 없이 찍은 사진을 찍은 시각으로 묶고, 묶음마다 고른 층에 넣는다.
 * - 원본 그대로 올린다(다시 압축하지 않음). 화면용 작은 그림만 따로 만든다.
 * - 사진 번호(id)를 파일 내용으로 정한다 → 같은 사진을 다시 골라도 두 벌이 되지 않고, 창이 닫혀도 이어진다.
 * - 앱은 사진이 어느 층인지 모른다. 묶음마다 사람이 고른다.
 */
import { MAX_BYTES, baseMime, type ProjectView, type ViewSheet, type WirePhoto, type WireProject, type WireSheet } from '../shared/sync-model';
import { floorPin, type FieldItems } from './officePhotos';
import { fkey, sendItems, uploadFiles, type OfficeClient, type UploadFile } from './officeUpload';
import { AuthError } from './sync/http';

const EXT_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif' };
/** 고른 파일의 사진 형식. 사진이 아니면 null(동영상 등). 윈도우는 HEIC 형식을 모를 때가 있어 이름으로도 본다 */
export function photoMime(f: { type: string; name: string }): string | null {
  const t = baseMime(f.type);
  if (Object.values(EXT_MIME).includes(t)) return t;
  if (t === 'image/jpg') return 'image/jpeg';
  if (t && t !== 'application/octet-stream') return null;
  return EXT_MIME[(f.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase()] ?? null;
}
/** 크롬이 화면에 못 보여 주는 형식(아이폰 HEIC) */
export const isHeic = (mime: string): boolean => /hei[cf]$/.test(mime);

/** 파일 내용으로 정한 사진 번호 — 같은 사진이면 어느 점검·어느 PC 에서도 같다 */
export const importPhotoId = (sha256: string): string => `pc-${sha256.slice(0, 40)}`;

/**
 * 파일 이름에 적힌 찍은 시각: 「20261214_143025.jpg」「IMG_20261214_143025.jpg」(안드로이드 카메라).
 * 카카오톡 이름의 시각은 받은 때이고 픽셀(PXL_)은 세계 표준시라 쓰지 않는다.
 */
export function takenAtFromName(name: string): number | null {
  const m = name.match(/^(?:IMG_|P_|DSC_)?(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?!\d{4,})/i);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate() || h > 23 || mi > 59 || s > 59) return null;
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

export interface PickedPhoto {
  /** 화면에서 쓰는 이름표(고른 순서) */
  key: string;
  file: Blob;
  name: string;
  mime: string;
  /** 찍은 시각. 못 읽으면 null(파일 시각은 「내려받은 때」일 수 있어 쓰지 않는다) */
  takenAt: number | null;
}
export interface PhotoBundle {
  id: string;
  photos: PickedPhoto[];
  /** 고른 층 id. 빈 글자면 아직 */
  floor: string;
}

/** 이만큼 쉬면 다른 묶음으로(층을 옮겨 간 것으로 봄) */
export const BUNDLE_GAP_MS = 2 * 60_000;

/** 찍은 순서로 늘어놓고 쉰 자리에서 나눈다. 시각을 못 읽은 사진은 이름 순서로 맨 뒤 한 묶음 */
export function bundlePhotos(list: readonly PickedPhoto[], gapMs = BUNDLE_GAP_MS): PhotoBundle[] {
  const byName = (a: PickedPhoto, b: PickedPhoto) => a.name.localeCompare(b.name, 'ko', { numeric: true });
  const timed = list.filter((p) => p.takenAt !== null).sort((a, b) => a.takenAt! - b.takenAt! || byName(a, b));
  const untimed = list.filter((p) => p.takenAt === null).sort(byName);
  const out: PickedPhoto[][] = [];
  for (const p of timed) {
    const last = out.at(-1);
    if (last && p.takenAt! - last.at(-1)!.takenAt! <= gapMs) last.push(p);
    else out.push([p]);
  }
  if (untimed.length) out.push(untimed);
  return out.map((photos) => ({ id: photos[0].key, photos, floor: '' }));
}

/** 이 사진부터 새 묶음으로(뒤쪽은 층을 다시 고르게 비워 둔다) */
export function splitBundle(list: readonly PhotoBundle[], bundleId: string, firstKey: string): PhotoBundle[] {
  return list.flatMap((b) => {
    const i = b.id === bundleId ? b.photos.findIndex((p) => p.key === firstKey) : -1;
    return i > 0 ? [{ ...b, photos: b.photos.slice(0, i) }, { id: b.photos[i].key, photos: b.photos.slice(i), floor: '' }] : [b];
  });
}
/** 바로 위 묶음과 합치기(층은 위 묶음 것, 없으면 아래 것) */
export function joinBundle(list: readonly PhotoBundle[], bundleId: string): PhotoBundle[] {
  const i = list.findIndex((b) => b.id === bundleId);
  if (i < 1) return [...list];
  const a = list[i - 1];
  const b = list[i];
  return [...list.slice(0, i - 1), { ...a, photos: [...a.photos, ...b.photos], floor: a.floor || b.floor }, ...list.slice(i + 1)];
}
/** 한 장 빼기(넣지 않기). 비면 묶음도 없앤다 */
export function dropPhoto(list: readonly PhotoBundle[], key: string): PhotoBundle[] {
  return list
    .map((b) => {
      const photos = b.photos.filter((p) => p.key !== key);
      return photos.length === b.photos.length ? b : { ...b, id: photos[0]?.key ?? b.id, photos };
    })
    .filter((b) => b.photos.length > 0);
}

export interface ImportDeps {
  client: OfficeClient;
  sha256(b: Blob): Promise<string>;
  /** 작은 그림. 못 만들면 null(HEIC 등 — 원본만 올린다) */
  thumb(p: PickedPhoto): Promise<Blob | null>;
  now(): number;
}
export interface ImportResult {
  /** 새로 넣은 사진 */
  added: number;
  /** 이미 들어 있어 넣지 않은 사진(층 이름과 함께) */
  already: { name: string; floor: string }[];
  /** 휴지통에 있어 넣지 않은 사진 */
  inTrash: string[];
  /** 올리지 못한 사진 — 같은 사진을 다시 골라 넣으면 이어진다 */
  failed: PickedPhoto[];
}

/** 한 번에 이만큼씩 올리고 기록을 만든다(창이 닫혀도 여기까지는 들어가 있게) */
const CHUNK = 20;
/** 앱으로 이미 올린 같은 사진인지: 크기와 찍은 시각(초)이 모두 같으면 같은 사진으로 본다 */
const twinKey = (size: number, takenAt: number) => `${size}|${Math.floor(takenAt / 1000)}`;

export async function importPhotos(
  pid: string,
  project: WireProject,
  view: ProjectView,
  bundles: readonly { photos: readonly PickedPhoto[]; floor: ViewSheet | WireSheet }[],
  deps: ImportDeps,
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const res: ImportResult = { added: 0, already: [], inTrash: [], failed: [] };
  const floorOfPin = new Map(view.pins.map((p) => [p.id, view.sheets.find((s) => s.id === p.sheetId)?.name ?? '']));
  // 기록만 있고 원본이 안 올라온 사진은 「이미 있음」이 아니다(그 휴대폰이 고장 나면 이 사진이 하나뿐일 수 있다)
  const safe = view.photos.filter((p) => p.uploaded);
  const have = new Map(safe.map((p) => [p.id, floorOfPin.get(p.pinId) ?? '']));
  const twins = new Map(safe.filter((p) => p.takenAt > 0).map((p) => [twinKey(p.size, p.takenAt), floorOfPin.get(p.pinId) ?? '']));
  const trashed = new Set((view.trash?.photos ?? []).map((p) => p.id));
  const total = bundles.reduce((n, b) => n + b.photos.length, 0);
  let done = 0;
  let order = 0;
  const step = () => onProgress?.(++done, total);
  const startedAt = deps.now();
  // 이번에 새로 만든 층·「층 사진」 기록(다음 묶음이 같은 층이면 다시 만들지 않게)
  const known = { pins: [...view.pins], trash: view.trash };
  const sheets = new Set(view.sheets.map((s) => s.id));

  for (const b of bundles) {
    for (let i = 0; i < b.photos.length; i += CHUNK) {
      const ready: { p: PickedPhoto; id: string; seq: number }[] = [];
      const files: UploadFile[] = [];
      for (const p of b.photos.slice(i, i + CHUNK)) {
        order += 1;
        if (p.file.size === 0 || p.file.size > MAX_BYTES.photo) {
          res.failed.push(p);
          step();
          continue;
        }
        let sha: string;
        try {
          sha = await deps.sha256(p.file);
        } catch {
          res.failed.push(p);
          step();
          continue;
        }
        const id = importPhotoId(sha);
        const at = have.get(id) ?? (p.takenAt !== null ? twins.get(twinKey(p.file.size, p.takenAt)) : undefined);
        if (at !== undefined) {
          res.already.push({ name: p.name, floor: at });
          step();
          continue;
        }
        if (trashed.has(id)) {
          res.inTrash.push(p.name);
          step();
          continue;
        }
        have.set(id, b.floor.name);
        files.push({ kind: 'photo', id, blob: p.file, mime: p.mime, sha256: sha });
        const t = await deps.thumb(p).catch(() => null);
        if (t && t.size > 0 && t.size !== p.file.size) files.push({ kind: 'thumb', id, blob: t, mime: t.type || 'image/jpeg', sha256: await deps.sha256(t) });
        ready.push({ p, id, seq: order });
      }
      if (!ready.length) continue;
      try {
        const ok = await uploadFiles(pid, project, files, deps.client);
        const good = ready.filter((r) => ok.has(fkey({ kind: 'photo', id: r.id })));
        for (const r of ready) if (!good.includes(r)) res.failed.push(r.p);
        if (good.length) {
          const bucket = floorPin(known, b.floor, deps.now());
          const items: FieldItems = {
            sheets: sheets.has(b.floor.id) ? [] : [b.floor as WireSheet],
            pins: bucket.pin ? [bucket.pin] : [],
            photos: good.map(
              ({ p, id, seq }): WirePhoto => ({
                id,
                pinId: bucket.id,
                mime: p.mime,
                origName: p.name,
                size: p.file.size,
                // 0 = 찍은 시각 모름(내려받은 때를 찍은 때로 적지 않는다). 순서는 만든 시각으로 지킨다
                takenAt: p.takenAt ?? 0,
                createdAt: startedAt - total + seq,
                updatedAt: deps.now(),
              }),
            ),
            audios: [],
          };
          await sendItems(pid, project, items, deps.client);
          sheets.add(b.floor.id);
          if (bucket.pin) known.pins.push(bucket.pin);
          res.added += good.length;
        }
      } catch (e) {
        // 로그인이 풀리면 멈추고, 그 밖에는 이 묶음만 못 넣은 것으로 적고 계속한다
        if (e instanceof AuthError) throw e;
        for (const r of ready) if (!res.failed.includes(r.p)) res.failed.push(r.p);
      }
      for (let k = 0; k < ready.length; k++) step();
    }
  }
  return res;
}
