/**
 * 360 사진 돌려 보기 + 가운데 자르는 칸(2026-12-30). 자리를 고를 때는 칸 없이 돌려 보기만(plain, 2026-12-31). 돌리는 부품은 Pannellum(MIT, src/vendor/pannellum) — 이 화면을 열 때만 불러온다.
 * 보안 규칙(CSP)이 그림 주소 읽기를 막으므로 주소 대신 캔버스를 넘긴다.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { panoCanvas } from '../lib/panoImage';
import { frameHfov, type Look } from '../lib/panoView';
import type { PannellumViewer } from '../vendor/pannellum/pannellum.js';
import { isTouchOnly } from './ui';
import '../vendor/pannellum/pannellum.css';

/** 자르는 칸 = 보통 사진 비율(휴대폰 사진과 같음) */
export const FRAME = 4 / 3;
const START_HFOV = 85;

/** 화면 크기에 맞춘 칸(그림에서 정한 대로 세로 84%) */
const frameOf = (w: number, h: number) => {
  const width = Math.min(w * 0.9, h * 0.84 * FRAME);
  return { width, height: width / FRAME };
};

export interface StageHandle {
  /** 지금 자르는 칸이 보는 곳 */
  frame(): Look;
  turn(yaw: number): void;
  /** 지금 보는 쪽에서 이만큼(오른쪽이 +) */
  spin(deg: number): void;
  /** 1보다 작으면 크게, 크면 작게 */
  zoom(k: number): void;
}

/** 돌리기·키우기 단추 — 끌어서 돌리는 것을 모르는 분도 돌려 보게(2026-12-31) */
export function StageButtons(props: { stage: { current: StageHandle | null }; ready: boolean }) {
  const { stage, ready } = props;
  return (
    <div class="zoom-ctl" role="group" aria-label="360 사진 돌리기">
      <button type="button" class="fit" aria-label="왼쪽으로 돌리기" disabled={!ready} onClick={() => stage.current?.spin(-45)}>
        ‹ 왼쪽
      </button>
      <button type="button" class="fit" aria-label="오른쪽으로 돌리기" disabled={!ready} onClick={() => stage.current?.spin(45)}>
        오른쪽 ›
      </button>
      <button type="button" aria-label="확대" disabled={!ready} onClick={() => stage.current?.zoom(1 / 1.3)}>
        +
      </button>
      <button type="button" aria-label="축소" disabled={!ready} onClick={() => stage.current?.zoom(1.3)}>
        −
      </button>
    </div>
  );
}

export function PanoStage(props: {
  blob: Blob;
  size: { width: number; height: number };
  /** 자르는 칸 없이 돌려 보기만 */
  plain?: boolean;
  /** 처음 보이는 쪽 */
  start?: number;
  onReady(h: StageHandle): void;
  onLook?(yaw: number, hfov: number): void;
  onError(text: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const viewer = useRef<PannellumViewer | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const measure = () => {
      const r = box.current!.getBoundingClientRect();
      setArea({ w: r.width, h: r.height });
      viewer.current?.resize();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    let raf = 0;
    let canvas: HTMLCanvasElement | null = null;
    setReady(false);
    (async () => {
      await import('../vendor/pannellum/pannellum.js');
      canvas = await panoCanvas(props.blob, props.size, isTouchOnly() || props.plain ? 4096 : undefined);
      // 멈춘 그림이라고 적어 둔다 → 돌릴 때마다 큰 그림을 그래픽 메모리에 다시 올리지 않는다(부품에서 고친 한 곳)
      (canvas as HTMLCanvasElement & { still?: boolean }).still = true;
      if (!alive) return void (canvas.width = canvas.height = 0);
      const v = window.pannellum!.viewer(el.current!, {
        type: 'equirectangular',
        panorama: canvas,
        dynamic: true,
        autoLoad: true,
        yaw: props.start ?? 0,
        pitch: 0,
        hfov: START_HFOV,
        minHfov: 25,
        maxHfov: 110,
        showControls: false,
        keyboardZoom: false,
        compass: false,
        strings: { loadingLabel: '', genericWebGLError: '이 PC에서는 360 사진을 돌려 볼 수 없어요.', unknownError: '사진을 열지 못했어요.' },
      });
      viewer.current = v;
      v.on('error', (e) => alive && cb.current.onError(String(e ?? '사진을 열지 못했어요.')));
      v.on('load', () => {
        // 움직이는 그림이 아니다 → 한 번만 올리고 멈춘다
        v.setUpdate(false);
        if (!alive) return;
        setReady(true);
        const size = () => box.current!.getBoundingClientRect();
        cb.current.onReady({
          frame: () => {
            const r = size();
            return { yaw: v.getYaw(), pitch: v.getPitch(), hfov: frameHfov(v.getHfov(), frameOf(r.width, r.height).width / r.width) };
          },
          turn: (yaw) => v.setYaw(yaw, false),
          spin: (deg) => v.setYaw(v.getYaw() + deg, 200),
          zoom: (k) => v.setHfov(Math.min(110, Math.max(25, v.getHfov() * k)), 200),
        });
        let last = '';
        const watch = () => {
          raf = requestAnimationFrame(watch);
          const now = `${Math.round(v.getYaw())}|${Math.round(v.getHfov())}`;
          if (now === last) return;
          last = now;
          box.current!.dataset.yaw = String(Math.round(v.getYaw()));
          cb.current.onLook?.(v.getYaw(), v.getHfov());
        };
        watch();
      });
      // 캔버스를 넘기면 이것을 불러야 열리기 시작한다. 위에서 알림(load·error)을 다 걸어 둔 뒤에 부른다
      v.setUpdate(true);
    })().catch(() => alive && cb.current.onError('사진을 열지 못했어요. 이 PC의 메모리가 모자랄 수 있어요. 다른 창을 닫고 다시 열어 주세요.'));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      try {
        viewer.current?.destroy();
      } catch {
        /* 아직 다 안 열렸으면 치울 것도 없다 */
      }
      viewer.current = null;
      if (canvas) canvas.width = canvas.height = 0;
    };
  }, [props.blob]);

  const f = frameOf(area.w, area.h);
  return (
    <div class="pano-stage" ref={box} data-testid="pano-stage" data-ready={ready}>
      <div class="pano-pnlm" ref={el} />
      {!ready && <p class="pano-wait">360 사진 여는 중…</p>}
      {ready && !props.plain && f.width > 0 && (
        <div class="pano-frame" data-testid="pano-frame" style={{ width: `${f.width}px`, height: `${f.height}px`, left: `${(area.w - f.width) / 2}px`, top: `${(area.h - f.height) / 2}px` }}>
          <i class="tl" />
          <i class="tr" />
          <i class="bl" />
          <i class="br" />
        </div>
      )}
    </div>
  );
}
