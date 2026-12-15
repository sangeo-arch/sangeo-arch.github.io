/**
 * 사무실 화면의 지우기 = 휴지통. 서버는 파일을 지우지 않고 「숨김」 표시만 한다(기한 없이 되살리기).
 * 휴대폰에 있는 기록은 그대로다(휴대폰에서 지우려면 휴대폰 앱에서).
 */
import { useEffect, useState } from 'preact/hooks';
import { go } from '../hooks';
import { listPath } from '../lib/classify';
import { formatDate, formatDateTime } from '../lib/naming';
import { isUnplaced } from '../lib/officePhotos';
import { locationLabel } from '../lib/record';
import { api } from '../lib/sync/api';
import { DOC_METHODS, type ProjectListItem, type ProjectView, type ViewDoc, type ViewPhoto, type WirePin } from '../shared/sync-model';
import { confirmDialog, runBusy, toast } from './ui';

/** 「3. 방화문」 · 자리 없는 기록은 「층 사진」 */
const recordName = (p: WirePin) => (isUnplaced(p) ? locationLabel(p) || '층 사진' : `${p.number}. ${locationLabel(p) || '(위치 이름 없음)'}`);

const KEEP = '휴지통에서 언제든 되살릴 수 있어요. 휴대폰에 있는 기록은 그대로예요.';

/** 기록 하나를 휴지통으로 */
export async function trashPin(pid: string, pin: WirePin, photos: number): Promise<boolean> {
  const ok = await confirmDialog({
    title: `「${recordName(pin)}」 기록을 지울까요?`,
    message: `${photos ? `사진 ${photos}장도 함께 휴지통으로 가요. ` : ''}${KEEP}`,
    confirmLabel: '휴지통으로',
    danger: true,
  });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'pin', id: pin.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요. 화면 아래 「휴지통」에서 되살릴 수 있어요.');
  return !!done;
}

/** 사진 한 장을 휴지통으로 */
export async function trashPhoto(pid: string, photo: ViewPhoto, label: string): Promise<boolean> {
  const ok = await confirmDialog({ title: `${label} 사진을 지울까요?`, message: KEEP, confirmLabel: '휴지통으로', danger: true });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'photo', id: photo.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요.');
  return !!done;
}

/** 사무실에서 올린 자료 하나를 휴지통으로 */
export async function trashDoc(pid: string, doc: ViewDoc): Promise<boolean> {
  const ok = await confirmDialog({ title: `「${doc.title}」 자료를 지울까요?`, message: `쪽 ${doc.pages.length}개와 붙인 항목도 함께 휴지통으로 가요. 휴지통에서 언제든 되살릴 수 있어요.`, confirmLabel: '휴지통으로', danger: true });
  if (!ok) return false;
  const done = await runBusy('지우는 중', () => api.hide(pid, [{ kind: 'doc', id: doc.id, hidden: true }]));
  if (done) toast('휴지통으로 옮겼어요.');
  return !!done;
}

/** 점검 화면 맨 아래: 휴지통(이 점검 안) + 이 점검 지우기 */
export function ProjectTrash(props: { pid: string; view: ProjectView; sheetName: Map<string, string>; onChanged(): void }) {
  const { pid, view } = props;
  const pins = view.trash?.pins ?? [];
  const photos = view.trash?.photos ?? [];
  const docs = view.trash?.docs ?? [];
  const pinOf = new Map(view.pins.map((p) => [p.id, p]));

  const restore = async (kind: 'pin' | 'photo' | 'doc', id: string) => {
    const done = await runBusy('되살리는 중', () => api.hide(pid, [{ kind, id, hidden: false }]));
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

  return (
    <section class="dash-trash" aria-labelledby="trash-h">
      {(pins.length > 0 || photos.length > 0 || docs.length > 0) && (
        <>
          <h2 id="trash-h">휴지통</h2>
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
            {photos.map((p) => {
              const pin = pinOf.get(p.pinId);
              return (
                <li key={p.id} class="dash-trash-row">
                  <span>
                    사진 · {pin ? `${props.sheetName.get(pin.sheetId) ?? ''} ${recordName(pin)}` : ''}
                    <span class="cap"> · {formatDateTime(p.hiddenAt)} 지움</span>
                  </span>
                  <button class="btn btn-secondary btn-sm" type="button" onClick={() => restore('photo', p.id)}>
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
      <button class="btn btn-danger" type="button" style="margin-top:32px" onClick={trashProject}>
        이 점검 지우기
      </button>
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
