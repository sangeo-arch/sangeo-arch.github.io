/**
 * 앱 안 카메라: 큰 둥근 단추를 누를 때마다 한 장씩 바로 저장, 「다 찍었어요」로 닫는다.
 * 방향·화질 판단은 lib/camera.ts 맨 위 설명. 카메라를 못 열면 휴대폰 카메라 앱으로 찍는 길을 보여 준다.
 * 저장에 실패한 사진(또는 20초 넘게 저장이 안 끝나는 사진)은 버리지 않고 들고 있다가 「다시 저장」·「휴대폰에 내려받기」를 고르게 한다.
 * 그 전에는 「다 찍었어요」·안드로이드 「뒤로」·다른 앱으로 넘어가기 어느 것으로도 그냥 닫히지 않고, 버리려면 두 번 눌러야 한다
 * (내려받기를 눌러도 다 받아졌는지 앱은 모르므로 같음).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  bodyAngle,
  cameraErrorText,
  cameraFileName,
  grabFrame,
  openBackCamera,
  screenAngle,
  shotRotation,
  signFrom,
  signOfScore,
  signScore,
  type Quarter,
} from '../lib/camera';
import { useOnHidden } from '../hooks';
import { errorText, toast } from './ui';

interface Props {
  /** 위에 보일 이름: 「1층 · 핀 3번」 */
  label: string;
  /** 한 장 저장(원본 먼저). 원본을 저장하지 못했을 때만 실패한다. */
  onShot(file: File): Promise<void>;
  onClose(saved: number): void;
  /** 휴대폰 카메라 앱으로 찍기(이 단추 누름 안에서 불러야 열림) */
  onFallback(): void;
}

/** 센서 부호 점수(lib/camera.ts signScore) — 카메라를 다시 열어도 이어서 쓴다 */
let signScoreNow = 0;
/** 저장이 이만큼 넘게 안 끝나면 「저장 못 한 사진」처럼 내려받기를 보여 준다 */
const SAVE_WAIT_MS = 20_000;

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function download(f: File) {
  const url = URL.createObjectURL(f);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function LiveCamera(props: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** 몸체 각도(센서 값이 아직 없으면 null = 화면 그대로 찍음) */
  const bodyRef = useRef<Quarter | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  const lastUrlRef = useRef<string | null>(null);
  const [state, setState] = useState<'opening' | 'ready' | 'error'>('opening');
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(0);
  const savedRef = useRef(0);
  const [pending, setPending] = useState(0);
  const pendingRef = useRef(0);
  const [lastUrl, setLastUrl] = useState<string | null>(null);
  const [flash, setFlash] = useState(0);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [closing, setClosing] = useState(false);
  const closedRef = useRef(false);
  // 저장 못 한 사진
  const failedRef = useRef<File[]>([]);
  const [failed, setFailed] = useState(0);
  const [failMsg, setFailMsg] = useState('');
  /** 카메라는 껐는데 저장 못 한 사진이 있어 닫지 못하고 기다리는 중 */
  const [stuck, setStuck] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [discardAsk, setDiscardAsk] = useState(false);
  /** 저장 중인 사진(저장이 멈춰 있으면 이것도 내려받게) */
  const pendingFilesRef = useRef(new Set<File>());
  const doneRef = useRef(false);

  const stop = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  useEffect(() => {
    let alive = true;
    openBackCamera()
      .then(async (stream) => {
        if (!alive || closedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0] as MediaStreamTrack | undefined;
        track?.addEventListener('ended', () => {
          if (closedRef.current) return;
          setState('error');
          setMessage('카메라가 꺼졌어요. 「다 찍었어요」로 닫고 다시 열어 주세요.');
        });
        try {
          if ((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch(false);
        } catch {
          /* 불 켜기 없는 기기 */
        }
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play().catch(() => undefined);
        setState('ready');
      })
      .catch((e) => {
        if (!alive) return;
        setState('error');
        setMessage(cameraErrorText(e));
      });
    const onMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      if (!g || g.x === null || g.y === null) return;
      signScoreNow = signScore(signScoreNow, signFrom(g.x, g.y, screenAngle()));
      const sign = signOfScore(signScoreNow);
      if (!sign) return;
      bodyRef.current = bodyAngle(g.x * sign, g.y * sign, bodyRef.current);
    };
    window.addEventListener('devicemotion', onMotion);
    return () => {
      alive = false;
      window.removeEventListener('devicemotion', onMotion);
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
    // 「뒤로」를 막으려고 넣어 둔 기록을 걷어 낸다(주소는 같아서 화면은 안 바뀜)
    if ((history.state as { liveCamera?: boolean } | null)?.liveCamera) history.back();
    props.onClose(savedRef.current);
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

  // 다른 앱으로 넘어가면 카메라를 끄고 닫는다(찍은 사진은 저장을 마저 끝냄, 실패한 사진이 있으면 돌아왔을 때 고르게)
  useOnHidden(() => {
    void finishRef.current();
  });

  // 안드로이드 「뒤로」 = 「다 찍었어요」(저장 못 한 사진이 있으면 닫히지 않음). 주소가 같은 기록을 하나 넣어 두고 그것이 빠질 때 잡는다.
  useEffect(() => {
    const mark = { liveCamera: true };
    history.pushState(mark, '', location.href);
    const onPop = () => {
      if (doneRef.current) return;
      history.pushState(mark, '', location.href);
      void finishRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // 기다리던 저장이 다 끝나고 실패도 없으면 닫는다(「다시 저장」 뒤, 늦게 끝난 저장 뒤)
  useEffect(() => {
    if (stuck && pending === 0 && failed === 0) closeNow();
  }, [stuck, pending, failed]);

  const begin = () => {
    pendingRef.current += 1;
    setPending(pendingRef.current);
  };
  const end = () => {
    pendingRef.current -= 1;
    setPending(pendingRef.current);
  };

  /** 저장은 한 줄로 차례차례(원본 먼저 → 작은 그림). 실패하면 들고 있는다. */
  const enqueue = (file: File) => {
    pendingFilesRef.current.add(file);
    queueRef.current = queueRef.current
      .then(() => props.onShot(file))
      .then(() => {
        savedRef.current += 1;
        setSaved(savedRef.current);
      })
      .catch((e) => {
        failedRef.current.push(file);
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
        pendingFilesRef.current.delete(file);
        end();
      });
  };

  const shoot = () => {
    const v = videoRef.current;
    if (!v || state !== 'ready' || closing || closedRef.current) return;
    if (pendingRef.current >= 3) {
      toast('저장하는 중이에요. 잠깐만 기다렸다 눌러 주세요.');
      return;
    }
    const ccw = shotRotation(bodyRef.current, screenAngle());
    const at = Date.now();
    const n = ++seqRef.current;
    begin();
    setFlash((f) => f + 1);
    try {
      navigator.vibrate?.(30);
    } catch {
      /* 진동 없는 기기 */
    }
    grabFrame(v, ccw)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
        lastUrlRef.current = url;
        setLastUrl(url);
        // 위 begin() 은 저장이 끝날 때(enqueue 의 end) 함께 닫힌다
        enqueue(new File([blob], cameraFileName(at, n), { type: 'image/jpeg', lastModified: at }));
      })
      .catch((e) => {
        end();
        toast(errorText(e), true);
      });
  };

  /** 저장 못 한 사진 다시 저장 */
  const retry = async () => {
    const files = failedRef.current.splice(0);
    setFailed(0);
    setFailMsg('');
    for (const f of files) {
      begin();
      enqueue(f);
    }
  };

  /**
   * 저장 못 한(또는 저장이 멈춘) 사진을 휴대폰에: 아이폰은 공유 창(「이미지 저장」 → 사진 앱), 그 밖은 「다운로드」 폴더로 한 장씩.
   * 다 받아졌는지는 앱이 알 수 없으므로 닫기는 여전히 두 번 누르게 한다.
   */
  const saveToPhone = async () => {
    const files = [...failedRef.current, ...pendingFilesRef.current];
    if (!files.length) return;
    const nav = navigator as Navigator & { canShare?(d: ShareData): boolean };
    try {
      if (isIOS() && nav.share && nav.canShare?.({ files })) await nav.share({ files });
      else
        for (const [i, f] of files.entries()) {
          if (i) await new Promise((r) => setTimeout(r, 700));
          download(f);
        }
      setDownloaded(true);
      setDiscardAsk(false);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') toast(errorText(e), true);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch {
      toast('불을 켜지 못했어요.', true);
    }
  };

  // 저장 안 된 사진 수(닫으려고 기다리는 중이면 아직 저장 중인 것도)
  const waiting = stuck ? pending : 0;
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
            <b>사진 {waiting}장이 아직 저장 중이에요.</b> 오래 걸리면 휴대폰에 내려받아 두세요. 저장이 끝나면 저절로 닫혀요.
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
            휴대폰({isIOS() ? '사진 앱' : '「다운로드」 폴더'})에 {unsaved}장이 다 있는지 확인해 주세요. 나중에 「앨범에서 고르기」로 이 기록에 넣을 수 있어요.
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
            <span class="cam-count num">{saved ? ` · ${saved}장 저장됨` : ''}</span>
          </span>
        </div>
        <div class="cam-view">{failBox}</div>
      </div>
    );

  return (
    <div class="cam" role="dialog" aria-modal="true" aria-label="사진 여러 장 찍기">
      <div class="cam-top">
        <span class="cam-title">
          {props.label}
          <span class="cam-count num" aria-live="polite">
            {saved ? ` · ${saved}장 저장됨` : ''}
            {pending ? ' · 저장 중…' : ''}
          </span>
        </span>
        <button class="btn btn-primary" type="button" onClick={() => void finish()} disabled={closing}>
          {closing ? '저장 중…' : '다 찍었어요'}
        </button>
      </div>
      <div class="cam-view">
        <video ref={videoRef} autoplay playsInline muted />
        {flash > 0 && <div key={flash} class="cam-flash" />}
        {state === 'opening' && <p class="cam-msg">카메라를 여는 중…</p>}
        {state === 'error' && (
          <div class="cam-msg">
            <p>{message}</p>
            <button class="btn btn-secondary" type="button" onClick={props.onFallback} disabled={pending > 0 || failed > 0}>
              휴대폰 카메라 앱으로 찍기
            </button>
            {(pending > 0 || failed > 0) && <p class="small">찍은 사진 저장이 끝나면 누를 수 있어요.</p>}
          </div>
        )}
        {failBox}
      </div>
      <div class="cam-bottom">
        <span class="cam-last">{lastUrl ? <img src={lastUrl} alt="방금 찍은 사진" /> : null}</span>
        <button class="cam-shutter" type="button" aria-label="찍기" onClick={shoot} disabled={state !== 'ready' || closing}>
          <span />
        </button>
        <span class="cam-side">
          {torch !== null && (
            <button class="cam-torch" type="button" aria-pressed={torch} onClick={toggleTorch}>
              {torch ? '불 끄기' : '불 켜기'}
            </button>
          )}
        </span>
      </div>
      <p class="cam-hint">누를 때마다 한 장씩 저장돼요</p>
    </div>
  );
}
