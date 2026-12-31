/**
 * 앱 안 카메라: 큰 둥근 단추를 누를 때마다 한 장씩 바로 저장, 「다 찍었어요」로 닫는다.
 * 사진 번호와 갈 곳(층·핀)은 **셔터를 누른 순간** 정해 사진과 함께 다닌다(Shot) — 저장이 밀리거나 다시 저장하는 사이 층을 바꿔도 섞이지 않게.
 * 층 바꾸기·이 사진에 핀·핀 끝내기 같은 「바로 찍기」 동작은 FastCapture 가 정하고, 이 화면은 자리와 단추만 내준다.
 * 방향·화질 판단은 lib/camera.ts 맨 위 설명. 카메라를 못 열면 휴대폰 카메라 앱으로 찍는 길을 보여 준다.
 * 저장에 실패한 사진(또는 20초 넘게 저장이 안 끝나는 사진)은 버리지 않고 들고 있다가 「다시 저장」·「휴대폰에 내려받기」를 고르게 한다.
 * 그 전에는 「다 찍었어요」·안드로이드 「뒤로」 어느 것으로도 그냥 닫히지 않고, 버리려면 두 번 눌러야 한다
 * (내려받기를 눌러도 다 받아졌는지 앱은 모르므로 같음).
 * 화면이 꺼지거나 다른 앱에 다녀오면 카메라만 껐다가 돌아올 때 다시 켠다 — 찍던 층·핀·덮은 화면이 그대로(2026-12-31).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  bodyAngle,
  cameraErrorText,
  cameraFileName,
  clampZoom,
  digitalCrop,
  DIGITAL_ZOOM,
  digitalZoom,
  grabFrame,
  hardwareZoom,
  hwZoomValue,
  isBackCameraLabel,
  lensName,
  openBackCamera,
  openCameraById,
  screenAngle,
  shotRotation,
  signFrom,
  signOfScore,
  signScore,
  zoomChips,
  zoomLabel,
  type Quarter,
  type ZoomRange,
} from '../lib/camera';
import { useOnHidden } from '../hooks';
import { keepAwake } from '../lib/keepAwake';
import { clearShooting, markShooting } from '../lib/lastFloor';
import { newId, type PhotoTarget } from '../lib/db';
import { phoneSavePlace, saveFilesToPhone } from '../lib/phoneSave';
import { errorText, toast } from './ui';

/** 찍은 한 장 — 번호와 갈 곳은 셔터를 누른 순간의 것 */
export interface Shot {
  id: string;
  to: PhotoTarget;
  file: File;
  /** 찍을 때 같이 만든 작은 그림(못 만들었으면 null) */
  thumb: Blob | null;
}

interface Props {
  /** 위에 보일 이름: 「1층 · 핀 3번」 */
  label: string;
  /** 이름 아래 작은 줄(핀에 넣는 중일 때 층 이름) */
  sub?: string;
  /** 지금 찍는 사진이 갈 곳 */
  target: PhotoTarget;
  /** 한 장 저장(원본 먼저). 원본을 저장하지 못했을 때만 실패한다. */
  onShot(shot: Shot): Promise<void>;
  /** 핀에 넣는 중(위가 빨갛고 「핀 끝내기」) */
  onPinEnd?(): void;
  /** 방금 찍은 사진에 핀 — 그 사진 저장이 끝난 뒤에 부른다 */
  onPinLast?(shot: Pick<Shot, 'id' | 'to'>): void;
  /** 그 단추 이름(도면 없는 곳이면 「이 사진 기록하기」) */
  pinLabel?(to: PhotoTarget): string;
  /** 방금 사진이 이미 핀에 들어갔으면 보일 말(「핀 3에 넣음」) */
  lastNote?(id: string): string | null;
  /** 셔터 오른쪽 자리(층 바꾸기) */
  side?: ComponentChildren;
  /** 카메라를 켜 둔 채 위에 덮는 화면(층 고르기·도면·분류). 있는 동안 「뒤로」는 onCoverBack */
  cover?: ComponentChildren;
  onCoverBack?(): void;
  onClose(saved: number): void;
  /** 휴대폰 카메라 앱으로 찍기(이 단추 누름 안에서 불러야 열림) */
  onFallback(): void;
}

/** 센서 부호 점수(lib/camera.ts signScore) — 카메라를 다시 열어도 이어서 쓴다 */
let signScoreNow = 0;
/** 불을 켠 채 카메라를 닫았다 다시 열면 이어서 켠다(지하·기계실에서 핀마다 다시 누르지 않게). 오래 지난 것은 잊는다 */
let torchOnAt = 0;
const TORCH_KEEP_MS = 20 * 60_000;
/** 이보다 오래 자리를 비웠다 돌아오면 카메라를 다시 켜지 않고 닫는다(다음 날 열었는데 카메라가 켜지지 않게) */
const AWAY_MAX_MS = 30 * 60_000;
/** 켜 달라고 했는데 이만큼 답이 없으면 「다시 켜기」를 보인다(늦게라도 켜지면 그대로 쓴다) */
const OPEN_WAIT_MS = 10_000;
/** 1초마다 보아 이만큼 잇달아 새 장면이 없으면 멈춘 것으로 본다(검거나 멈춘 화면을 찍지 않게). 시각 차이로 재면 큰 사진을 뜨느라 잠깐 버벅인 것도 멈춘 것이 된다 */
const FROZEN_TICKS = 3;
/** 한꺼번에 뜨는 사진(큰 그림이 메모리에 있는 동안)과 저장을 기다리는 사진까지 — 이보다 밀리면 잠깐 쉬었다 받는다 */
const MAX_GRABBING = 3;
const MAX_WAITING = 10;
/** 저장이 이만큼 넘게 안 끝나면 「저장 못 한 사진」처럼 내려받기를 보여 준다 */
const SAVE_WAIT_MS = 20_000;

const spotKey = (to: PhotoTarget): string => `${to.sheetId}|${to.pinId ?? ''}`;

export function LiveCamera(props: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** 카메라를 켤 때마다 하나씩 는다 — 늦게 켜진 옛 카메라를 가려 끄려고 */
  const openNo = useRef(0);
  /** 화면이 꺼지거나 다른 앱으로 간 시각(보고 있으면 0) */
  const awayAt = useRef(0);
  /** 켜는 중(「한 번 더」를 기다리는 동안도) */
  const openingRef = useRef(false);
  /** 돌아오면 되돌릴 확대 배율 */
  const keepZoom = useRef<number | null>(null);
  /** 새 장면이 온 수와, 잇달아 안 온 횟수(0 이하 = 아직 모름) */
  const frames = useRef(0);
  const noFrame = useRef(0);
  /** 멈춘 화면이라 다시 켠 때 */
  const thawAt = useRef(-Infinity);
  /** 저장이 마지막으로 나아간 때 */
  const progressAt = useRef(0);
  /** 닫지 않았는데도 저장이 SAVE_WAIT_MS 넘게 멈춰 있음 */
  const [slow, setSlow] = useState(false);
  /** 몸체 각도(센서 값이 아직 없으면 null = 화면 그대로 찍음) */
  const bodyRef = useRef<Quarter | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  const lastUrlRef = useRef<string | null>(null);
  const [state, setState] = useState<'opening' | 'ready' | 'error'>('opening');
  const [message, setMessage] = useState('');
  /** 갈 곳마다 저장한 장수(층·핀을 바꾸면 그곳 것만 보인다) */
  const [saved, setSaved] = useState<Record<string, number>>({});
  const savedRef = useRef(0);
  const here = spotKey(props.target);
  /** 저장이 끝난 사진 번호(「이 사진에 핀」을 누를 수 있는지) */
  const savedIds = useRef(new Set<string>());
  /** 왼쪽 아래에 보이는 방금 사진 */
  const [last, setLast] = useState<Pick<Shot, 'id' | 'to'> | null>(null);
  const [pinWait, setPinWait] = useState(false);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [pending, setPending] = useState(0);
  const pendingRef = useRef(0);
  /** 그림을 뜨는 중인 수(저장을 기다리는 수는 pendingRef 에 같이 든다) */
  const grabbing = useRef(0);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const [flash, setFlash] = useState(0);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [closing, setClosing] = useState(false);
  const closedRef = useRef(false);
  // 저장 못 한 사진
  const failedRef = useRef<Shot[]>([]);
  const [failed, setFailed] = useState(0);
  const [failMsg, setFailMsg] = useState('');
  /** 카메라는 껐는데 저장 못 한 사진이 있어 닫지 못하고 기다리는 중 */
  const [stuck, setStuck] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [discardAsk, setDiscardAsk] = useState(false);
  /** 저장 중인 사진(저장이 멈춰 있으면 이것도 내려받게) */
  const pendingShotsRef = useRef(new Set<Shot>());
  const doneRef = useRef(false);
  const aliveRef = useRef(true);
  // 확대·축소(lib/camera.ts 「확대·축소」 설명)
  const stageRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<ZoomRange>(DIGITAL_ZOOM);
  const rangeRef = useRef<ZoomRange>(DIGITAL_ZOOM);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const torchRef = useRef(false);
  const hwBusyRef = useRef(false);
  const hwWantRef = useRef<number | null>(null);
  /** 이 카메라에서 자체 확대가 한 번이라도 된 배율(없으면 null) */
  const hwOkRef = useRef<number | null>(null);
  // 뒤쪽 렌즈가 여럿 보이면 바꾸기(넓게 찍기)
  const [lenses, setLenses] = useState<{ id: string; label: string }[]>([]);
  const [lensIdx, setLensIdx] = useState(0);

  const stop = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  /** 연 카메라를 화면에 붙인다(처음·렌즈 바꿀 때). 이미 닫혔으면 끄고 false. */
  const attach = async (stream: MediaStream, no: number): Promise<boolean> => {
    if (!aliveRef.current || closedRef.current || no !== openNo.current) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    streamRef.current = stream;
    const track = stream.getVideoTracks()[0] as MediaStreamTrack | undefined;
    track?.addEventListener('ended', () => {
      // 렌즈를 바꾸려고 끈 트랙은 무시
      if (closedRef.current || streamRef.current !== stream) return;
      setState('error');
      setMessage('카메라가 꺼졌어요.');
    });
    let caps: { torch?: boolean; zoom?: { min?: number; max?: number; step?: number } } | undefined;
    let cur: number | undefined;
    try {
      caps = track?.getCapabilities?.() as typeof caps;
      cur = (track?.getSettings?.() as { zoom?: number } | undefined)?.zoom;
    } catch {
      /* 능력을 못 읽는 브라우저 — 화면 확대만 */
    }
    torchRef.current = false;
    setTorch(caps?.torch ? false : null);
    if (caps?.torch && Date.now() - torchOnAt < TORCH_KEEP_MS) {
      // 켜지는 사이에 확대해도 같이 켜지게 먼저 켠 것으로 적어 둔다(확대가 불을 끄지 않게)
      torchRef.current = true;
      track!.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] }).then(
        () => {
          if (streamRef.current !== stream) return;
          torchOnAt = Date.now();
          setTorch(true);
        },
        () => {
          if (streamRef.current === stream) torchRef.current = false;
        },
      );
    }
    zoomRef.current = 1;
    setZoom(1);
    hwWantRef.current = null;
    hwOkRef.current = null;
    const hw = hardwareZoom(caps?.zoom, cur);
    rangeRef.current = hw ?? DIGITAL_ZOOM;
    setRange(rangeRef.current);
    const v = videoRef.current;
    if (!v) return false;
    v.srcObject = stream;
    await v.play().catch(() => undefined);
    // 돌아온 직후에는 켜졌어도 장면이 안 오는 휴대폰이 있다(아이폰) — 잠깐 기다린다
    for (let i = 0; i < 30 && track?.muted && streamRef.current === stream; i += 1) await new Promise((r) => setTimeout(r, 100));
    // 켜지는 사이에 화면이 꺼졌거나 다른 카메라로 바뀌었다
    if (streamRef.current !== stream) return false;
    openingRef.current = false;
    if (track?.muted || v.paused) {
      frozen();
      return false;
    }
    watchFrames(v, stream);
    // 화면 확대 범위는 영상 크기를 알고 나서(사진이 너무 작아지지 않게)
    if (!hw) {
      rangeRef.current = digitalZoom(v.videoWidth, v.videoHeight);
      setRange(rangeRef.current);
    }
    setState('ready');
    const z = keepZoom.current;
    keepZoom.current = null;
    if (z !== null) zoomToRef.current(z);
    return true;
  };

  /** 켜졌는데 장면이 안 온다 → 다시 켜는 단추(그 누름 안에서는 켜지는 휴대폰이 많다) */
  const frozen = () => {
    stop();
    setState('error');
    setMessage('카메라 화면이 멈췄어요.');
  };
  /** 새 장면이 오는지 센다(못 세는 브라우저면 0 그대로) */
  const watchFrames = (v: HTMLVideoElement, stream: MediaStream) => {
    frames.current = noFrame.current = 0;
    if (!('requestVideoFrameCallback' in v)) return;
    const on = () => {
      if (streamRef.current !== stream) return;
      frames.current += 1;
      noFrame.current = 0;
      v.requestVideoFrameCallback(on);
    };
    v.requestVideoFrameCallback(on);
    const t = setInterval(() => {
      if (streamRef.current !== stream) return clearInterval(t);
      if (frames.current) noFrame.current += 1;
    }, 1000);
  };
  const isFrozen = (v: HTMLVideoElement) => {
    const t = streamRef.current?.getVideoTracks()[0];
    return !t || t.readyState !== 'live' || v.paused || (frames.current ? noFrame.current >= FROZEN_TICKS : t.muted);
  };

  /** 카메라 자체 확대를 차례로(손가락을 움직이는 동안 마지막 값만) */
  const pushHwZoom = async () => {
    if (hwBusyRef.current) return;
    hwBusyRef.current = true;
    const stream = streamRef.current;
    try {
      while (hwWantRef.current !== null) {
        const want = hwWantRef.current;
        hwWantRef.current = null;
        const r = rangeRef.current;
        const track = stream?.getVideoTracks()[0];
        if (!r.hw || !track || streamRef.current !== stream) break;
        const set = { zoom: hwZoomValue(want, r), ...(torchRef.current ? { torch: true } : {}) };
        await track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });
        hwOkRef.current = want;
      }
    } catch {
      // 렌즈를 바꾸는 사이 옛 카메라에서 난 실패면 무시
      if (streamRef.current !== stream) return;
      hwWantRef.current = null;
      if (hwOkRef.current !== null) {
        // 앞서 된 적이 있으면 그 배율로 표시만 되돌린다(이 값 하나만 안 되는 것)
        zoomRef.current = hwOkRef.current;
        setZoom(hwOkRef.current);
        return;
      }
      // 처음부터 확대를 못 하는 기기면 화면 확대로(카메라 쪽은 1배로 되돌려 둠)
      const r = rangeRef.current;
      const track = stream?.getVideoTracks()[0];
      if (r.hw && track) track.applyConstraints({ advanced: [{ zoom: r.hw.base, ...(torchRef.current ? { torch: true } : {}) } as MediaTrackConstraintSet] }).catch(() => undefined);
      const v = videoRef.current;
      const d = v ? digitalZoom(v.videoWidth, v.videoHeight) : DIGITAL_ZOOM;
      rangeRef.current = d;
      setRange(d);
      const z = clampZoom(zoomRef.current, d);
      zoomRef.current = z;
      setZoom(z);
    } finally {
      hwBusyRef.current = false;
    }
  };

  const zoomTo = (z: number) => {
    const r = rangeRef.current;
    const nz = clampZoom(Math.round(z * 100) / 100, r);
    if (nz === zoomRef.current) return;
    zoomRef.current = nz;
    setZoom(nz);
    if (r.hw) {
      hwWantRef.current = nz;
      void pushHwZoom();
    }
  };
  const zoomToRef = useRef(zoomTo);
  zoomToRef.current = zoomTo;

  /** 뒤쪽 렌즈 목록(카메라 허락 뒤라야 이름이 보임) */
  const findLenses = async (stream: MediaStream) => {
    try {
      const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      if (all.some((d) => !d.label)) return;
      const back = all.filter((d) => isBackCameraLabel(d.label)).map((d) => ({ id: d.deviceId, label: d.label }));
      if (back.length < 2 || !aliveRef.current) return;
      const curId = (stream.getVideoTracks()[0]?.getSettings?.() as { deviceId?: string } | undefined)?.deviceId;
      setLenses(back);
      setLensIdx(Math.max(0, back.findIndex((l) => l.id === curId)));
    } catch {
      /* 목록을 못 읽으면 렌즈 바꾸기 없이 */
    }
  };

  const switchLens = async () => {
    if (state !== 'ready' || closing || closedRef.current || lenses.length < 2) return;
    const next = (lensIdx + 1) % lenses.length;
    let no = ++openNo.current;
    setState('opening');
    stop();
    try {
      if (await attach(await openCameraById(lenses[next].id), no)) setLensIdx(next);
    } catch {
      // 그사이 닫았거나 화면이 꺼졌으면 카메라를 다시 켜지 않는다
      if (!aliveRef.current || closedRef.current || no !== openNo.current) return;
      toast('그 렌즈를 열지 못했어요. 처음 렌즈로 돌아가요.', true);
      // 못 여는 렌즈는 목록에서 뺀다(다음 렌즈로 넘어갈 수 있게)
      const rest = lenses.filter((_, i) => i !== next);
      no = ++openNo.current;
      try {
        const s = await openBackCamera();
        if (await attach(s, no)) {
          const curId = (s.getVideoTracks()[0]?.getSettings?.() as { deviceId?: string } | undefined)?.deviceId;
          setLenses(rest.length > 1 ? rest : []);
          setLensIdx(Math.max(0, rest.findIndex((l) => l.id === curId)));
        }
      } catch (e) {
        if (!aliveRef.current || closedRef.current || no !== openNo.current) return;
        setState('error');
        setMessage(cameraErrorText(e));
      }
    }
  };

  /** 카메라 켜기(처음, 꺼진 뒤 「카메라 다시 켜기」, 돌아왔을 때). again = 못 켜면 잠깐 뒤 한 번 더(방금까지 다른 앱이 카메라를 쓰고 있었으면 바로는 안 열린다) */
  const open = (again = false) => {
    const no = ++openNo.current;
    openingRef.current = true;
    setState('opening');
    // 답이 없으면 기다리기만 하지 않게(처음 허락 창을 읽는 동안에도 뜰 수 있지만, 허락하면 바로 켜진다)
    setTimeout(() => {
      if (no !== openNo.current || !openingRef.current || !aliveRef.current || closedRef.current) return;
      setState('error');
      setMessage('카메라를 여는 데 오래 걸려요.');
    }, OPEN_WAIT_MS);
    // 돌아온 것이면 쓰던 렌즈로
    const lens = again && lenses.length > 1 ? lenses[lensIdx]?.id : undefined;
    (lens ? openCameraById(lens).catch(openBackCamera) : openBackCamera())
      .then(async (stream) => {
        if (await attach(stream, no)) void findLenses(stream);
      })
      .catch((e) => {
        if (!aliveRef.current || closedRef.current || no !== openNo.current) return;
        if (again) {
          setTimeout(() => {
            if (aliveRef.current && !closedRef.current && no === openNo.current) open();
          }, 800);
          return;
        }
        openingRef.current = false;
        setState('error');
        setMessage(cameraErrorText(e));
      });
  };

  // 덮은 화면(도면·분류)이 걷히면 카메라가 살아 있는지 본다 — 아이폰은 말로 적는 동안 카메라를 멈추기도 한다
  const covered = !!props.cover;
  const wasCovered = useRef(false);
  useEffect(() => {
    const back = wasCovered.current && !covered;
    wasCovered.current = covered;
    if (!back) return;
    const t = setTimeout(() => {
      if (closedRef.current || !aliveRef.current || awayAt.current || openingRef.current) return;
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended' || track.muted) {
        stop();
        open();
      } else if (videoRef.current?.paused) void videoRef.current.play().catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [covered]);

  useEffect(() => {
    aliveRef.current = true;
    open();
    const onMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      if (!g || g.x === null || g.y === null) return;
      signScoreNow = signScore(signScoreNow, signFrom(g.x, g.y, screenAngle()));
      const sign = signOfScore(signScoreNow);
      if (!sign) return;
      bodyRef.current = bodyAngle(g.x * sign, g.y * sign, bodyRef.current);
    };
    window.addEventListener('devicemotion', onMotion);
    // 카메라가 열린 동안 아이폰 사파리가 페이지 전체를 키우지 않게(두 손가락 확대는 미리 보기만)
    const noPageZoom = (e: Event) => e.preventDefault();
    document.addEventListener('gesturestart', noPageZoom);
    return () => {
      aliveRef.current = false;
      window.removeEventListener('devicemotion', onMotion);
      document.removeEventListener('gesturestart', noPageZoom);
      stop();
      if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
    };
  }, []);

  /** 찍는 중·저장 중인 사진이 모두 끝날 때까지(SAVE_WAIT_MS 넘으면 false) */
  const waitAll = async () => {
    const until = Date.now() + SAVE_WAIT_MS;
    while (pendingRef.current > 0) {
      if (Date.now() > until) return false;
      await Promise.race([queueRef.current, new Promise((r) => setTimeout(r, 500))]);
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  };

  const closeNow = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const out = () => propsRef.current.onClose(savedRef.current);
    if (!(history.state as { liveCamera?: boolean } | null)?.liveCamera) {
      out();
      return;
    }
    // 「뒤로」를 막으려고 넣어 둔 기록을 걷어 낸다(주소는 같아서 화면은 안 바뀜).
    // 걷어 낸 것이 끝난 뒤에 닫는다 — 닫으면서 층을 바꿔 주소를 고치면 「뒤로」와 엉킨다
    let called = false;
    const once = () => {
      if (called) return;
      called = true;
      window.removeEventListener('popstate', once);
      clearTimeout(t);
      out();
    };
    const t = setTimeout(once, 600);
    window.addEventListener('popstate', once);
    history.back();
  };

  const finish = async () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setClosing(true);
    stop();
    const allDone = await waitAll();
    if (!allDone || failedRef.current.length) {
      setClosing(false);
      setStuck(true);
      return;
    }
    closeNow();
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // 화면이 꺼지거나 다른 앱으로 넘어가면 카메라만 끄고 이 화면은 둔다(찍은 사진은 저장을 마저 끝냄).
  // 예전에는 여기서 닫아 버려, 주머니에 넣었다 꺼낼 때마다 「사진 찍기」를 다시 눌러야 했다
  useOnHidden(() => {
    if (closedRef.current || awayAt.current) return;
    awayAt.current = Date.now();
    openNo.current += 1;
    openingRef.current = false;
    keepZoom.current = streamRef.current && zoomRef.current !== 1 ? zoomRef.current : keepZoom.current;
    stop();
    setState('opening');
  });
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onBack = () => {
      const at = awayAt.current;
      if (!at || document.visibilityState !== 'visible') return;
      awayAt.current = 0;
      // 자리를 비운 동안은 저장도 멈춰 있었을 수 있다 — 지금부터 다시 센다
      progressAt.current = Date.now();
      if (closedRef.current || !aliveRef.current) return;
      if (Date.now() - at > AWAY_MAX_MS && !propsRef.current.cover) void finishRef.current();
      else openRef.current(true);
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('pageshow', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('pageshow', onBack);
    };
  }, []);

  // 찍는 동안 화면이 저절로 꺼지지 않게
  useEffect(() => keepAwake(), []);

  // 안드로이드 「뒤로」 = 「다 찍었어요」(저장 못 한 사진이 있으면 닫히지 않음). 주소가 같은 기록을 하나 넣어 두고 그것이 빠질 때 잡는다.
  useEffect(() => {
    const mark = { liveCamera: true };
    history.pushState(mark, '', location.href);
    const onPop = () => {
      if (doneRef.current) return;
      history.pushState(mark, '', location.href);
      // 덮은 화면이 있으면 그것만 닫는다
      if (propsRef.current.cover) propsRef.current.onCoverBack?.();
      else void finishRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // 두 손가락으로 벌리고 오므려 확대·축소(마우스는 휠). 한 손가락 누름은 그냥 지나간다.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const pts = new Map<number, { x: number; y: number }>();
    let start: { d: number; z: number } | null = null;
    const dist = () => {
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    };
    // 이 칸이 아닌 것(다시 쓰인 칸·단추)은 건드리지 않는다 — 손가락을 잡으면 단추 누름이 사라지므로
    const mine = (e: Event) => el.classList.contains('cam-stage') && !(e.target as Element | null)?.closest?.('button, a, input');
    const onDown = (e: PointerEvent) => {
      if (!mine(e)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* 못 잡아도 확대는 됨 */
      }
      if (pts.size === 2) start = { d: dist(), z: zoomRef.current };
    };
    const onMove = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && start) zoomToRef.current(start.z * (dist() / start.d));
    };
    const onUp = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) start = null;
    };
    const onWheel = (e: WheelEvent) => {
      if (!mine(e)) return;
      e.preventDefault();
      zoomToRef.current(zoomRef.current * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.002));
    };
    const stopGesture = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('lostpointercapture', onUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', stopGesture);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('lostpointercapture', onUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', stopGesture);
    };
  }, [stuck]);

  // 기다리던 저장이 다 끝나고 실패도 없으면 닫는다(「다시 저장」 뒤, 늦게 끝난 저장 뒤)
  useEffect(() => {
    if (stuck && pending === 0 && failed === 0) closeNow();
  }, [stuck, pending, failed]);

  const begin = () => {
    if (!pendingRef.current) progressAt.current = Date.now();
    pendingRef.current += 1;
    setPending(pendingRef.current);
  };
  const end = () => {
    pendingRef.current -= 1;
    progressAt.current = Date.now();
    setSlow(false);
    setPending(pendingRef.current);
  };
  // 저장이 멈춰 있으면 닫을 때까지 기다리지 않고 바로 알린다(모르고 계속 찍다가 앱이 꺼지면 다 사라진다)
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => {
      if (!awayAt.current && Date.now() - progressAt.current > SAVE_WAIT_MS) setSlow(true);
    }, 1000);
    return () => clearInterval(t);
  }, [pending > 0]);

  // 찍는 곳을 적어 둔다 — 휴대폰이 뒤에서 앱을 꺼 버린 뒤 다시 열 때 쓴다(FieldView)
  useEffect(() => markShooting({ ...props.target, waiting: pending + failed }), [here, pending, failed]);
  useEffect(() => clearShooting, []);

  /** 저장은 한 줄로 차례차례(원본 먼저 → 작은 그림). 실패하면 들고 있는다. */
  const enqueue = (shot: Shot) => {
    pendingShotsRef.current.add(shot);
    queueRef.current = queueRef.current
      .then(() => propsRef.current.onShot(shot))
      .then(() => {
        savedRef.current += 1;
        savedIds.current.add(shot.id);
        setSaved((m) => ({ ...m, [spotKey(shot.to)]: (m[spotKey(shot.to)] ?? 0) + 1 }));
      })
      .catch((e) => {
        failedRef.current.push(shot);
        setFailed(failedRef.current.length);
        setFailMsg(errorText(e));
        setDownloaded(false);
        setDiscardAsk(false);
        try {
          navigator.vibrate?.([120, 60, 120]);
        } catch {
          /* 진동 없는 기기 */
        }
      })
      .finally(() => {
        pendingShotsRef.current.delete(shot);
        end();
      });
  };

  const shoot = () => {
    const v = videoRef.current;
    if (!v || state !== 'ready' || closing || closedRef.current || covered) return;
    if (grabbing.current >= MAX_GRABBING || pendingRef.current >= MAX_WAITING) {
      toast('저장하는 중이에요. 잠깐만 기다렸다 눌러 주세요.');
      return;
    }
    if (isFrozen(v)) {
      const again = performance.now() - thawAt.current < 15_000;
      thawAt.current = performance.now();
      if (again) return frozen();
      toast('카메라가 멈춰 있어 다시 켜요. 켜지면 다시 찍어 주세요.', true);
      stop();
      open(true);
      return;
    }
    const ccw = shotRotation(bodyRef.current, screenAngle());
    // 화면 확대면 보이는 만큼만 잘라 찍는다(카메라 자체 확대면 들어온 그림이 이미 확대돼 있음)
    const crop = rangeRef.current.hw ? undefined : digitalCrop(v.clientWidth, v.clientHeight, v.videoWidth, v.videoHeight, zoomRef.current);
    const at = Date.now();
    const n = ++seqRef.current;
    // 번호와 갈 곳은 지금 정한다(아래 그림 뜨기·저장이 늦어도 그대로)
    const id = newId();
    const to: PhotoTarget = { sheetId: props.target.sheetId, pinId: props.target.pinId ?? null };
    begin();
    setFlash((f) => f + 1);
    try {
      navigator.vibrate?.(30);
    } catch {
      /* 진동 없는 기기 */
    }
    grabbing.current += 1;
    grabFrame(v, ccw, crop)
      .finally(() => (grabbing.current -= 1))
      .then(({ blob, thumb }) => {
        // 구석의 작은 칸에는 작은 그림(큰 사진을 통째로 열지 않게)
        const url = URL.createObjectURL(thumb ?? blob);
        if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
        lastUrlRef.current = url;
        setLastUrl(url);
        setLast({ id, to });
        // 위 begin() 은 저장이 끝날 때(enqueue 의 end) 함께 닫힌다
        enqueue({ id, to, file: new File([blob], cameraFileName(at, n), { type: 'image/jpeg', lastModified: at }), thumb });
      })
      .catch((e) => {
        end();
        toast(errorText(e), true);
      });
  };

  /** 방금 사진에 핀: 그 사진이 저장될 때까지 잠깐 기다렸다가 */
  const pinLast = async () => {
    if (!last || pinWait || closing || closedRef.current) return;
    setPinWait(true);
    const until = Date.now() + SAVE_WAIT_MS;
    while (!savedIds.current.has(last.id) && Date.now() < until && !failedRef.current.some((s) => s.id === last.id)) await new Promise((r) => setTimeout(r, 50));
    if (!aliveRef.current) return;
    setPinWait(false);
    if (closedRef.current) return;
    if (savedIds.current.has(last.id)) propsRef.current.onPinLast?.(last);
    else toast('이 사진은 아직 저장되지 않았어요. 저장된 뒤에 핀을 찍을 수 있어요.', true);
  };

  /** 저장 못 한 사진 다시 저장(갈 곳은 찍을 때 정한 그대로) */
  const retry = async () => {
    const shots = failedRef.current.splice(0);
    setFailed(0);
    setFailMsg('');
    for (const s of shots) {
      begin();
      enqueue(s);
    }
  };

  /**
   * 저장 못 한(또는 저장이 멈춘) 사진을 휴대폰에: 아이폰은 공유 창(「이미지 저장」 → 사진 앱), 그 밖은 「다운로드」 폴더로 한 장씩.
   * 다 받아졌는지는 앱이 알 수 없으므로 닫기는 여전히 두 번 누르게 한다.
   */
  const saveToPhone = async () => {
    const files = [...failedRef.current, ...pendingShotsRef.current].map((s) => s.file);
    if (!files.length) return;
    try {
      await saveFilesToPhone(files);
      setDownloaded(true);
      setDiscardAsk(false);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') toast(errorText(e), true);
    }
  };

  /** 휴대폰 카메라 앱으로(넓게 0.5×·광학 확대) — 찍은 사진 저장이 다 끝난 뒤에만. 이 누름 안에서 열어야 열린다. */
  const openPhoneCamera = () => {
    if (pendingRef.current > 0 || failedRef.current.length || closedRef.current) return;
    closedRef.current = true;
    doneRef.current = true;
    stop();
    props.onFallback();
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      // 확대를 함께 넣어 둔다(기기에 따라 조건을 새로 주면 앞서 준 확대가 풀릴 수 있어서)
      const r = rangeRef.current;
      const set = { torch: !torch, ...(r.hw ? { zoom: hwZoomValue(zoomRef.current, r) } : {}) };
      await track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });
      torchRef.current = !torch;
      torchOnAt = torch ? 0 : Date.now();
      setTorch(!torch);
    } catch {
      toast('불을 켜지 못했어요.', true);
    }
  };

  // 저장 안 된 사진 수(닫으려고 기다리는 중이면 아직 저장 중인 것도)
  const waiting = stuck || slow ? pending : 0;
  const unsaved = failed + waiting;
  const failBox =
    unsaved > 0 ? (
      <div class="cam-fail" role="alert">
        {failed > 0 && (
          <p>
            <b>사진 {failed}장을 저장하지 못했어요.</b> {failMsg}
          </p>
        )}
        {waiting > 0 && (
          <p>
            <b>사진 {waiting}장이 아직 저장 중이에요.</b> 오래 걸리면 휴대폰에 내려받아 두세요.{stuck ? ' 저장이 끝나면 저절로 닫혀요.' : ''}
          </p>
        )}
        <div class="cam-fail-btns">
          {failed > 0 && (
            <button class="btn btn-primary" type="button" onClick={() => void retry()} disabled={pending > 0}>
              다시 저장
            </button>
          )}
          <button class="btn btn-secondary" type="button" onClick={() => void saveToPhone()}>
            휴대폰에 내려받기
          </button>
        </div>
        {downloaded && (
          <p class="small">
            휴대폰({phoneSavePlace()})에 {unsaved}장이 다 있는지 확인해 주세요. 나중에 「앨범에서 사진 넣기」로 이 기록에 넣을 수 있어요.
          </p>
        )}
        {stuck &&
          (discardAsk ? (
            <button class={downloaded ? 'btn btn-secondary' : 'btn btn-danger'} type="button" onClick={closeNow}>
              {downloaded ? `받은 ${unsaved}장을 휴대폰에서 확인했어요 — 닫기` : `정말 버리고 닫기(${unsaved}장 사라짐)`}
            </button>
          ) : (
            <button class="link" type="button" onClick={() => setDiscardAsk(true)}>
              {downloaded ? '닫기' : '저장하지 않고 닫기'}
            </button>
          ))}
      </div>
    ) : null;

  if (stuck)
    return (
      <div class="cam" role="dialog" aria-modal="true" aria-label="저장 못 한 사진">
        <div class="cam-top">
          <span class="cam-title">
            {props.label}
            <span class="cam-count num">{saved[here] ? ` · ${saved[here]}장 저장됨` : ''}</span>
          </span>
        </div>
        <div class="cam-view">{failBox}</div>
      </div>
    );

  const count = (
    <span class="cam-count num" aria-live="polite">
      {saved[here] ? ` · ${saved[here]}장 저장됨` : ''}
      {pending ? ' · 저장 중…' : ''}
    </span>
  );
  const lastNote = last ? (props.lastNote?.(last.id) ?? null) : null;
  return (
    <>
    <div class="cam" role="dialog" aria-modal="true" aria-label="사진 여러 장 찍기" inert={covered}>
      <div class={`cam-top${props.onPinEnd ? ' pin-mode' : ''}`}>
        <span class="cam-title">
          {props.label}
          {props.sub ? (
            <span class="cam-sub">
              {props.sub}
              {count}
            </span>
          ) : (
            count
          )}
        </span>
        {props.onPinEnd ? (
          <button class="btn cam-pin-end" type="button" onClick={props.onPinEnd} disabled={closing}>
            핀 끝내기
          </button>
        ) : (
          <button class="btn btn-primary" type="button" onClick={() => void finish()} disabled={closing}>
            {closing ? '저장 중…' : pending || failed || Object.values(saved).some(Boolean) ? '다 찍었어요' : '닫기'}
          </button>
        )}
      </div>
      <div class="cam-view">
        {/* key: 「저장 못 한 사진」 화면으로 바뀔 때 이 칸(손가락 잡기가 붙은 칸)이 안내 상자로 다시 쓰이지 않게 */}
        <div class="cam-stage" key="stage" ref={stageRef}>
          <video ref={videoRef} autoplay playsInline muted style={!range.hw && zoom > 1 ? { transform: `scale(${zoom})` } : undefined} />
        </div>
        {state === 'ready' && zoom !== 1 && (
          <span class="cam-zoom-now num" data-testid="cam-zoom-now">
            {zoomLabel(zoom)}
            {!range.hw && zoom > 1 ? ' 화면 확대' : ''}
          </span>
        )}
        {state === 'ready' && !range.hw && zoom > 1 && <span class="cam-warn">화면 확대는 사진이 작아져요</span>}
        {flash > 0 && <div key={flash} class="cam-flash" />}
        {/* 갈 곳이 바뀌면 크게 한 번 보여 준다(어느 층에 들어가는지 헷갈리지 않게) */}
        {state === 'ready' && !covered && (
          <span key={here} class={`cam-spot${props.onPinEnd ? ' pin-mode' : ''}`} aria-hidden="true">
            {props.label}
          </span>
        )}
        {state === 'opening' && <p class="cam-msg">카메라를 여는 중…</p>}
        {state === 'error' && (
          <div class="cam-msg">
            <p>{message}</p>
            <button class="btn btn-primary" type="button" onClick={() => (stop(), open())} disabled={closing}>
              카메라 다시 켜기
            </button>
            <button class="btn btn-secondary" type="button" onClick={props.onFallback} disabled={pending > 0 || failed > 0}>
              휴대폰 카메라 앱으로 찍기
            </button>
            {(pending > 0 || failed > 0) && <p class="small">찍은 사진 저장이 끝나면 누를 수 있어요.</p>}
          </div>
        )}
        {failBox}
      </div>
      {state === 'ready' && (
        <div class="cam-zoom" role="group" aria-label="확대·축소">
          {zoomChips(range).map((z) => (
            <button
              key={z}
              type="button"
              class="cam-chip num"
              aria-pressed={Math.abs(zoom - z) < 0.05}
              aria-label={z < 1 ? `넓게 ${zoomLabel(z)}` : `${zoomLabel(z)} 확대`}
              onClick={() => zoomTo(z)}
            >
              {zoomLabel(z)}
            </button>
          ))}
          {lenses.length > 1 && (
            <button type="button" class="cam-chip cam-lens" aria-label="렌즈 바꾸기" onClick={() => void switchLens()}>
              렌즈 {lensIdx + 1}/{lenses.length}
              {lensName(lenses[lensIdx]?.label ?? '') ? ` ${lensName(lenses[lensIdx].label)}` : ''}
            </button>
          )}
          {torch !== null && (
            <button class="cam-torch" type="button" aria-pressed={torch} onClick={toggleTorch}>
              {torch ? '불 끄기' : '불 켜기'}
            </button>
          )}
        </div>
      )}
      <div class="cam-bottom">
        <span class="cam-left">
          <span class="cam-last">{lastUrl ? <img src={lastUrl} alt="방금 찍은 사진" /> : null}</span>
          {lastNote ? (
            <span class="cam-note">{lastNote}</span>
          ) : (
            last &&
            props.onPinLast &&
            !last.to.pinId && (
              <button class="cam-btn" type="button" onClick={() => void pinLast()} disabled={pinWait || closing}>
                {pinWait ? '저장 중…' : (props.pinLabel?.(last.to) ?? '이 사진에 핀')}
              </button>
            )
          )}
        </span>
        <button class="cam-shutter" type="button" aria-label="찍기" onClick={shoot} disabled={state !== 'ready' || closing}>
          <span />
        </button>
        <span class="cam-side">
          <button class="cam-link cam-app" type="button" onClick={openPhoneCamera} disabled={pending > 0 || failed > 0 || closing || state === 'opening'}>
            휴대폰 카메라{'\u00a0'}앱
          </button>
        </span>
      </div>
      {/* 층 바꾸기는 셔터 옆이 아니라 맨 아래 줄에 — 셔터를 누르려다 층이 바뀌면 사진이 다른 층에 들어간다(2026-12-31 평가) */}
      <div class="cam-foot">{props.side}</div>
    </div>
    {props.cover}
    </>
  );
}
