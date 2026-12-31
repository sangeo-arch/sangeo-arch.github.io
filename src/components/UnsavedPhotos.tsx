/**
 * 「저장 못 한 사진」 창 — 앨범에서 고른 사진·휴대폰 카메라 앱으로 찍은 사진을 이 기기에 저장하지 못했을 때
 * (저장 공간 부족, 그사이 층이 지워짐 등) 사진을 버리지 않고 「다시 저장」·「휴대폰에 내려받기」를 고르게 한다.
 * 앱 맨 위(app.tsx)에 떠 있어, 기록 창을 닫거나 다른 화면으로 가도 사라지지 않는다. 버리려면 두 번 누른다
 * (내려받기를 눌러도 다 받아졌는지 앱은 모르므로 같다). 안드로이드 「뒤로」는 앱을 나가지 않고 두 번째 확인을 보여 준다
 * (같은 주소 기록을 하나 넣어 두고 popstate 로 잡음 — LiveCamera 와 같은 방법). 앱 안 카메라는 같은 일을 카메라 화면 안에서 한다.
 */
import { useEffect, useState } from 'preact/hooks';
import { phoneSavePlace, saveFilesToPhone } from '../lib/phoneSave';
import { savePhotoFilesKeep, type SavePhotosResult, type UnsavedPhoto } from '../lib/savePhotos';
import { createStore, errorText, toast } from './ui';

interface Held {
  list: UnsavedPhoto[];
  error: string;
  /** 창이 닫힐 때(다 저장했거나 버렸을 때) 부를 것 — 카메라 표시 지우기 등 */
  done: (() => void)[];
  /** 지금 목록을 「휴대폰에 내려받기」로 받았나(새로 못 한 사진이 붙으면 다시 false) */
  downloaded: boolean;
  /** 「정말 버리고 닫기」를 보이는 중 */
  ask: boolean;
}
const MARK = { unsavedPhotos: true };
const store = createStore<Held | null>(null);

/** 저장하지 못한 사진이 있으면 창에 넘긴다(없으면 아무것도 안 함). 이미 떠 있으면 뒤에 붙인다. */
export function keepUnsavedPhotos(r: SavePhotosResult, onDone?: () => void): void {
  if (!r.unsaved.length) return;
  const cur = store.get();
  // 새로 붙은 사진은 아직 내려받지 않았으므로 「받았어요 — 닫기」를 다시 감춘다(받지 않은 사진까지 버리지 않게)
  store.set({ list: [...(cur?.list ?? []), ...r.unsaved], error: errorText(r.error), done: [...(cur?.done ?? []), ...(onDone ? [onDone] : [])], downloaded: false, ask: false });
}

/** 시험·확인용: 지금 들고 있는 저장 못 한 사진 수 */
export const unsavedPhotoCount = (): number => store.get()?.list.length ?? 0;

export function UnsavedPhotosHost() {
  const held = store.use();
  const [busy, setBusy] = useState(false);
  const open = !!held;
  // 안드로이드 「뒤로」 = 닫으려는 것 → 앱을 나가거나 아래 화면이 바뀌지 않게 막고 두 번째 확인을 보인다
  useEffect(() => {
    if (!open) return;
    history.pushState(MARK, '', location.href);
    const onPop = () => {
      const cur = store.get();
      if (!cur) return;
      history.pushState(MARK, '', location.href);
      store.set({ ...cur, ask: true });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);
  if (!held) return null;
  const n = held.list.length;
  const { downloaded, ask } = held;
  const patch = (p: Partial<Held>) => {
    const cur = store.get();
    if (cur) store.set({ ...cur, ...p });
  };

  const close = () => {
    const cur = store.get();
    store.set(null);
    // 「뒤로」를 막으려고 넣어 둔 기록을 걷어 낸다(주소가 같아 화면은 안 바뀜)
    if ((history.state as { unsavedPhotos?: boolean } | null)?.unsavedPhotos) history.back();
    cur?.done.forEach((f) => f());
  };
  /** 같은 번호·같은 갈 곳으로 다시 저장(두 장이 되지 않음) */
  const retry = async () => {
    const mine = held.list;
    setBusy(true);
    const left: UnsavedPhoto[] = [];
    let err: unknown;
    let ok = 0;
    for (const u of mine) {
      const r = await savePhotoFilesKeep([u.file], u.to, [u.id]);
      ok += r.saved;
      if (r.unsaved.length) {
        left.push(...r.unsaved);
        err = r.error;
      }
    }
    setBusy(false);
    // 다시 저장하는 사이 새로 못 한 사진이 들어왔으면 같이 남긴다
    const now = store.get();
    const added = (now?.list ?? []).filter((x) => !mine.includes(x));
    if (ok) toast(`사진 ${ok}장 저장됨`);
    if (!left.length && !added.length) return close();
    // 남은 것이 모두 아까 내려받은 사진이면 「받았어요」를 그대로 둔다
    store.set({ list: [...left, ...added], error: left.length ? errorText(err) : (now?.error ?? held.error), done: now?.done ?? held.done, downloaded: !added.length && (now?.downloaded ?? false), ask: false });
  };
  const toPhone = async () => {
    const mine = held.list;
    try {
      await saveFilesToPhone(mine.map((u) => u.file));
      // 받는 사이 새로 못 한 사진이 붙었으면 그것은 아직 안 받았다
      if (store.get()?.list.length === mine.length) patch({ downloaded: true, ask: false });
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') toast(errorText(e), true);
    }
  };

  return (
    <>
      <div class="scrim dialog-scrim" />
      <div class="dialog unsaved-photos" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title">
        <h2 id="unsaved-title">사진 {n}장을 저장하지 못했어요</h2>
        <p>{held.error} 사진은 아직 버리지 않았어요.</p>
        <div class="btn-row">
          <button class="btn btn-primary" type="button" onClick={() => void retry()} disabled={busy}>
            {busy ? '저장하는 중…' : '다시 저장'}
          </button>
          <button class="btn btn-secondary" type="button" onClick={() => void toPhone()} disabled={busy}>
            휴대폰에 내려받기
          </button>
        </div>
        {downloaded && (
          <p class="small" style="margin:16px 0 0">
            휴대폰({phoneSavePlace()})에 {n}장이 다 있는지 확인해 주세요. 나중에 「앨범에서 사진 넣기」로 이 기록에 넣을 수 있어요.
          </p>
        )}
        <div style="margin-top:16px">
          {ask ? (
            <button class={downloaded ? 'btn btn-secondary' : 'btn btn-danger'} type="button" onClick={close} disabled={busy}>
              {downloaded ? `받은 ${n}장을 휴대폰에서 확인했어요 — 닫기` : `정말 버리고 닫기(${n}장 사라짐)`}
            </button>
          ) : (
            <button class="link" type="button" onClick={() => patch({ ask: true })} disabled={busy}>
              {downloaded ? '닫기' : '저장하지 않고 닫기'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
