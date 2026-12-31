/**
 * 나뉜 점검 합치기(사무실 PC, 2026-12-15) — 「다른 점검에서 사진 가져오기」.
 * 옛 점검의 사진·기록·녹음을 남길 점검으로 **복사**한다(옛 점검은 건드리지 않음).
 * - 사진·녹음·핀 번호(id)를 그대로 쓴다 → 다시 해도 두 벌이 되지 않는다.
 * - 다시 하면 이어진다: 그사이 휴대폰에서 고친 글과 새로 올라온 사진을 채우고, 층이나 「핀 자리」를 바꿔 골랐으면 앞서 가져온 것도 옮긴다.
 *   「앞서 가져온 것」인지는 **사진마다** 본다(층으로 짐작하지 않음). 사람이 「다른 층으로 옮기기」로 보낸 사진은 그대로 둔다.
 * - 사무실에서는 기록의 글·핀 자리를 고칠 수 없으므로 가져온 기록의 글은 늘 옛 점검(찍은 휴대폰)의 것이 맞다.
 * - 항목(세움터)은 사진을 처음 가져올 때만 붙인다. 그 뒤에는 남길 점검에서 고친 것이 맞다.
 * - 옛 점검을 휴지통으로 보내는 것은 leftBehind 가 깨끗할 때(isClean)만 화면에서 여쭌다.
 */
import { byTaken, isCurrentTag, type FileKind, type ProjectView, type ViewPhoto, type ViewSheet, type WireAudio, type WirePhoto, type WirePin, type WireProject, type WireSheet } from '../shared/sync-model';
import { resolveNumberConflicts } from './numbering';
import { FLOOR_PIN, HAND_MOVE_MS, findFloor, floorPin, hasText, isUnplaced, laterThan, wireAudioOf, wirePhotoOf, wireProjectOf, withLost, type FieldItems } from './officePhotos';
import { defaultPlace } from './record';
import { downloadFiles, fkey, sendHides, sendItems, sendTags, uploadFiles, type HideOp, type OfficeClient, type TagOp, type UploadFile, type WantFile } from './officeUpload';

/** 도면이 달라 자리만 뺀 기록의 id — 옛 핀 id 로 정해져 있어 다시 가져와도 하나 */
const loosePinId = (pinId: string): string => `${FLOOR_PIN}${pinId.slice(-54)}`;
/** 옛 기록이 남길 점검에서 가질 수 있는 id 둘(자리 그대로 · 자리만 뺀 것) */
const idsOf = (pinId: string): string[] => [pinId, loosePinId(pinId)];

/** 위치 낱말을 사람이 골랐는가(층 이름에서 저절로 들어간 낱말이 아님). 보고서 문구 「(위치: 계단실)」에 나온다 */
const pickedPlace = (p: WirePin, floorName: string): boolean => !!p.place?.trim() && p.place.trim() !== defaultPlace(floorName);
/** 합칠 때 지켜야 할 글이 있는 기록인가 */
const hasNote = (p: WirePin, floorName: string): boolean => hasText(p) || pickedPlace(p, floorName);
/** 층이 바뀌면 저절로 들어간 위치 낱말도 새 층의 것으로 */
const placeOn = (p: WirePin, was: string, to: string): string => (pickedPlace(p, was) ? p.place! : defaultPlace(to));
/** 기록의 글이 같은지 견주는 열쇠 */
const textKey = (p: WirePin): string => JSON.stringify([p.location, p.memo, p.parts ?? [], p.place ?? '', p.method ?? '', p.reason ?? '', p.measures ?? [], p.prior ?? null]);
/** 옛 기록 a 가 가져온 기록 b 에 빠짐없이 들어 있는가(자리를 뺀 기록은 글만 본다) */
const carried = (a: WirePin, aFloor: string, b: WirePin, bFloor: string): boolean =>
  (!hasNote(a, aFloor) || textKey({ ...a, place: placeOn(a, aFloor, bFloor) }) === textKey(b)) && (isUnplaced(b) || (a.x === b.x && a.y === b.y));
/**
 * 남길 점검의 사진 have 가 합치기가 넣어 둔 그대로인가. a = 옛 점검의 같은 사진.
 * 그 기록(핀)에 붙어 있거나, 「층 사진」에 있으면서 고친 시각이 옛 점검과 거의 같으면 그대로. 사람이 옮기면 시각이 HAND_MOVE_MS 넘게 늦어진다.
 */
const asMerged = (have: ViewPhoto, a: ViewPhoto, pin: WirePin | undefined): boolean =>
  !!pin && (idsOf(a.pinId).includes(pin.id) || (isUnplaced(pin) && !hasText(pin) && have.updatedAt < a.updatedAt + HAND_MOVE_MS));
const floorNames = (v: ProjectView): Map<string, string> => new Map(v.sheets.map((s) => [s.id, s.name]));

export interface FloorChoice {
  /** 남길 점검의 층. null = 이 층은 가져오지 않음 */
  to: ViewSheet | WireSheet | null;
  /** 두 도면이 같아 핀 자리를 그대로 쓴다. 아니면 사진·글만 그 층으로 */
  keepPins: boolean;
}
export interface FloorSource {
  sheet: ViewSheet;
  photos: number;
  /** 아직 휴대폰에만 있는 사진 수 */
  notUploaded: number;
  audios: number;
  /** 도면 위 핀(빈 핀 빼고) */
  pins: WirePin[];
}
/** 가져올 것이 있는 층만 */
export function mergeSources(raw: ProjectView): FloorSource[] {
  const from = withLost(raw);
  return from.sheets
    .map((sheet) => {
      const pins = from.pins.filter((p) => p.sheetId === sheet.id);
      const ids = new Set(pins.map((p) => p.id));
      const photos = from.photos.filter((p) => ids.has(p.pinId));
      const audios = from.audios.filter((a) => ids.has(a.pinId));
      const used = new Set([...photos.map((p) => p.pinId), ...audios.map((a) => a.pinId)]);
      return {
        sheet,
        photos: photos.length,
        notUploaded: photos.filter((p) => !p.uploaded).length,
        audios: audios.length,
        pins: pins.filter((p) => !isUnplaced(p) && (used.has(p.id) || hasText(p))),
        any: pins.some((p) => used.has(p.id) || hasText(p)),
      };
    })
    .filter((s) => s.any)
    .map(({ any: _any, ...s }) => s);
}
/** 이름이 같은 층을 먼저 골라 둔다(빈칸 차이는 같은 것으로) */
export const guessFloor = (sheet: ViewSheet, into: ProjectView): ViewSheet | null => findFloor(into.sheets, sheet.name) ?? null;

/** 앞서 가져온 적이 있는 층이면 그때 넣은 층과 핀 자리 — 다시 가져올 때 같은 곳으로 이어지게. 처음이면 null */
export function earlierChoice(raw: ProjectView, into: ProjectView, sheetId: string): { sheetId: string; keepPins: boolean } | null {
  const from = withLost(raw);
  const at = new Map(into.pins.map((p) => [p.id, p]));
  const photoAt = new Map(into.photos.map((p) => [p.id, p]));
  const audioAt = new Map(into.audios.map((a) => [a.id, a]));
  /** 층마다: 가져온 수, 그중 핀 자리를 그대로 쓴 수·뺀 수 */
  const votes = new Map<string, { n: number; kept: number; loose: number }>();
  for (const pin of from.pins.filter((p) => p.sheetId === sheetId)) {
    // 사진·녹음이 들어간 자리로 본다(사람이 손으로 옮긴 사진은 빼고). 글만 있는 기록은 가장 나중에 쓴 것
    const spots = [
      ...from.photos.filter((p) => p.pinId === pin.id).flatMap((p) => {
        const have = photoAt.get(p.id);
        return have && asMerged(have, p, at.get(have.pinId)) ? [at.get(have.pinId)!] : [];
      }),
      ...from.audios.filter((a) => a.pinId === pin.id).flatMap((a) => at.get(audioAt.get(a.id)?.pinId ?? '') ?? []),
    ];
    if (!spots.length) {
      const last = idsOf(pin.id).flatMap((id) => at.get(id) ?? []).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (last) spots.push(last);
    }
    for (const b of spots) {
      const v = votes.get(b.sheetId) ?? { n: 0, kept: 0, loose: 0 };
      v.n += 1;
      if (!isUnplaced(pin)) v[b.id === pin.id ? 'kept' : 'loose'] += 1;
      votes.set(b.sheetId, v);
    }
  }
  const top = [...votes].sort((a, b) => b[1].n - a[1].n)[0];
  return top ? { sheetId: top[0], keepPins: top[1].kept > top[1].loose } : null;
}

export interface MergePlan extends FieldItems {
  files: WantFile[];
  /** 처음 가져오는 사진마다 붙이고 뺄 항목(옛 점검과 같아지게) */
  tags: { add: TagOp[]; remove: TagOp[] };
  /** 앞서 가져온 사진·녹음 중 자리를 바꿀 것(층·핀 자리를 바꿔 골랐거나 글이 새로 생긴 기록) */
  moves: { photos: WirePhoto[]; audios: WireAudio[] };
  /** 자리가 바뀌어 빈 기록을 휴지통으로, 다시 쓰는 기록을 되살림 */
  hides: HideOp[];
  /** 이미 남길 점검에 있는 사진 */
  already: number;
  /** 그중 사람이 다른 층으로 옮겨 두어 그대로 둔 사진 */
  stayed: number;
  /** 남길 점검의 휴지통에 있어 가져오지 않은 사진 */
  inTrash: number;
  /** 아직 휴대폰에서 안 올라와 가져올 수 없는 사진·녹음 */
  notUploaded: number;
  /** 「가져오지 않음」으로 둔 층의 사진 */
  skipped: number;
}

export function planMerge(rawFrom: ProjectView, into: ProjectView, choices: ReadonlyMap<string, FloorChoice>, now: number): MergePlan {
  const from = withLost(rawFrom);
  const plan: MergePlan = { sheets: [], pins: [], photos: [], audios: [], files: [], tags: { add: [], remove: [] }, moves: { photos: [], audios: [] }, hides: [], already: 0, stayed: 0, inTrash: 0, notUploaded: 0, skipped: 0 };
  const at = new Map(into.pins.map((p) => [p.id, p]));
  const photoAt = new Map(into.photos.map((p) => [p.id, p]));
  const audioAt = new Map(into.audios.map((a) => [a.id, a]));
  const trashPhoto = new Set((into.trash?.photos ?? []).map((p) => p.id));
  const trashPin = new Map((into.trash?.pins ?? []).map((p) => [p.id, p]));
  const nameA = floorNames(from);
  const nameB = floorNames(into);
  const known = { pins: [...into.pins], trash: into.trash };
  /** 그 층에 새로 들어가는 기록(번호가 겹치면 뒤로) · 같은 층에서 글만 바뀌는 기록(번호 그대로) */
  const incoming: WirePin[] = [];
  const updates: WirePin[] = [];

  for (const pin of from.pins) {
    const photos = from.photos.filter((p) => p.pinId === pin.id).sort(byTaken);
    const audios = from.audios.filter((a) => a.pinId === pin.id);
    if (!photos.length && !audios.length && !hasText(pin)) continue;
    const c = choices.get(pin.sheetId);
    if (!c?.to) {
      plan.skipped += photos.length;
      continue;
    }
    const to = c.to;
    const oldName = nameA.get(pin.sheetId) ?? '';
    const noted = hasNote(pin, oldName);
    /** 앞서 가져온 이 기록(자리 그대로·자리 뺀 것 중 있는 것) */
    const mine = idsOf(pin.id).filter((id) => at.has(id));
    const kept = mine.map((id) => at.get(id)!).find((b) => hasNote(b, nameB.get(b.sheetId) ?? ''));
    const placed = c.keepPins && !isUnplaced(pin);
    const merged = (p: ViewPhoto): boolean => {
      const have = photoAt.get(p.id);
      return !!have && asMerged(have, p, at.get(have.pinId));
    };
    const gone = idsOf(pin.id).flatMap((id) => trashPin.get(id) ?? []);
    if (gone.some((b) => b.photos > 0) || (gone.length && !mine.length && !photos.some(merged) && !audios.some((a) => audioAt.has(a.id)))) {
      // 사람이 남길 점검에서 지운 기록 — 되살리지 않는다. (「핀 자리」를 바꿔 고르며 합치기가 비워 둔 기록은 사진·녹음이 다른 자리에 보인다)
      plan.inTrash += photos.filter((p) => !photoAt.has(p.id)).length;
      plan.already += photos.filter((p) => photoAt.has(p.id)).length;
      continue;
    }

    // 핀을 그대로 / 글이 있으면 자리만 뺀 기록 / 글도 없으면 그 층의 「층 사진」에
    let target: string;
    let useTarget = () => {};
    if (placed || noted || kept) {
      target = placed || isUnplaced(pin) ? pin.id : loosePinId(pin.id);
      const cur = at.get(target);
      const old = trashPin.get(target);
      // 합치기가 비워 둔 기록이면 되살려 다시 쓴다
      if (!cur && old) plan.hides.push({ kind: 'pin', id: target, hidden: false });
      const base = cur ?? old;
      // 옛 점검에 글이 있으면 그 글, 지워졌으면 앞서 가져온 글을 남긴다
      const own = noted || !kept;
      const text = own ? pin : kept;
      const next: WirePin = {
        ...text,
        id: target,
        sheetId: to.id,
        place: placeOn(text, own ? oldName : (nameB.get(text.sheetId) ?? ''), to.name),
        number: base && base.sheetId === to.id ? base.number : pin.number,
        x: target === pin.id ? pin.x : 0.5,
        y: target === pin.id ? pin.y : 0.5,
        createdAt: pin.createdAt,
        updatedAt: base ? laterThan(now, base.updatedAt) : pin.updatedAt,
      };
      if (cur && cur.sheetId === to.id) {
        if (!carried(next, to.name, cur, to.name)) updates.push(next);
      } else {
        incoming.push(next);
        known.pins.push(next);
      }
    } else {
      const b = floorPin(known, to, now);
      target = b.id;
      // 「층 사진」 기록은 실제로 담을 것이 있을 때만 만든다
      useTarget = () => {
        if (!b.pin || known.pins.some((p) => p.id === b.id)) return;
        incoming.push(b.pin);
        known.pins.push(b.pin);
      };
    }
    const priorTags = (noted || !kept ? pin : kept).prior?.tags ?? [];

    for (const p of photos) {
      const have = photoAt.get(p.id);
      if (have) {
        plan.already += 1;
        if (have.pinId === target) continue;
        if (merged(p)) {
          useTarget();
          plan.moves.photos.push(wirePhotoOf(have, { pinId: target, updatedAt: have.updatedAt + 1 }));
        } else if (at.get(have.pinId)?.sheetId !== to.id) plan.stayed += 1;
      } else if (trashPhoto.has(p.id)) plan.inTrash += 1;
      else if (!p.uploaded) plan.notUploaded += 1;
      else {
        useTarget();
        plan.photos.push(wirePhotoOf(p, { pinId: target }));
        plan.files.push({ kind: 'photo', id: p.id, size: p.size });
        if (p.thumb) plan.files.push({ kind: 'thumb', id: p.id });
        for (const tag of p.tags) if (isCurrentTag(tag)) plan.tags.add.push({ photoId: p.id, tag });
        // 옛 점검에서 이 사진만 뺀 「따라온 항목」은 여기서도 뺀다
        for (const tag of priorTags) if (!p.tags.includes(tag)) plan.tags.remove.push({ photoId: p.id, tag });
      }
    }
    for (const a of audios) {
      const have = audioAt.get(a.id);
      if (have) {
        // 녹음은 화면에서 옮길 수 없으니 앞서 가져온 것은 늘 따라간다
        if (have.pinId !== target) {
          useTarget();
          // 만든 시각이 늦은 쪽이 이긴다 → 1/1000초만 늦춰 자리를 바꾼다(이 점검에 이 녹음을 보내는 휴대폰은 없다)
          plan.moves.audios.push(wireAudioOf(have, { pinId: target, createdAt: have.createdAt + 1 }));
        }
      } else if (!a.uploaded) plan.notUploaded += 1;
      else {
        useTarget();
        plan.audios.push(wireAudioOf(a, { pinId: target }));
        plan.files.push({ kind: 'audio', id: a.id });
      }
    }
    // 자리가 바뀌어 빈 기록은 휴지통으로(같은 글이 두 번 보이지 않게). 남은 것이 하나라도 있으면 그대로 둔다
    const leaving = new Set([...plan.moves.photos, ...plan.moves.audios].map((x) => x.id));
    for (const id of mine)
      if (id !== target && [...into.photos, ...into.audios, ...(into.trash?.photos ?? [])].every((x) => x.pinId !== id || leaving.has(x.id))) plan.hides.push({ kind: 'pin', id, hidden: true });
    if (!into.sheets.some((s) => s.id === to.id) && !plan.sheets.some((s) => s.id === to.id)) plan.sheets.push(to as WireSheet);
  }
  plan.pins = [...updates, ...resolveNumberConflicts(into.pins, incoming).pins];
  return plan;
}

export interface MergeResult {
  copied: number;
  /** 받거나 올리지 못한 사진·녹음 수 — 다시 누르면 이어진다 */
  failed: number;
}
const CHUNK = 20;

/** 받아서 올리고 기록을 만든다. 20장씩 끝까지 마치며 간다(끊겨도 여기까지는 들어가 있게) */
export async function runMerge(
  fromPid: string,
  into: ProjectView,
  plan: MergePlan,
  client: OfficeClient,
  sha256: (b: Blob) => Promise<string>,
  onProgress?: (done: number, total: number) => void,
): Promise<MergeResult> {
  const project: WireProject = wireProjectOf(into.project!);
  const pid = project.id;
  const res: MergeResult = { copied: 0, failed: 0 };
  type Job = { kind: 'photo' | 'audio'; id: string; mime: string };
  const jobs: Job[] = [...plan.photos.map((p): Job => ({ kind: 'photo', id: p.id, mime: p.mime })), ...plan.audios.map((a): Job => ({ kind: 'audio', id: a.id, mime: a.mime }))];
  const photoOf = new Map(plan.photos.map((p) => [p.id, p]));
  const audioOf = new Map(plan.audios.map((a) => [a.id, a]));
  const thumbs = new Set(plan.files.filter((f) => f.kind === 'thumb').map((f) => f.id));
  // 층·기록(글)은 사진이 하나도 없어도 먼저 넣는다. 자리를 바꾼 것은 새 자리로 다 옮긴 뒤에만 빈 기록을 치운다
  await sendHides(pid, plan.hides.filter((h) => !h.hidden), client);
  const first: FieldItems = { sheets: plan.sheets, pins: plan.pins, photos: plan.moves.photos, audios: plan.moves.audios };
  if (Object.values(first).some((x) => x.length)) await sendItems(pid, project, first, client);
  await sendHides(pid, plan.hides.filter((h) => h.hidden), client);
  // 항목은 사진 기록보다 먼저 붙인다 — 중간에 끊겨도 「사진은 왔는데 항목이 빠진」 사진이 생기지 않게
  const tagsOf = (ids: (id: string) => boolean) => ({ add: plan.tags.add.filter((t) => ids(t.photoId)), remove: plan.tags.remove.filter((t) => ids(t.photoId)) });
  let done = 0;
  for (let i = 0; i < jobs.length; i += CHUNK) {
    const part = jobs.slice(i, i + CHUNK);
    const want: WantFile[] = part.flatMap((j): WantFile[] => [
      { kind: j.kind, id: j.id, size: j.kind === 'photo' ? photoOf.get(j.id)!.size : undefined },
      ...(j.kind === 'photo' && thumbs.has(j.id) ? [{ kind: 'thumb' as FileKind, id: j.id }] : []),
    ]);
    const got = await downloadFiles(fromPid, want, client);
    const files: UploadFile[] = [];
    for (const w of want) {
      const blob = got.blobs.get(fkey(w));
      const mime = w.kind === 'thumb' ? 'image/jpeg' : part.find((j) => j.kind === w.kind && j.id === w.id)!.mime;
      if (blob) files.push({ kind: w.kind, id: w.id, blob, mime, sha256: await sha256(blob) });
    }
    const ok = files.length ? await uploadFiles(pid, project, files, client) : new Set<string>();
    const photos: WirePhoto[] = [];
    const audios: WireAudio[] = [];
    for (const j of part) {
      if (!ok.has(fkey(j))) res.failed += 1;
      else if (j.kind === 'photo') photos.push(photoOf.get(j.id)!);
      else audios.push(audioOf.get(j.id)!);
    }
    if (photos.length) {
      const ids = new Set(photos.map((p) => p.id));
      await sendTags(pid, tagsOf((id) => ids.has(id)), client);
    }
    if (photos.length || audios.length) await sendItems(pid, project, { sheets: [], pins: [], photos, audios }, client);
    res.copied += photos.length + audios.length;
    done += part.length;
    onProgress?.(done, jobs.length);
  }
  return res;
}

export interface LeftBehind {
  photos: number;
  audios: number;
  /** 글이 빠졌거나, 가져온 뒤 옛 점검에서 고쳐 글·핀 자리가 다른 기록 */
  records: number;
  /** photos·records 가운데 남길 점검의 휴지통에 있는 것(다시 가져와도 안 들어온다) */
  trashed: number;
  /** 옛 점검에서 지운 기록 가운데, 지운 뒤 휴대폰이 새로 올린 것이 있는 기록(되살려 봐야 안다) */
  unseen: number;
  /** 360 자리와 360 원본(가져오지 않는다) — 있으면 옛 점검을 휴지통으로 보내자고 여쭙지 않는다 */
  panos: number;
  /** 알리기만: 옛 점검에만 붙은 항목이 있는 사진(가져온 뒤 어느 쪽에서든 항목을 고침) */
  tags: number;
}
export const isClean = (l: LeftBehind): boolean => !l.photos && !l.audios && !l.records && !l.unseen && !l.panos;
/**
 * 옛 점검에는 있는데 남길 점검에는 (다 올라온 채로) 없는 것. 깨끗해야(isClean) 옛 점검을 휴지통으로 보내도 된다.
 * 남길 점검의 휴지통에 있는 것도 「없음」으로 센다(사람이 먼저 보게).
 */
export function leftBehind(rawFrom: ProjectView, into: ProjectView): LeftBehind {
  const from = withLost(rawFrom);
  const nameA = floorNames(from);
  const nameB = floorNames(into);
  const photos = new Map(into.photos.filter((p) => p.uploaded).map((p) => [p.id, p]));
  const audios = new Set(into.audios.filter((a) => a.uploaded).map((a) => a.id));
  const at = new Map(into.pins.map((p) => [p.id, p]));
  const gone = new Map((into.trash?.pins ?? []).map((p) => [p.id, p]));
  const trashPhotos = new Set((into.trash?.photos ?? []).map((p) => p.id));
  const used = new Set([...from.photos.map((p) => p.pinId), ...from.audios.map((a) => a.pinId)]);
  const missing = from.photos.filter((p) => !photos.has(p.id));
  const records = from.pins.filter((p) => {
    const floor = nameA.get(p.sheetId) ?? '';
    const copies = idsOf(p.id).flatMap((id) => at.get(id) ?? []);
    return copies.length ? !copies.some((b) => carried(p, floor, b, nameB.get(b.sheetId) ?? '')) : hasText(p) || (used.has(p.id) && hasNote(p, floor));
  });
  const inTrash = (pinId: string) => {
    const ids = idsOf(pinId);
    return ids.some((id) => (gone.get(id)?.photos ?? 0) > 0) || (ids.some((id) => gone.has(id)) && !ids.some((id) => at.has(id)));
  };
  // 「층 사진」째로 지웠으면 어느 사진이 들었는지는 알 수 없고 장수만 안다
  const known = missing.filter((p) => trashPhotos.has(p.id) || inTrash(p.pinId)).length;
  const loose = [...gone.values()].filter((p) => isUnplaced(p) && !hasText(p)).reduce((n, p) => n + p.photos, 0);
  const waiting = missing.filter((p) => !p.uploaded).length;
  return {
    photos: missing.length,
    audios: from.audios.filter((a) => !audios.has(a.id)).length,
    records: records.length,
    trashed: known + Math.min(loose, Math.max(0, missing.length - waiting - known)) + records.filter((p) => inTrash(p.id)).length,
    panos: rawFrom.panos?.pins.length ?? 0,
    unseen: (from.trash?.pins ?? []).filter((p) => p.newPhotos > 0 || p.changedAfter).length,
    tags: from.photos.filter((p) => photos.has(p.id) && p.tags.some((t) => isCurrentTag(t) && !photos.get(p.id)!.tags.includes(t))).length,
  };
}
