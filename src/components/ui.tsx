/** 화면 공통 부품: 알림, 확인 창, 진행 표시, 아래에서 올라오는 칸. */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { pushBackClose } from '../lib/backGuard';

// ── 작은 저장소 ─────────────────────────────────────────
export function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(v: T) {
      value = v;
      subs.forEach((f) => f(v));
    },
    use(): T {
      const [v, setV] = useState(value);
      useEffect(() => {
        subs.add(setV);
        setV(value);
        return () => {
          subs.delete(setV);
        };
      }, []);
      return v;
    },
  };
}

// ── 알림(글 길이만큼, 4~12초) ──────────────────────────────────────────
const toastStore = createStore<{ id: number; text: string; error: boolean } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** 알림이 떠 있는 시간 — 글이 길수록 길게(2026-12-19 60대 재검토: 3초는 다 읽기 전에 사라졌다). 오류는 더 길게 */
export function toastMs(text: string, error = false): number {
  const n = text.length;
  return error ? Math.min(12000, Math.max(7000, 2500 + n * 110)) : Math.min(9000, Math.max(4000, 1500 + n * 90));
}
export function toast(text: string, error = false): void {
  clearTimeout(toastTimer);
  toastStore.set({ id: Date.now(), text, error });
  toastTimer = setTimeout(() => toastStore.set(null), toastMs(text, error));
}
export function ToastHost() {
  const t = toastStore.use();
  if (!t) return null;
  return (
    <div class={`toast${t.error ? ' error' : ''}`} role="status" aria-live="polite" key={t.id}>
      {t.text}
    </div>
  );
}

export function errorText(e: unknown): string {
  if (e instanceof Error && /[가-힣]/.test(e.message)) return e.message;
  if (e instanceof DOMException && e.name === 'QuotaExceededError') return '기기 저장 공간이 부족해요. 지난 점검을 PC로 보낸 뒤 지워 주세요.';
  return '처리하지 못했어요. 다시 해 주세요.';
}

// ── 확인 창 ─────────────────────────────────────────────
interface ConfirmReq {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  /** 이 문장에 체크해야 진행(되돌릴 수 없는 삭제용) */
  requireCheck?: string;
  resolve(ok: boolean): void;
}
const confirmStore = createStore<ConfirmReq | null>(null);
export function confirmDialog(opts: Omit<ConfirmReq, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => confirmStore.set({ ...opts, resolve }));
}
export function ConfirmHost() {
  const req = confirmStore.use();
  const okRef = useRef<HTMLButtonElement>(null);
  const [checked, setChecked] = useState(false);
  const [checkError, setCheckError] = useState(false);
  useEffect(() => {
    setChecked(false);
    setCheckError(false);
    // 되돌릴 수 없는 일에는 처음 초점을 '그대로 두기'에
    if (!req?.danger) okRef.current?.focus();
  }, [req]);
  // 「뒤로」 = 「그대로 두기」(아래 창이 대신 닫히지 않게)
  useBackToClose(!!req, () => {
    const cur = confirmStore.get();
    if (!cur) return;
    confirmStore.set(null);
    cur.resolve(false);
  });
  if (!req) return null;
  const close = (ok: boolean) => {
    if (ok && req.requireCheck && !checked) {
      setCheckError(true);
      return;
    }
    confirmStore.set(null);
    req.resolve(ok);
  };
  return (
    <>
      <div class="scrim dialog-scrim" onClick={() => close(false)} />
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h2 id="dlg-title">{req.title}</h2>
        <p>{req.message}</p>
        {req.requireCheck && (
          <>
            <label class="check">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => {
                  setChecked(e.currentTarget.checked);
                  setCheckError(false);
                }}
              />
              <span>{req.requireCheck}</span>
            </label>
            {checkError && <p class="field-error" style="margin:-12px 0 16px">위 문장을 확인하고 체크해 주세요.</p>}
          </>
        )}
        <div class="btn-row">
          <button class="btn btn-secondary" type="button" onClick={() => close(false)}>
            {req.cancelLabel ?? '그대로 두기'}
          </button>
          <button ref={okRef} class={`btn ${req.danger ? 'btn-danger' : 'btn-primary'}`} type="button" onClick={() => close(true)}>
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </>
  );
}

// ── 진행 표시 ───────────────────────────────────────────
/** 기다리지 않고 넘어가기(꼭 필요하지 않은 일에만) */
export interface BusySkip {
  label: string;
  run(): void;
}
const busyStore = createStore<{ label: string; done: number; total: number; skip?: BusySkip } | null>(null);
export function setBusy(label: string, done = 0, total = 0, skip?: BusySkip): void {
  busyStore.set({ label, done, total, skip });
}
export function clearBusy(): void {
  busyStore.set(null);
}
/** 오래 걸리는 일을 진행 표시와 함께 실행. 오류는 알림으로 */
export async function runBusy<T>(label: string, fn: (progress: (label: string, done: number, total: number, skip?: BusySkip) => void) => Promise<T>): Promise<T | undefined> {
  setBusy(label);
  // 끝난 뒤에 늦게 온 진행 알림이 「진행 중」 창을 다시 띄우지 않게(그러면 화면이 멈춘 것처럼 됨)
  let running = true;
  try {
    return await fn((l, d, t, s) => running && setBusy(l, d, t, s));
  } catch (e) {
    console.error(e);
    toast(errorText(e), true);
    return undefined;
  } finally {
    running = false;
    clearBusy();
  }
}
export function BusyHost() {
  const b = busyStore.use();
  if (!b) return null;
  const pct = b.total > 0 ? Math.round((b.done / b.total) * 100) : null;
  return (
    <>
      <div class="scrim dialog-scrim" />
      <div class="dialog" role="dialog" aria-modal="true" aria-live="polite">
        <h2>{b.label}…</h2>
        <p class="muted small" style="margin:0">
          {pct === null ? '잠시만 기다려 주세요. 화면을 끄지 마세요.' : `${b.done} / ${b.total} · ${pct}% — 화면을 끄지 마세요.`}
        </p>
        <div class="progress" aria-hidden="true">
          <div style={{ width: pct === null ? '30%' : `${pct}%` }} />
        </div>
        {b.skip && (
          <button class="btn btn-secondary btn-block" type="button" style="margin-top:16px" onClick={b.skip.run}>
            {b.skip.label}
          </button>
        )}
      </div>
    </>
  );
}

// ── 아래에서 올라오는 칸 ─────────────────────────────────
/** 「뒤로」로 닫히는 것(아래에서 올라온 칸·사진 크게 보기·확인 창)을 켜져 있는 동안 맨 위에 올린다 — 「뒤로」는 맨 위 하나만 닫는다(lib/backGuard.ts) */
export function useBackToClose(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    if (!active) return;
    return pushBackClose(() => closeRef.current());
  }, [active]);
}
/** foot = 내용이 길어도 아래에 늘 보이는 단추 자리 */
export function BottomSheet(props: { title: ComponentChildren; onClose(): void; children: ComponentChildren; closeLabel?: string; foot?: ComponentChildren }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  useBackToClose(true, props.onClose);
  return (
    <>
      <div class="scrim" onClick={props.onClose} />
      <section class="sheet-panel" role="dialog" aria-modal="true">
        <div class="inner">
          <div class="sheet-head">
            <h2>{props.title}</h2>
            <button class="btn btn-secondary btn-sm" type="button" onClick={props.onClose}>
              {props.closeLabel ?? '닫기'}
            </button>
          </div>
          {props.children}
          {props.foot && <div class="sheet-foot">{props.foot}</div>}
        </div>
      </section>
    </>
  );
}

export function Logo() {
  return (
    <a class="logo logo-text" href="#/" aria-label="상어건축사사무소 현장 점검 기록 처음 화면">
      <img src="./sangeo-mark.png" alt="" />
      상어건축사사무소
    </a>
  );
}

/**
 * 머리 오른쪽 위 줄(2026-12-10 사장님 「앱 ⇄ 대시보드 가는 키를 로그아웃 옆에」): 현장 앱 ⇄ 사무실 화면 바꾸기 단추는
 * 두 화면 모두 같은 자리(맨 오른쪽)·같은 모양. 사무실 화면은 그 왼쪽에 휴지통·로그아웃 글자 단추.
 */
export function TopNav(props: { children: ComponentChildren }) {
  return (
    <nav class="topnav" aria-label="화면 바꾸기">
      {props.children}
    </nav>
  );
}

/** 현장 앱 ⇄ 사무실 화면 바꾸기 단추 */
export function SwitchButton(props: { to: 'field' | 'office'; onClick(): void }) {
  return (
    <button class="btn btn-secondary btn-sm topnav-switch" type="button" data-testid="mode-switch" onClick={props.onClick}>
      {props.to === 'office' ? '사무실 화면 ›' : '현장 앱 ›'}
    </button>
  );
}

/**
 * 휴대폰·태블릿처럼 손가락으로만 쓰는 기기. 이런 기기에는 로그아웃 단추를 두지 않는다 — 현장 앱과 로그인을 같이 써서
 * 사무실 화면에서 나가면 안 올라간 사진도 멈춘다(현장 앱은 1년 유지, `auth.ts`). 집 등록·도면 넣기도 두지 않는다(PC 에서만).
 * 일부 갤럭시는 마우스가 있는 것처럼 답해서(hover: hover) 기기 이름도 같이 본다.
 */
export const isTouchOnly = (): boolean => {
  if (/Android|iPhone|iPod/i.test(navigator.userAgent)) return true;
  // 갤럭시에서 「데스크톱 사이트」를 켜면 이름이 리눅스 PC 로 바뀐다(윈도우 터치 노트북은 그대로 PC)
  if (/Linux/i.test(navigator.userAgent) && navigator.maxTouchPoints > 0) return true;
  try {
    return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  } catch {
    return false;
  }
};

/** 새 버전 알림(현장 앱 첫 화면·사무실 점검 목록). 누르기 전에는 옛 버전 그대로다 */
export function UpdateBar(props: { onUpdate(): void }) {
  return (
    <div class="update-bar" role="status">
      <span>새 버전이 있어요.</span>
      <button class="btn btn-secondary btn-sm" type="button" onClick={props.onUpdate}>
        새 버전으로 다시 열기
      </button>
    </div>
  );
}
