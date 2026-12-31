/**
 * 사무실 화면의 지우기 = 휴지통. 서버는 파일을 지우지 않고 「숨김」 표시만 한다(기한 없이 되살리기).
 * 휴대폰에 있는 기록은 그대로다(휴대폰에서 지우려면 휴대폰 앱에서).
 */
import { useEffect, useState } from 'preact/hooks';
import { go } from '../hooks';
import { listPath } from '../lib/classify';
import { isPhoneFloorPin } from '../lib/floorPin';
import { formatDate, formatDateTime } from '../lib/naming';
import { cutFrom } from '../lib/panoImport';
import { isCut, isPano, panoName } from '../lib/panoPin';
import { isUnplaced } from '../lib/officePhotos';
import { locationLabel } from '../lib/record';
import { officeClient, sendHides } from '../lib/officeUpload';
import { api } from '../lib/sync/api';
import { DOC_METHODS, type ProjectListItem, type ProjectView, type ViewDoc, type ViewPhoto, type WirePin } from '../shared/sync-model';
import { confirmDialog, runBusy, toast } from './ui';

/** 「3. 방화문」 · 자리 없는 기록은 「층 사진」 · 「360 자리 4」 */
const recordName = (p: WirePin) => (isPano(p) ? panoName(p.number) : isUnplaced(p) ? locationLabel(p) || '층 사진' : `${p.number}. ${locationLabel(p) || '(위치 이름 없음)'}`);

const KEEP = '휴지통에서 언제든 되살릴 수 있어요. 휴대폰에 있는 기록은 그대로예요.';

/** 기록 하나를 휴지통으로 */
export async function trashPin(pid: string, pin: WirePin, photos: readonly { id: string }[]): Promise<boolean> {
  if (isPhoneFloorPin(pin)) return trashFloorPhotos(pid, pin, photos);
  const ok = await confirmDialog({
    title: `「${recordName(pin)}」 기록을 지울까요?`,
    message: `${photos.length ? `사진 ${photos.length}장도 함께 휴지통으로 가요. ` : ''}${KEEP}`,
    confirmLabel: '휴지통으로',
    danger: true,
  });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'pin', id: pin.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요. 화면 아래 「휴지통」에서 되살릴 수 있어요.');
  return !!done;
}

/**
 * 「층 사진」 묶음은 묶음째 숨기지 않고 지금 있는 사진만 한 장씩 숨긴다 — 휴대폰은 앞으로 찍는 사진도 같은 묶음에 넣으므로,
 * 묶음을 숨기면 그 뒤에 올라온 사진까지 안 보인다(2026-12-16 검토).
 */
async function trashFloorPhotos(pid: string, pin: WirePin, photos: readonly { id: string }[]): Promise<boolean> {
  if (!photos.length) {
    toast('지울 사진이 없어요.');
    return false;
  }
  const ok = await confirmDialog({
    title: `「${recordName(pin)}」 ${photos.length}장을 지울까요?`,
    message: `지금 있는 사진만 휴지통으로 가요. 앞으로 이 층에서 찍는 사진은 그대로 보여요. ${KEEP}`,
    confirmLabel: '휴지통으로',
    danger: true,
  });
  if (!ok) return false;
  const done = await runBusy('지우는 중', async () => (await sendHides(pid, photos.map((p) => ({ kind: 'photo' as const, id: p.id, hidden: true })), officeClient), true));
  if (done) toast('휴지통으로 옮겼어요. 화면 아래 「휴지통」에서 되살릴 수 있어요.');
  return !!done;
}

/**
 * 휴대폰에서 지운 층인데 빈 「층 사진」 묶음이 남아 목록에 보이는 것을 뺀다. 서버는 지운 층이라도 묶음이 살아 있으면 보여 준다
 * (다른 휴대폰이 찍은 사진을 숨기지 않으려고 묶음에는 지운 기록을 남기지 않기 때문).
 * 휴대폰에 아직 있는 층이면 묶음을 숨겨도 목록에 남는다 → 그때는 바로 되돌린다(숨겨 두면 앞으로 찍는 사진이 안 보인다).
 */
export async function dropEmptyFloor(pid: string, sheet: { id: string; name: string }, view: ProjectView): Promise<boolean> {
  const ids = view.pins.filter((p) => p.sheetId === sheet.id && isUnplaced(p)).map((p) => p.id);
  const ok = await confirmDialog({
    title: `「${sheet.name}」 층을 목록에서 뺄까요?`,
    message: '휴대폰에서 이미 지운 층만 빠져요. 휴대폰에 아직 있는 층은 그대로 남아요.',
    confirmLabel: '목록에서 빼기',
  });
  if (!ok) return false;
  const set = (hidden: boolean) => sendHides(pid, ids.map((id) => ({ kind: 'pin' as const, id, hidden })), officeClient);
  const gone = await runBusy('확인하는 중', async () => {
    let left = true;
    try {
      await set(true);
      const now = (await api.get(pid)).view;
      left = now.sheets.some((s) => s.id === sheet.id) || now.photos.length < view.photos.length;
    } finally {
      if (left) await set(false);
    }
    return left ? 'kept' : 'gone';
  });
  if (gone === 'kept') toast('휴대폰에 아직 있는 층이라 그대로 두었어요.');
  if (gone === 'gone') toast('목록에서 뺐어요.');
  return !!gone;
}

/** 사진 한 장을 휴지통으로 */
export async function trashPhoto(pid: string, photo: ViewPhoto, label: string): Promise<boolean> {
  const ok = await confirmDialog({ title: `${label} 사진을 지울까요?`, message: KEEP, confirmLabel: '휴지통으로', danger: true });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'photo', id: photo.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요.');
  return !!done;
}

/** 고른 사진 여러 장을 한 번에 휴지통으로. 많이 지우다 끊기면 앞부분만 갔을 수 있어, 지우기를 시작했으면 화면을 다시 읽게 true */
export async function trashPhotos(pid: string, ids: readonly string[], more = ''): Promise<boolean> {
  const ok = await confirmDialog({ title: `고른 사진 ${ids.length}장을 지울까요?`, message: `${more}${KEEP}`, confirmLabel: '휴지통으로', danger: true });
  if (!ok) return false;
  const done = await runBusy('지우는 중', async () => (await sendHides(pid, ids.map((id) => ({ kind: 'photo' as const, id, hidden: true })), officeClient), true));
  if (done) toast(`사진 ${ids.length}장을 휴지통으로 옮겼어요. 화면 아래 「휴지통」에서 되살릴 수 있어요.`);
  return true;
}

/** 사무실에서 올린 자료 하나를 휴지통으로 */
export async function trashDoc(pid: string, doc: ViewDoc): Promise<boolean> {
  const ok = await confirmDialog({ title: `「${doc.title}」 자료를 지울까요?`, message: `쪽 ${doc.pages.length}개와 붙인 항목도 함께 휴지통으로 가요. 휴지통에서 언제든 되살릴 수 있어요.`, confirmLabel: '휴지통으로', danger: true });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'doc', id: doc.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요.');
  return !!done;
}

/** 한꺼번에 지운 사진은 한 줄로(서버가 같은 시각을 적는다) — 한 번에 지웠으면 한 번에 되살린다. 한 장씩 지운 사진은 한 줄씩 */
function photoRows<T extends { id: string; hiddenAt: number }>(photos: readonly T[]): T[][] {
  const rows = new Map<string, T[]>();
  for (const p of photos) {
    const key = String(p.hiddenAt);
    rows.set(key, [...(rows.get(key) ?? []), p]);
  }
  return [...rows.values()];
}

/** 점검 화면 맨 아래: 휴지통(이 점검 안) + 이 점검 지우기(whole = 「건물 정보·서류」 탭에서만. 사진을 보다 잘못 누르지 않게) */
export function ProjectTrash(props: { pid: string; view: ProjectView; sheetName: Map<string, string>; whole: boolean; onChanged(): void }) {
  const { pid, view } = props;
  const pins = view.trash?.pins ?? [];
  const photos = view.trash?.photos ?? [];
  const docs = view.trash?.docs ?? [];
  const pinOf = new Map([...view.pins, ...(view.panos?.pins ?? [])].map((p) => [p.id, p]));

  const restore = async (kind: 'pin' | 'photo' | 'doc', ...ids: string[]) => {
    const done = await runBusy('되살리는 중', async () => (await sendHides(pid, ids.map((id) => ({ kind, id, hidden: false })), officeClient), true));
    if (!done) return;
    toast('되살렸어요.');
    props.onChanged();
  };

  const trashProject = async () => {
    const name = view.project?.name || '이 점검';
    const ok = await confirmDialog({
      title: `「${name}」 점검을 지울까요?`,
      message: `점검 목록에서 빠지고 휴지통으로 가요. ${KEEP}`,
      confirmLabel: '휴지통으로',
      danger: true,
    });
    if (!ok) return;
    const done = await runBusy('지우는 중', () => api.trash(pid, true));
    if (!done) return;
    toast('휴지통으로 옮겼어요. 점검 목록 위 「휴지통」에서 되살릴 수 있어요.');
    go(listPath());
  };

  const any = pins.length > 0 || photos.length > 0 || docs.length > 0;
  if (!any && !props.whole) return null;
  return (
    <section class="dash-trash" aria-label="휴지통">
      {any && (
        <>
          <h2>휴지통</h2>
          <p class="small muted">지운 기록·사진·자료예요. 언제든 되살릴 수 있어요.</p>
          <ul class="list">
            {pins.map((p) => (
              <li key={p.id} class="dash-trash-row">
                <span>
                  {props.sheetName.get(p.sheetId) ?? ''} {recordName(p)}
                  {p.photos ? <span class="cap num"> · 사진 {p.photos}장</span> : null}
                  <span class="cap"> · {formatDateTime(p.hiddenAt)} 지움</span>
                  {p.newPhotos ? (
                    <span class="dash-trash-new"> 지운 뒤 휴대폰에서 사진 {p.newPhotos}장이 더 올라왔어요 — 되살려 확인해 주세요</span>
                  ) : p.changedAfter ? (
                    <span class="dash-trash-new"> 지운 뒤 휴대폰에서 이 기록이 바뀌었어요 — 되살려 확인해 주세요</span>
                  ) : null}
                </span>
                <button class="btn btn-secondary btn-sm" type="button" onClick={() => restore('pin', p.id)}>
                  되살리기
                </button>
              </li>
            ))}
            {photoRows(photos).map((list) => {
              const p = list[0];
              const pin = pinOf.get(p.pinId);
              const more = new Set(list.map((x) => x.pinId)).size - 1;
              return (
                <li key={p.id} class="dash-trash-row" data-testid="trash-photos">
                  <span>
                    {list.length === 1 && isCut(p) ? `${cutFrom(p.origName)}에서 자른 사진` : `${pin && isPano(pin) ? '360 사진' : '사진'}${list.length > 1 ? ` ${list.length}장` : ''} · ${pin ? `${props.sheetName.get(pin.sheetId) ?? ''} ${recordName(pin)}` : ''}${more > 0 ? ` 외 ${more}곳` : ''}`}
                    <span class="cap"> · {formatDateTime(p.hiddenAt)} 지움</span>
                  </span>
                  <button class="btn btn-secondary btn-sm" type="button" onClick={() => restore('photo', ...list.map((x) => x.id))}>
                    되살리기
                  </button>
                </li>
              );
            })}
            {docs.map((d) => (
              <li key={d.id} class="dash-trash-row" data-testid="trash-doc">
                <span>
                  자료 · {d.title} <span class="cap num">({DOC_METHODS.find((m) => m.value === d.method)?.label ?? '서류'} · {d.pages.length}쪽)</span>
                  <span class="cap"> · {formatDateTime(d.hiddenAt)} 지움</span>
                </span>
                <button class="btn btn-secondary btn-sm" type="button" onClick={() => restore('doc', d.id)}>
                  되살리기
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {props.whole && (
        <button class="btn btn-danger" type="button" style="margin-top:32px" onClick={trashProject}>
          이 점검 지우기
        </button>
      )}
    </section>
  );
}

/** 점검 목록 위(머리 「휴지통」을 누르면): 휴지통에 있는 점검 */
export function ListTrash(props: { onChanged(): void }) {
  const [rows, setRows] = useState<ProjectListItem[] | null>(null);
  const load = async () => {
    try {
      setRows((await api.trashList()).projects);
    } catch {
      setRows([]);
      toast('휴지통을 불러오지 못했어요. 다시 눌러 주세요.', true);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const restore = async (p: ProjectListItem) => {
    const done = await runBusy('되살리는 중', () => api.trash(p.id, false));
    if (!done) return;
    toast(`「${p.name || '이름 없음'}」을 되살렸어요.`);
    await load();
    props.onChanged();
  };
  return (
    <section style="margin-top:16px">
      <h2>휴지통</h2>
      <p class="small muted">지운 점검이에요. 언제든 되살릴 수 있어요.</p>
      {rows === null ? (
        <p class="empty">불러오는 중…</p>
      ) : rows.length === 0 ? (
        <p class="empty">휴지통이 비어 있어요.</p>
      ) : (
        <ul class="list">
          {rows.map((p) => (
            <li key={p.id} class="dash-trash-row">
              <span>
                {p.name || '(이름 없음)'} <span class="cap num">{formatDate(p.date)}</span>
                {p.address ? <span class="cap"> · {p.address}</span> : null}
                {p.trashedAt ? <span class="cap"> · {formatDateTime(p.trashedAt)} 지움</span> : null}
                {p.changedAfterTrash ? <span class="dash-trash-new"> 지운 뒤 휴대폰에서 새 기록이 올라왔어요 — 되살려 확인해 주세요</span> : null}
              </span>
              <button class="btn btn-secondary btn-sm" type="button" onClick={() => restore(p)}>
                되살리기
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
