/**
 * 사무실 화면 「집 등록하기」(2026-12-21 사장님 「집 등록은 대시보드에서만」) — 점검 만들기·도면 넣기·층 이름 고치기의 계산과 보내기.
 * 서버는 바꾸지 않고 휴대폰이 쓰는 길(PUT /field, 파일 알리기 → 올리기 → 확인)을 그대로 쓴다.
 * - 도면 파일을 먼저 올리고 **서버가 확인한 것만** 층을 만든다(열리지 않는 도면이 휴대폰에 가지 않게).
 * - 이미 있는 층의 이름·순서를 고칠 때는 「도면 없는 곳」 모양으로 보낸다: 서버 합치기가 도면을 남기고 이름·순서만 바꾼다(mergeSheet).
 * - 여기서 만든 층은 id 가 `o-` 로 시작한다 → 이미 그 집을 받은 휴대폰이 나중에 더한 층만 골라 받는다(sync/pull.ts refreshFloors).
 */
import { MAX_BYTES, SHEET_MIMES, type ProjectView, type WireProject, type WireSheet } from '../shared/sync-model';
import { newId } from './db';
import { newFloor } from './officePhotos';
import { fkey, sendItems, uploadFiles, type OfficeClient, type UploadFile } from './officeUpload';
import { floorOrder, isInOrder } from './planFiles';
import { sha256Hex } from './sync/files';

export const OFFICE_FLOOR = 'o-';
export const newOfficeFloorId = (): string => `${OFFICE_FLOOR}${newId()}`;
export const isOfficeFloor = (id: string): boolean => id.startsWith(OFFICE_FLOOR);

interface FloorRow {
  id: string;
  name: string;
  order: number;
}
const NOTHING = { sheets: [], pins: [], photos: [], audios: [], tombstones: [], files: [] };

/**
 * 새 점검(집) 만들기. 같은 id 로 다시 보내도 하나다(끊겨서 다시 눌러도 두 채가 되지 않게).
 * now 는 보낼 때마다 새로 — 답만 끊겨 이름을 고쳐 다시 보낼 때 고친 이름이 이기게.
 */
export async function registerProject(p: { id: string; name: string; date: string }, client: OfficeClient, now: number): Promise<WireProject> {
  const project: WireProject = { id: p.id, name: p.name.trim(), date: p.date, createdAt: now, updatedAt: now, metaUpdatedAt: now };
  await client.putField(p.id, { project, ...NOTHING });
  return project;
}

/** 이름·점검일 고치기 */
export async function renameProject(project: WireProject, patch: { name: string; date: string }, client: OfficeClient, now: number): Promise<void> {
  const at = Math.max(now, project.metaUpdatedAt + 1, project.updatedAt);
  await client.putField(project.id, { project: { ...project, name: patch.name.trim(), date: patch.date, metaUpdatedAt: at, updatedAt: at }, ...NOTHING });
}

/** 있는 층의 이름·순서만 바꾸는 줄(도면은 서버에 있는 그대로 남는다) */
export const floorPatch = (s: FloorRow, now: number): WireSheet => ({ id: s.id, name: s.name, order: s.order, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now });

/** 순서가 바뀐 층만 고칠 줄로 */
function reordered(floors: readonly FloorRow[], ids: readonly string[], now: number): WireSheet[] {
  return ids.flatMap((id, order) => {
    const f = floors.find((x) => x.id === id);
    return f && f.order !== order ? [floorPatch({ ...f, order }, now)] : [];
  });
}

export interface NewPlan {
  id: string;
  name: string;
  blob: Blob;
  mime: string;
  width: number;
  height: number;
}
export interface AddResult {
  added: number;
  /** 올리지 못한 도면 이름 */
  failed: string[];
}

/**
 * 도면 여러 장 넣기. 있던 층이 층 순서대로였으면 새 도면까지 함께 순서를 맞추고, 아니면 뒤에 붙인다.
 * 있던 층은 **올리기가 끝난 뒤** 다시 읽는다 — 읽고 올리는 몇 분 사이 다른 PC 가 고친 이름을 옛 이름으로 되돌리지 않게.
 */
export async function addPlans(project: WireProject, floorsNow: () => Promise<readonly FloorRow[]>, plans: readonly NewPlan[], client: OfficeClient, clock: () => number, onFile?: () => void): Promise<AddResult> {
  const files: (UploadFile & { plan: NewPlan })[] = [];
  const failed: string[] = [];
  for (const plan of plans) {
    if (!SHEET_MIMES.has(plan.mime) || plan.blob.size <= 0 || plan.blob.size > MAX_BYTES.sheet) failed.push(plan.name);
    else files.push({ kind: 'sheet', id: plan.id, blob: plan.blob, mime: plan.mime, sha256: await sha256Hex(plan.blob), plan });
  }
  const ok = await uploadFiles(
    project.id,
    project,
    files.map(({ plan: _, ...f }) => f),
    client,
    onFile,
  );
  const up = files.filter((f) => ok.has(fkey(f)));
  failed.push(...files.filter((f) => !ok.has(fkey(f))).map((f) => f.plan.name));
  if (!up.length) return { added: 0, failed };
  const floors = await floorsNow();
  const now = clock();
  const base = Math.max(-1, ...floors.map((f) => f.order)) + 1;
  const made: FloorRow[] = up.map((f, i) => ({ id: f.id, name: f.plan.name, order: base + i }));
  const ids = isInOrder(floors) ? floorOrder([...floors, ...made]) : null;
  const orderOf = (r: FloorRow) => (ids ? ids.indexOf(r.id) : r.order);
  const sheets: WireSheet[] = up.map((f, i) => ({
    id: f.id,
    name: f.plan.name,
    order: orderOf(made[i]),
    kind: 'plan',
    mime: f.mime,
    width: f.plan.width,
    height: f.plan.height,
    sha256: f.sha256,
    createdAt: now,
    updatedAt: now,
  }));
  if (ids) sheets.push(...reordered(floors, ids, now));
  await sendItems(project.id, project, { sheets, pins: [], photos: [], audios: [] }, client);
  return { added: up.length, failed };
}

/** 도면 없는 곳 더하기 — 같은 이름이 있으면 「외부 2」처럼. 만든 이름을 돌려준다 */
export async function addPlace(project: WireProject, floors: readonly FloorRow[], base: string, client: OfficeClient, now: number): Promise<string> {
  const names = new Set(floors.map((f) => f.name));
  let name = base;
  for (let k = 2; names.has(name); k++) name = `${base} ${k}`;
  await sendItems(project.id, project, { sheets: [newFloor(newOfficeFloorId(), name, floors, now)], pins: [], photos: [], audios: [] }, client);
  return name;
}

/** 층 이름 고치기. 층 순서대로 놓여 있던 목록이면 고친 이름에 맞는 자리로 옮긴다 */
export async function renameFloor(project: WireProject, floors: readonly FloorRow[], id: string, name: string, client: OfficeClient, now: number, keepOrder: boolean): Promise<void> {
  const next = floors.map((f) => (f.id === id ? { ...f, name } : f));
  const ids = keepOrder ? null : floorOrder(next);
  const mine = next.find((f) => f.id === id);
  if (!mine) return;
  const sheets = [floorPatch(ids ? { ...mine, order: ids.indexOf(id) } : mine, now)];
  if (ids) sheets.push(...reordered(next, ids, now).filter((s) => s.id !== id));
  await sendItems(project.id, project, { sheets, pins: [], photos: [], audios: [] }, client);
}

/**
 * 뺄 수 있는 층인가: 사무실에서 넣었고 휴대폰 기록이 한 번도 안 온 층만.
 * 사진을 옮기거나 지워 비었어도 「층 사진」 묶음이 남아 있으면 휴대폰이 앞으로도 그 묶음에 찍는다 → 빼면 안 된다.
 * 휴대폰에서 만든 층은 휴대폰에서 지운다(여기서 지운 기록을 남기면 빈 묶음 정리(dropEmptyFloor)가 살아 있는 층을 지워진 층으로 본다).
 */
export const canRemoveFloor = (view: Pick<ProjectView, 'pins' | 'trash' | 'panos'>, id: string): boolean => isOfficeFloor(id) && ![...view.pins, ...(view.panos?.pins ?? []), ...(view.trash?.pins ?? [])].some((p) => p.sheetId === id);

/**
 * 잘못 넣은 층 빼기(canRemoveFloor 인 층만).
 * 그사이 휴대폰이 그 층에서 찍은 것이 올라오면 서버가 층을 다시 보여 준다(computeView — 보이는 기록이 있는 층은 숨기지 않음) → 사진을 잃지 않는다.
 */
export async function removeFloor(project: WireProject, id: string, client: OfficeClient, now: number): Promise<void> {
  await client.putField(project.id, { project, ...NOTHING, tombstones: [{ id, kind: 'sheet', deletedAt: now }] });
}
