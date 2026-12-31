/**
 * 사무실 화면 여러 탭이 같이 쓰는 부품: 크게 보기 · 녹음 듣기 · 층 고르기 · 사진 받기(전체·층·고른 것·한 장).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { newId } from '../lib/db';
import { imageSize } from '../lib/images';
import { formatBytes, formatDuration } from '../lib/naming';
import { EXPORT_MAX_BYTES, buildExport, planExport, type ExportScope } from '../lib/officeExport';
import { findFloor, newFloor } from '../lib/officePhotos';
import { officeClient, type TagOp } from '../lib/officeUpload';
import { api, fetchFile } from '../lib/sync/api';
import { AuthError, NetError } from '../lib/sync/http';
import type { ViewAudio, ViewSheet, WireSheet } from '../shared/sync-model';
import { patchTags, saveBlob } from './dashUtil';
import { BottomSheet, confirmDialog, runBusy, toast, useBackToClose } from './ui';

/** 서버 오류를 쉬운 말로 바꿔 다시 던진다(runBusy 가 알림으로 보여 준다) */
export async function friendly<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AuthError) throw new Error('로그인이 풀렸어요. 다시 들어가 주세요.');
    if (e instanceof NetError) throw new Error('서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.');
    throw e;
  }
}

/** 고른 사진이 아래에 뜨는 단추 줄에 가리지 않게 그만큼만 올린다(여백은 dashboard.css 의 scroll-margin) */
export function keepSeen(el: HTMLElement): void {
  setTimeout(() => el.scrollIntoView({ block: 'nearest' }), 60);
}

/** 「모두 고르기」를 누른 묶음의 첫 사진이 보이게 */
export function keepFirst(btn: HTMLElement): void {
  const first = btn.closest('[data-testid="dash-pin"], [data-testid="photo-group"]')?.querySelector<HTMLElement>('.dash-photo .thumb');
  if (first) keepSeen(first);
}

/**
 * 항목 붙이기. 알림의 「되돌리기」는 방금 붙인 것만 뺀다 — 붙이기 직전에 다시 읽어, 그사이 다른 PC가 붙인 항목은 우리 것으로 치지 않는다.
 * onChanged = 다시 읽기. 많이 붙이다 끊기면 앞부분만 붙었을 수 있어 실패해도 부른다.
 */
export async function attachTags(pid: string, want: TagOp[], text: string, onChanged: () => void | Promise<void>): Promise<boolean> {
  const add = await runBusy('항목 붙이는 중', () =>
    friendly(async () => {
      const now = (await api.get(pid)).view;
      const has = new Map([...now.photos, ...(now.docs ?? []).flatMap((d) => d.pages)].map((x) => [x.id, x.tags]));
      const left = want.filter((w) => !has.get(w.photoId)?.includes(w.tag));
      if (left.length) await patchTags(pid, { add: left });
      return left;
    }),
  );
  if (!add) {
    await onChanged();
    return false;
  }
  const undo = async () => {
    const ok = await runBusy('되돌리는 중', () => friendly(async () => (await patchTags(pid, { remove: add }), true)));
    toast(ok ? '방금 붙인 항목을 뺐어요.' : '되돌리지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.', !ok, ok ? undefined : { label: '되돌리기', run: undo });
    await onChanged();
  };
  toast(text, false, add.length ? { label: '되돌리기', run: undo } : undefined);
  return true;
}

/** 받침에 맞춰 「을」·「를」(숫자는 읽는 소리대로: 2·4·5·9 는 받침이 없다) */
export function eul(word: string): string {
  if (/\d$/.test(word.trim())) return /[2459]$/.test(word.trim()) ? '를' : '을';
  const c = word.trim().charCodeAt(word.trim().length - 1) - 0xac00;
  return c >= 0 && c <= 11171 && c % 28 === 0 ? '를' : '을';
}

/** 「지하2층으로」·「외부로」 */
export function toPlace(name: string): string {
  const c = name.trim().charCodeAt(name.trim().length - 1) - 0xac00;
  if (c < 0 || c > 11171) return `${name}(으)로`;
  const last = c % 28;
  return `${name}${last === 0 || last === 8 ? '로' : '으로'}`;
}

/** 일하는 중에 창을 닫으면 한 번 여쭌다 */
export function useLeaveGuard(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [on]);
}

/** 크게 보기에서 넘겨 볼 사진 하나 */
export interface BigItem {
  kind: 'photo' | 'page';
  id: string;
  /** 받을 파일 이름 */
  name: string;
  /** 화면에 보일 이름(「지하1층 · 핀 1 · 화장실 바닥」). 없으면 파일 이름 */
  title?: string;
}

/** 크게 보기(원본) — 여기서 이 사진 하나 받기. 현장 사진(photo)·올린 자료의 쪽(page). list = 화면에 보이는 차례(닫지 않고 넘겨 본다) */
export function BigPhoto(props: { pid: string; at: BigItem; list?: readonly BigItem[]; onAt?(x: BigItem): void; onTrash?(x: BigItem): void; onClose(): void }) {
  const { at } = props;
  // 넘기는 사이 앞 사진이 새 이름으로 받아지지 않게 받은 그림에 사진 id 를 같이 적는다
  const [got, setGot] = useState<{ id: string; blob: Blob; url: string } | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const blob = got?.id === at.id ? got.blob : null;
  const url = got?.id === at.id ? got.url : null;
  const error = failed?.id === at.id ? failed.text : '';
  const setError = (text: string) => setFailed({ id: at.id, text });
  const list = props.list ?? [];
  const i = list.findIndex((x) => x.id === at.id);
  const step = (d: number) => {
    const to = i >= 0 ? list[i + d] : undefined;
    if (to) props.onAt?.(to);
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    // 지울지 묻는 창이 떠 있으면 그 창의 것
    if (document.querySelector('.dialog')) return;
    if (e.key === 'Escape') props.onClose();
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  };
  useBackToClose(true, props.onClose);
  /** 더 크게 볼 때의 그림 폭(px). null = 화면에 맞춤 */
  const [wide, setWide] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setWide(null), [at.id]);
  useEffect(() => {
    const el = box.current;
    if (wide && el) el.scrollTo((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2);
  }, [wide]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    // 앞에 본 사진으로 되돌아왔을 때 버린 그림·지난 오류가 다시 뜨지 않게
    setFailed(null);
    (async () => {
      try {
        const u = (await api.urls(props.pid, [{ kind: at.kind, id: at.id }])).urls[0]?.url;
        if (!u) throw new Error('none');
        const b = await fetchFile(u);
        if (!alive) return;
        made = URL.createObjectURL(b);
        setGot({ id: at.id, blob: b, url: made });
      } catch {
        if (alive) setError('사진을 받지 못했어요. 닫고 다시 해 주세요.');
      }
    })();
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
      setGot(null);
    };
  }, [at.kind, at.id]);
  return (
    <div class="viewer" role="dialog" aria-modal="true" aria-label="사진 크게 보기">
      <div class="vbar">
        <span class="name">{at.title ?? at.name}</span>
        <button type="button" disabled={!blob} onClick={() => blob && saveBlob(blob, at.name)}>
          이 사진 받기
        </button>
        <button type="button" onClick={props.onClose}>
          닫기
        </button>
      </div>
      <div class={`vimg${wide ? ' big' : ''}`} ref={box}>
        {url && !error ? (
          <img src={url} alt={at.name} style={wide ? { width: `${wide}px` } : undefined} onError={() => setError('이 화면에서 열 수 없는 사진이에요(아이폰 사진 형식). 「이 사진 받기」로 받아서 보세요.')} />
        ) : (
          <p style="color:#f8f7f2">{error || '불러오는 중…'}</p>
        )}
      </div>
      {i >= 0 && list.length > 1 && (
        <div class="vnav">
          <button type="button" disabled={i === 0} onClick={() => step(-1)}>
            이전 사진
          </button>
          <span class="vpos num">
            {list.length}장 중 {i + 1}번째
          </span>
          <button type="button" disabled={i === list.length - 1} onClick={() => step(1)}>
            다음 사진
          </button>
        </div>
      )}
      <div class="vdel">
        {props.onTrash && (
          <button type="button" onClick={() => props.onTrash!(at)}>
            이 사진 지우기
          </button>
        )}
        <button class="vbig" type="button" disabled={!url || !!error} onClick={() => setWide(wide ? null : (box.current?.querySelector('img')?.clientWidth ?? 0) * 2.5 || null)}>
          {wide ? '화면에 맞추기' : '더 크게 보기'}
        </button>
      </div>
    </div>
  );
}

/** 지금 사진을 지운 뒤 이어 볼 사진(뒤 → 앞 → 없으면 닫기) */
export function afterTrash(list: readonly BigItem[], id: string): BigItem | null {
  const i = list.findIndex((x) => x.id === id);
  return list[i + 1] ?? list[i - 1] ?? null;
}

/**
 * 층 고르기 — PC 는 왼쪽 세로 줄, 휴대폰은 고르기 칸 하나. 옆으로 미는 줄이면 층이 많을 때 뒤 층이 안 보인다(2026-12-31).
 * 둘 다 그려 두고 화면 폭에 맞는 것만 보인다(dashboard.css).
 */
export function FloorNav(props: { testid: string; items: readonly { id: string; name: string; note: string; warn?: boolean }[]; value: string; onPick(id: string): void }) {
  return (
    <div class="dash-floor-nav">
      <nav class="dash-floors" aria-label="층 고르기" data-testid={props.testid}>
        {props.items.map((f) => (
          <button key={f.id} type="button" aria-pressed={f.id === props.value} onClick={() => props.onPick(f.id)}>
            <span>{f.name}</span>
            <span class={`cnt num${f.warn ? ' none' : ''}`}>{f.note}</span>
          </button>
        ))}
      </nav>
      <select class="select dash-floor-select" aria-label="층 고르기" data-testid={`${props.testid}-select`} value={props.value} onChange={(e) => props.onPick(e.currentTarget.value)}>
        {props.items.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name} · {f.note}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 녹음 듣기 */
export function AudioPlay(props: { pid: string; audio: ViewAudio; index: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);
  const label = `녹음 ${props.index} 듣기${props.audio.durationMs ? ` (${formatDuration(props.audio.durationMs)})` : ''}`;
  if (!props.audio.uploaded)
    return (
      <button class="btn btn-secondary btn-sm" type="button" disabled>
        녹음 {props.index} — 아직 안 올라옴
      </button>
    );
  if (src) return <audio controls autoPlay src={src} aria-label={`녹음 ${props.index}`} />;
  return (
    <button
      class="btn btn-secondary btn-sm"
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const u = (await api.urls(props.pid, [{ kind: 'audio', id: props.audio.id }])).urls[0]?.url;
          if (!u) throw new Error('none');
          setSrc(URL.createObjectURL(await fetchFile(u)));
        } catch {
          toast('녹음을 받지 못했어요. 다시 눌러 주세요.', true);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? '받는 중…' : label}
    </button>
  );
}

// ── 도면 그림 ────────────────────────────────────────────
export interface PlanImage {
  src: string;
  width: number;
  height: number;
}
/** 층 도면 그림(원본)을 한 번만 받아 둔다. 화면을 떠나면 버린다 */
export function usePlanImages(pid: string) {
  const [plans, setPlans] = useState<Map<string, PlanImage | 'error'>>(new Map());
  const made = useRef<string[]>([]);
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      made.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);
  const put = (id: string, v: PlanImage | 'error') => alive.current && setPlans((m) => new Map(m).set(id, v));
  const load = async (id: string, again = false) => {
    if (asked.current.has(id) && !again) return;
    asked.current.add(id);
    try {
      const url = (await api.urls(pid, [{ kind: 'sheet', id }])).urls[0]?.url;
      if (!url) throw new Error('none');
      const blob = await fetchFile(url);
      const size = await imageSize(blob);
      const src = URL.createObjectURL(blob);
      made.current.push(src);
      put(id, { src, ...size });
    } catch {
      put(id, 'error');
    }
  };
  return { plans, load };
}

// ── 층 고르기 ────────────────────────────────────────────
export type AnyFloor = ViewSheet | WireSheet;
/** 층 하나 고르기. 목록에 없으면 이름을 적어 새 층(도면 없는 곳)으로 — 실제로 만드는 것은 옮기거나 넣을 때 */
export function FloorPicker(props: { title: string; floors: AnyFloor[]; note?(f: AnyFloor): string; extra?: ComponentChildren; onPick(f: AnyFloor): void; onClose(): void }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    if (!name.trim()) return setError('층 이름을 적어 주세요.');
    props.onPick(findFloor(props.floors, name) ?? newFloor(newId(), name.slice(0, 40), props.floors, Date.now()));
  };
  return (
    <BottomSheet title={props.title} onClose={props.onClose} closeLabel="그만두기">
      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label class="field">
            <span>새로 만들 층 이름</span>
            <input class="input" autoFocus value={name} maxLength={40} placeholder="예: 지하4층, 옥탑" onInput={(e) => (setName(e.currentTarget.value), setError(''))} />
          </label>
          {error && <p class="field-error">{error}</p>}
          <p class="field-note">도면 없이 사진만 모으는 층이 생겨요.</p>
          <div class="btn-row" style="margin-top:16px">
            <button class="btn btn-secondary" type="button" onClick={() => setAdding(false)}>
              목록에서 고르기
            </button>
            <button class="btn btn-primary" type="submit">
              이 층으로 하기
            </button>
          </div>
        </form>
      ) : (
        <>
          <div class="dash-floor-pick" data-testid="floor-picker">
            {props.floors.map((f) => (
              <button key={f.id} class="btn btn-secondary" type="button" onClick={() => props.onPick(f)}>
                <span>{f.name}</span>
                {props.note && <span class="cap num">{props.note(f)}</span>}
              </button>
            ))}
          </div>
          <div class="link-row" style="margin-top:12px">
            <button class="link" type="button" onClick={() => setAdding(true)}>
              목록에 없는 층 만들기
            </button>
            {props.extra}
          </div>
        </>
      )}
    </BottomSheet>
  );
}

// ── 사진 받기 ────────────────────────────────────────────
const listNames = (names: string[]) => (names.length > 5 ? `${names.slice(0, 5).join(', ')} 외 ${names.length - 5}개` : names.join(', '));

/**
 * 사진 받기(전체·층·고른 것·한 장). 누른 때의 서버 내용을 다시 읽어 받는다(그사이 올라온 사진도 들어가게).
 * 빠진 것이 있으면 받기 전에 여쭙고, 받은 뒤에도 이름을 보여 준다.
 */
export async function receivePhotos(pid: string, scope: ExportScope): Promise<void> {
  const first = await runBusy('받을 사진 세는 중', () => friendly(async () => (await api.get(pid)).view));
  if (!first) return;
  const plan = planExport(first, scope);
  if (plan.files.length === 0 && plan.plans.length === 0) {
    toast(plan.notUploaded.length ? '아직 휴대폰에서 올라오지 않았어요. 휴대폰을 와이파이에 연결하고 앱을 열어 두세요.' : '받을 사진이 없어요.', true);
    return;
  }
  if (plan.bytes > EXPORT_MAX_BYTES) {
    await confirmDialog({
      title: '한 번에 받기에는 너무 커요',
      message: `모두 ${formatBytes(plan.bytes)}예요. ${scope.kind === 'all' ? '왼쪽에서 층을 고르고 「이 층 받기」로 나눠 받아 주세요. 층마다 그 층의 사진대지(한글 파일)·점검표도 같이 들어가요. 보고서 항목별 사진은 「세움터 순서로 받기」에서 받아요.' : '사진을 나눠 골라서 「고른 사진 받기」로 받아 주세요.'}`,
      confirmLabel: '알겠어요',
      cancelLabel: '닫기',
    });
    return;
  }
  if (plan.notUploaded.length) {
    const ok = await confirmDialog({
      title: `아직 안 올라온 것이 ${plan.notUploaded.length}개 있어요`,
      message: `휴대폰에서 올라오는 중이에요(${listNames(plan.notUploaded)}). 지금 받으면 이것은 빠져요.`,
      confirmLabel: '올라온 것만 받기',
      cancelLabel: '나중에 받기',
    });
    if (!ok) return;
  }
  const res = await runBusy('사진 받는 중', (progress) => friendly(() => buildExport(pid, first, plan, officeClient, progress)));
  if (!res) return;
  saveBlob(res.blob, res.fileName);
  if (res.failed.length) {
    const again = await confirmDialog({
      title: `${res.failed.length}개는 받지 못했어요`,
      message: `${listNames(res.failed)} — 나머지는 「다운로드」 폴더에 있어요(빠진 이름은 묶음 안 「빠진 사진」에도 적었어요).`,
      confirmLabel: '처음부터 다시 받기',
      cancelLabel: '닫기',
    });
    if (again) await receivePhotos(pid, scope);
    return;
  }
  toast(`${res.photos ? `사진 ${res.photos}장을` : '파일을'} 받았어요. 「다운로드」 폴더에 있어요.`);
}
