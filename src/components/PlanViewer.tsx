/**
 * 도면 보기: 두 손가락 확대·축소, 한 손가락 끌기, 마우스 휠, 두 번 톡 = 확대.
 * placing 이면 한 번 톡 = 그 자리에 핀(끌거나 확대하는 동작은 핀으로 치지 않음).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

export interface PlanPin {
  id: string;
  number: number;
  /** 번호 대신 쓸 글자(사무실 화면 「1-2」) */
  label?: string;
  x: number;
  y: number;
  hasPhoto: boolean;
  /** 360 자리는 네모로 그린다(하자 핀은 동그라미) */
  kind?: 'pano';
  /** 보는 쪽 부채꼴: 도면 위쪽 0°, 시계 방향. wide = 보이는 각도 */
  look?: { deg: number; wide: number } | null;
}

interface Props {
  src: string;
  width: number;
  height: number;
  pins: PlanPin[];
  selectedId?: string | null;
  movingId?: string | null;
  placing?: boolean;
  onPlace?(x: number, y: number): void;
  /** placing 일 때 이미 있는 핀 위를 누르면 onPlace 대신(같은 핀에 사진을 더 넣을지 묻는 화면) */
  onPlaceOnPin?(id: string, x: number, y: number): void;
  onPinTap?(id: string): void;
  /** 이 값이 바뀌면 그 핀이 가운데 오게. keep 이면 확대는 그대로 두고, 화면 밖에 있을 때만 옮긴다 */
  focus?: { id: string; nonce: number; keep?: boolean } | null;
  /** 이 값이 바뀌면 도면 전체가 보이게 다시 맞춤 */
  resetKey?: string;
  hint?: string;
  /** hint 가 「여기를 누르세요」면 도면 위쪽에 크게 붙인다(도면은 움직이지 않는다) */
  asking?: boolean;
  label: string;
  /**
   * 사무실 화면: 도면 칸을 도면 비율대로 스스로 만들고, 확대 단추는 칸 아래 줄에 둔다 — 도면·핀을 가리지 않게.
   * note = 단추 왼쪽에 쓰는 짧은 안내
   */
  under?: { testid?: string; note?: string };
}

interface View {
  s: number;
  tx: number;
  ty: number;
}

/** 보는 쪽 부채꼴(핀보다 먼저 그려 핀 뒤에) */
function Fan(props: { deg: number; wide: number; left: number; top: number }) {
  const half = (Math.min(props.wide, 150) / 2) * (Math.PI / 180);
  const R = 58;
  const x = Math.sin(half) * R;
  const y = -Math.cos(half) * R;
  return (
    <svg class="pin-fan" viewBox="-60 -60 120 120" aria-hidden="true" style={{ left: `${props.left}px`, top: `${props.top}px`, transform: `rotate(${props.deg}deg)` }}>
      <path d={`M0 0 L${-x} ${y} A${R} ${R} 0 0 1 ${x} ${y} Z`} />
    </svg>
  );
}

/** 확대·축소·전체 보기 단추가 차지하는 자리: 아래 한 줄이면 높이, 오른쪽 한 줄이면 폭 */
const CTL_ROW = 56;
const CTL_COL = 72;
const TAP_SLOP = 10;
const PIN_HIT = 24;

export function PlanViewer(props: Props) {
  const { width: W, height: H } = props;
  const boxRef = useRef<HTMLDivElement>(null);
  const view = useRef<View>({ s: 1, tx: 0, ty: 0 });
  const size = useRef({ w: 0, h: 0 });
  const fitted = useRef<string | null>(null);
  /** 「전체 보기」 그대로인가(확대하거나 끌지 않음) */
  const whole = useRef(true);
  /** 확대 단추를 오른쪽에 세로로 놓았는지(전체로 맞출 때 정한다) */
  const ctlCol = useRef(false);
  const [, setTick] = useState(0);
  const raf = useRef(0);
  const propsRef = useRef(props);
  propsRef.current = props;

  const render = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      setTick((t) => t + 1);
    });
  }, []);

  const fitScale = () => {
    const { w, h } = size.current;
    if (!w || !h || !W || !H) return 1;
    const r = room();
    return Math.min((w - r.w) / W, (h - r.h) / H) * 0.96;
  };
  /**
   * 전체 보기에서 확대 단추에 비켜 주는 자리 — 단추가 방이나 핀을 덮으면 그 핀을 누를 수 없다(2026-12-31 평가).
   * 아래에 눕힌 것과 오른쪽에 세운 것 가운데 도면이 더 크게 나오는 쪽
   */
  const room = () => {
    const { w, h } = size.current;
    if (props.under) return { w: 0, h: 0 };
    const row = Math.min(w / W, (h - CTL_ROW) / H);
    const col = Math.min((w - CTL_COL) / W, h / H);
    return col > row ? { w: CTL_COL, h: 0 } : { w: 0, h: CTL_ROW };
  };
  const limits = () => {
    const f = fitScale();
    return { min: f * 0.5, max: Math.max(4, f * 8) };
  };

  const fit = useCallback(() => {
    const { w, h } = size.current;
    const s = fitScale();
    const r = room();
    ctlCol.current = r.w > 0;
    view.current = { s, tx: (w - r.w - W * s) / 2, ty: (h - r.h - H * s) / 2 };
    whole.current = true;
    render();
  }, [W, H, render]);

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      const v = view.current;
      const { min, max } = limits();
      const ns = Math.min(max, Math.max(min, v.s * factor));
      const k = ns / v.s;
      view.current = { s: ns, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
      whole.current = false;
      render();
    },
    [render, W, H],
  );

  // 크기 재기 + 처음 한 번 맞춤
  useLayoutEffect(() => {
    const el = boxRef.current!;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const was = size.current;
      const changed = r.width !== was.w || r.height !== was.h;
      size.current = { w: r.width, h: r.height };
      if (r.width && r.height && fitted.current !== (props.resetKey ?? '')) {
        fitted.current = props.resetKey ?? '';
        fit();
      } else if (changed && r.width && r.height) {
        // 휴대폰을 돌리면 칸 모양이 바뀐다 → 전체를 보고 있었으면 다시 전체로, 확대해 보던 중이면 보던 가운데 그대로.
        // 높이만 바뀔 때는 그대로 둔다 — 「핀 놓고 사진 찍기」를 누르는 순간 도면이 움직이면 엉뚱한 곳을 누른다
        if (r.width !== was.w) {
          if (whole.current) return fit();
          const v = view.current;
          view.current = { ...v, tx: v.tx + (r.width - was.w) / 2, ty: v.ty + (r.height - was.h) / 2 };
        }
        render();
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.resetKey, fit, render]);

  // 핀으로 이동
  useEffect(() => {
    const f = props.focus;
    if (!f) return;
    const pin = propsRef.current.pins.find((p) => p.id === f.id);
    if (!pin) return;
    const { w, h } = size.current;
    const { max } = limits();
    if (f.keep) {
      const v = view.current;
      const px = v.tx + pin.x * W * v.s;
      const py = v.ty + pin.y * H * v.s;
      if (px >= PIN_HIT && px <= w - PIN_HIT && py >= PIN_HIT && py <= h - PIN_HIT) return;
    }
    const s = f.keep ? view.current.s : Math.min(max, Math.max(view.current.s, fitScale() * 2.5));
    view.current = { s, tx: w / 2 - pin.x * W * s, ty: h / 2 - pin.y * H * s };
    whole.current = false;
    render();
  }, [props.focus?.nonce]);

  // 손가락·마우스
  useEffect(() => {
    const el = boxRef.current!;
    const pts = new Map<number, { x: number; y: number }>();
    let gesture: { x0: number; y0: number; t0: number; moved: boolean; multi: boolean } | null = null;
    let lastTap: { x: number; y: number; t: number } | null = null;
    const local = (e: PointerEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* 끌다가 칸 밖으로 나가도 계속 받으려는 것 — 안 되어도 동작에는 지장 없음 */
      }
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 1) gesture = { x0: p.x, y0: p.y, t0: performance.now(), moved: false, multi: false };
      else if (gesture) gesture.multi = true;
    };
    const onMove = (e: PointerEvent) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const p = local(e);
      if (pts.size === 1) {
        if (gesture && !gesture.moved && Math.hypot(p.x - gesture.x0, p.y - gesture.y0) > TAP_SLOP) gesture.moved = true;
        const v = view.current;
        view.current = { ...v, tx: v.tx + (p.x - prev.x), ty: v.ty + (p.y - prev.y) };
        if (gesture?.moved) whole.current = false;
        pts.set(e.pointerId, p);
        render();
        return;
      }
      if (pts.size === 2) {
        const [a, b] = [...pts.entries()];
        const other = a[0] === e.pointerId ? b[1] : a[1];
        const prevMid = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
        const prevDist = Math.hypot(prev.x - other.x, prev.y - other.y) || 1;
        const mid = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
        const dist = Math.hypot(p.x - other.x, p.y - other.y) || 1;
        pts.set(e.pointerId, p);
        const v = view.current;
        view.current = { ...v, tx: v.tx + (mid.x - prevMid.x), ty: v.ty + (mid.y - prevMid.y) };
        zoomAt(mid.x, mid.y, dist / prevDist);
        return;
      }
      pts.set(e.pointerId, p);
    };
    const tap = (px: number, py: number) => {
      const pr = propsRef.current;
      const v = view.current;
      let best: { id: string; d: number } | null = null;
      for (const pin of pr.pins) {
        const d = Math.hypot(v.tx + pin.x * W * v.s - px, v.ty + pin.y * H * v.s - py);
        if (d <= PIN_HIT && (!best || d < best.d)) best = { id: pin.id, d };
      }
      if (pr.placing) {
        const ix = (px - v.tx) / v.s / W;
        const iy = (py - v.ty) / v.s / H;
        if (ix < 0 || ix > 1 || iy < 0 || iy > 1) return;
        if (best && pr.onPlaceOnPin) pr.onPlaceOnPin(best.id, ix, iy);
        else pr.onPlace?.(ix, iy);
        return;
      }
      if (best) {
        lastTap = null;
        pr.onPinTap?.(best.id);
        return;
      }
      const now = performance.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(px - lastTap.x, py - lastTap.y) < 30) {
        lastTap = null;
        zoomAt(px, py, 2);
      } else lastTap = { x: px, y: py, t: now };
    };
    const onUp = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e);
      pts.delete(e.pointerId);
      if (gesture && pts.size === 0) {
        const g = gesture;
        gesture = null;
        if (!g.multi && !g.moved && performance.now() - g.t0 < 800) tap(p.x, p.y);
      }
    };
    const onCancel = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size === 0) gesture = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      zoomAt(p.x, p.y, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    const stop = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', stop);
    // 손가락을 떼면 브라우저가 같은 자리에 마우스 누름을 한 번 더 만든다. 그사이 기록 창·분류 화면이 떠 있으면
    // 그 화면의 단추가 눌린다(사진이 열리거나 엉뚱한 분류가 골라짐 — 2026-12-16) → 도면에서는 만들지 않게
    el.addEventListener('touchend', stop, { passive: false });
    el.addEventListener('contextmenu', stop);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', stop);
      el.removeEventListener('touchend', stop);
      el.removeEventListener('contextmenu', stop);
    };
  }, [W, H, zoomAt, render]);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const v = view.current;
  const center = () => ({ x: size.current.w / 2, y: size.current.h / 2 });
  const plan = (
    <>
      <div ref={boxRef} class={`plan${props.placing ? ' placing' : ''}`} role="application" aria-label={props.label}>
        <img
          class="sheet"
          src={props.src}
          alt=""
          draggable={false}
          style={{ width: `${W}px`, height: `${H}px`, transform: `translate(${v.tx}px, ${v.ty}px) scale(${v.s})` }}
        />
        {props.pins.map((p) => p.look && <Fan key={`fan-${p.id}`} {...p.look} left={v.tx + p.x * W * v.s} top={v.ty + p.y * H * v.s} />)}
        {props.pins.map((p) => (
          <span
            key={p.id}
            class={`pin${p.kind === 'pano' ? ' pano' : ''}${p.hasPhoto ? '' : ' nophoto'}${p.id === props.selectedId ? ' selected' : ''}${p.id === props.movingId ? ' moving' : ''}`}
            style={{ left: `${v.tx + p.x * W * v.s}px`, top: `${v.ty + p.y * H * v.s}px` }}
            aria-label={`${p.kind === 'pano' ? '360 자리' : '핀'} ${p.label ?? p.number}`}
          >
            {p.label ?? p.number}
          </span>
        ))}
      </div>
      {props.hint && <div class={props.asking ? 'plan-say' : 'plan-hint'}>{props.hint}</div>}
    </>
  );
  const ctl = (
    <div class={`zoom-ctl${ctlCol.current ? ' col' : ''}`}>
      <button type="button" aria-label="확대" onClick={() => zoomAt(center().x, center().y, 1.6)}>
        +
      </button>
      <button type="button" aria-label="축소" onClick={() => zoomAt(center().x, center().y, 1 / 1.6)}>
        −
      </button>
      <button type="button" class="fit" aria-label="도면 전체 보기" onClick={fit}>
        전체 보기
      </button>
    </div>
  );
  if (props.under)
    return (
      <>
        <div class="plan-wrap dash-plan" data-testid={props.under.testid} style={{ aspectRatio: `${W} / ${H}` }}>
          {plan}
        </div>
        <div class="plan-under">
          <p>{props.under.note}</p>
          {ctl}
        </div>
      </>
    );
  return (
    <>
      {plan}
      {ctl}
    </>
  );
}
