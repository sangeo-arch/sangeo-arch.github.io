/**
 * 앱 안 카메라(여러 장 연속 촬영) — 화면에 보이는 그대로 찍고, 휴대폰을 눕혀 찍으면 기울기 센서로 바로 세운다.
 *
 * 왜 takePhoto()(고화질 촬영)를 안 쓰나: 안드로이드 크롬에서 사진이 돌아가 저장되는 사례가 알려져 있어,
 * 찍는 순간 화면(미리 보기)과 같은 그림을 저장한다. 가장 선명한 한 장은 「휴대폰 카메라 앱으로 찍기」.
 *
 * 방향 계산(화면 자동 회전을 꺼 둔 휴대폰도 맞게):
 *   화면 각도 = screen.orientation.angle(화면이 실제로 돌아간 각도). 0 이 아니면 휴대폰이 이미 화면을 돌려 놓았으므로
 *     미리 보기가 바로 서 있다 → 돌리지 않는다.
 *   화면이 세로(0)면: 몸체 각도(중력 센서로 본 휴대폰이 돌아간 각도, 반시계 0·90·180·270 — 90 = 윗부분이 왼쪽)만큼 돌린다.
 *   센서 값이 아직 없으면(아이폰 움직임 권한 거절 등) 돌리지 않는다 = 화면에 보이는 그대로.
 *   센서 부호가 거꾸로인 기기가 있어(signFrom) 화면 방향과 견주어 정한다. 한 번 본 것으로 정하지 않고 쌓아서(signScore) —
 *   화면이 안 돌아가는 방향(거꾸로 든 가로 등)으로 잠깐 든 것이 판단을 뒤집지 않게.
 */

export type Quarter = 0 | 90 | 180 | 270;

/**
 * 중력 센서 값(accelerationIncludingGravity, 기기 기준 x·y)으로 몸체 각도.
 * 바닥·천정을 찍으려 눕히면(x·y가 작음) 직전 값을 그대로 쓴다(카메라 앱과 같은 방식).
 * 각 방향 ±30° 안에 들 때만 바꾼다(경계에서 흔들리지 않게).
 */
export function bodyAngle<P extends Quarter | null>(x: number, y: number, prev: P): Quarter | P {
  return quarterOfGravity(x, y, 4.5) ?? prev;
}

/** 중력 방향이 한 방향 ±30° 안이면 그 각도(약하면 null) */
function quarterOfGravity(x: number, y: number, min: number): Quarter | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x, y) < min) return null;
  const deg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360; // 똑바로 세움 = 0, 윗부분 왼쪽 = 90
  for (const q of [0, 90, 180, 270] as const) {
    const d = Math.abs(((deg - q + 540) % 360) - 180);
    if (d <= 30) return q;
  }
  return null;
}

/** 화면 각도 → 0·90·180·270(−90 → 270) */
export function quarterOf(angle: number): Quarter {
  return ((((Math.round(angle / 90) * 90) % 360) + 360) % 360) as Quarter;
}

/**
 * 센서 부호: 1 = 표준, −1 = 거꾸로 읽는 기기, 0 = 아직 모름. 휴대폰을 세워 든 채(센서 값이 화면 방향과 같거나 정반대)일 때만 정한다.
 * 화면이 가로로 돌아가 있을 때의 판단이 가장 확실하다(자동 회전이 같은 센서를 쓰므로).
 */
export function signFrom(x: number, y: number, screenAngle: number): 1 | -1 | 0 {
  const raw = quarterOfGravity(x, y, 6);
  if (raw === null) return 0;
  const s = quarterOf(screenAngle);
  if (raw === s) return 1;
  if (raw === (s + 180) % 360) return -1;
  return 0;
}

/**
 * 센서 부호 점수: 판단(signFrom)마다 더하고 조금씩 잊는다(약 16초 분량까지 쌓임).
 * 점수가 ±20(약 0.3초 분량)을 넘으면 그 부호. 오래 바로 든 기기는 잠깐 거꾸로 든 정도로는 안 뒤집힌다.
 */
export function signScore(score: number, sg: 1 | -1 | 0): number {
  return sg ? score * 0.999 + sg : score;
}
export function signOfScore(score: number): 1 | -1 | 0 {
  return score >= 20 ? 1 : score <= -20 ? -1 : 0;
}

/** 찍은 그림을 반시계로 돌릴 각도(위 설명) */
export function shotRotation(body: Quarter | null, screenAngle: number): Quarter {
  if (quarterOf(screenAngle) !== 0 || body === null) return 0;
  return body;
}

/** 아이폰(iOS 13+)은 움직임 센서를 쓰려면 누름 안에서 허락을 받아야 한다. 거절하면 화면 방향 그대로 찍는다. */
export function askMotionPermission(): void {
  const DM = (globalThis as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }).DeviceMotionEvent;
  try {
    DM?.requestPermission?.().catch(() => undefined);
  } catch {
    /* 무시 */
  }
}

/** 돌린 뒤 그림 크기 */
export function rotatedSize(w: number, h: number, ccw: Quarter): { w: number; h: number } {
  return ccw === 90 || ccw === 270 ? { w: h, h: w } : { w, h };
}

/** 지금 화면 각도(없으면 0) */
export function screenAngle(): number {
  const so = (screen as Screen & { orientation?: ScreenOrientation }).orientation;
  if (so && typeof so.angle === 'number') return so.angle;
  const wo = (window as unknown as { orientation?: number }).orientation;
  return typeof wo === 'number' ? wo : 0;
}

export function canLiveCamera(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && (typeof isSecureContext === 'undefined' || isSecureContext);
}

/** 뒤쪽 카메라를 가능한 한 높은 해상도로 연다 */
export async function openBackCamera(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, ...ZOOM_ASK },
    });
  } catch (e) {
    // 해상도 조건 때문에 실패하는 기기 — 조건 없이 한 번 더
    if (e instanceof DOMException && (e.name === 'OverconstrainedError' || e.name === 'ConstraintNotSatisfiedError')) {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, ...ZOOM_ASK } });
    }
    // 확대 요청(zoom: true)을 모르는 브라우저가 거절하는 경우 — 확대 요청 없이 한 번 더
    if (e instanceof TypeError) {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    }
    throw e;
  }
}

/** 카메라를 못 열었을 때 보여 줄 말 */
export function cameraErrorText(e: unknown): string {
  const name = e instanceof DOMException || e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return '카메라 사용이 막혀 있어요. 주소창 왼쪽 자물쇠 → 「카메라 허용」으로 바꾸거나, 아래 「휴대폰 카메라 앱으로 찍기」를 눌러 주세요.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return '이 기기에서 카메라를 찾지 못했어요. 아래 「휴대폰 카메라 앱으로 찍기」를 눌러 주세요.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return '다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫고 다시 열거나, 아래 「휴대폰 카메라 앱으로 찍기」를 눌러 주세요.';
  return '카메라를 열지 못했어요. 아래 「휴대폰 카메라 앱으로 찍기」를 눌러 주세요.';
}

/**
 * 크롬은 카메라를 열 때 「확대도 쓰겠다」(zoom: true)고 해야 카메라 자체 확대(zoom 능력)를 알려 준다(PTZ 권한).
 * 모르는 브라우저(사파리 등)는 이 조건을 무시한다. 해상도처럼 「되면 좋음」 조건이라 이것 때문에 못 열지는 않는다.
 */
const ZOOM_ASK = { zoom: true } as unknown as MediaTrackConstraints;

/** 정한 렌즈(deviceId)로 연다 — 렌즈 바꾸기 */
export async function openCameraById(deviceId: string): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { deviceId: { exact: deviceId }, width: { ideal: 3840 }, height: { ideal: 2160 }, ...ZOOM_ASK },
    });
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'OverconstrainedError' || e.name === 'ConstraintNotSatisfiedError')) {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId }, ...ZOOM_ASK } });
    }
    if (e instanceof TypeError) return navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId } } });
    throw e;
  }
}

/*
 * 확대·축소(2026-12-14 사장님 「멀리 있는 걸 가까이, 가까이 있는 걸 멀리 찍어야 해」)
 *   배율은 「처음 열었을 때 = 1」 기준. 휴대폰 카메라가 확대를 해 주면(트랙 zoom, 주로 안드로이드 크롬) 그것을 쓰고
 *   — 센서에서 잘라 키우므로 화면 확대보다 선명 —, 아니면 미리 보기 가운데를 잘라 키운다(화면 확대: 찍는 사진도 그만큼 잘림, 늘리지 않음).
 *   넓게(1보다 작게)는 카메라가 zoom 을 1 밑으로 줄 때만 되고, 아니면 「렌즈 바꾸기」(뒤쪽 렌즈가 여럿 보일 때)나 휴대폰 카메라 앱.
 */
export interface ZoomRange {
  /** 화면에 보일 배율 범위 */
  min: number;
  max: number;
  /** 카메라 자체 확대면 그 값(zoom) 범위·눈금·1배 값. 화면 확대면 null */
  hw: { min: number; max: number; step: number; base: number } | null;
}
/** 화면 확대 기본(영상 크기를 모를 때) */
export const DIGITAL_ZOOM: ZoomRange = { min: 1, max: 2, hw: null };
/**
 * 화면 확대 범위 — 잘라 낸 사진의 짧은 변이 540px 밑으로 안 가게(영상 짧은 변 2160 → 4배, 1080 → 2배), 4배까지.
 * 화면 확대는 사진을 잘라 내기만 하므로 키울수록 사진이 작아진다.
 */
export function digitalZoom(videoW: number, videoH: number): ZoomRange {
  const short = Math.min(videoW, videoH);
  if (!(short > 0)) return DIGITAL_ZOOM;
  return { min: 1, max: Math.round(Math.min(4, Math.max(1, short / 540)) * 10) / 10, hw: null };
}
/** 카메라 자체 확대도 10배까지만 */
const HW_MAX = 10;

/** 트랙의 zoom 능력으로 배율 범위(쓸 만한 확대·축소가 없으면 null) */
export function hardwareZoom(cap: { min?: number; max?: number; step?: number } | undefined, current: number | undefined): ZoomRange | null {
  if (!cap || typeof cap.min !== 'number' || typeof cap.max !== 'number' || !(cap.max > cap.min) || cap.min <= 0) return null;
  const base = typeof current === 'number' && current >= cap.min && current <= cap.max ? current : cap.min >= 1 ? cap.min : Math.min(1, cap.max);
  const min = cap.min / base;
  const max = Math.min(cap.max / base, HW_MAX);
  if (max < 1.5 && min > 0.95) return null;
  return { min: min < 0.95 ? min : 1, max: Math.max(1, max), hw: { min: cap.min, max: cap.max, step: cap.step && cap.step > 0 ? cap.step : 0, base } };
}

export function clampZoom(z: number, r: ZoomRange): number {
  if (!Number.isFinite(z)) return 1;
  return Math.min(r.max, Math.max(r.min, z));
}

/** 배율 → 카메라에 줄 zoom 값(눈금에 맞춤) */
export function hwZoomValue(z: number, r: ZoomRange): number {
  const hw = r.hw!;
  let v = Math.min(hw.max, Math.max(hw.min, z * hw.base));
  if (hw.step) v = Math.min(hw.max, Math.max(hw.min, hw.min + Math.round((v - hw.min) / hw.step) * hw.step));
  return Number(v.toFixed(4));
}

/** 배율 단추: (넓게) · 1 · 2 · 4 · (8) */
export function zoomChips(r: ZoomRange): number[] {
  const out: number[] = [];
  if (r.min < 0.95) out.push(Math.round(r.min * 10) / 10);
  for (const z of [1, 2, 4, 8]) if (z <= r.max + 0.01) out.push(z);
  return out;
}

/** 배율 글자: 0.6× · 1× · 2.4× */
export function zoomLabel(z: number): string {
  const r = Math.round(z * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}×`;
}

/**
 * 화면 확대일 때 찍을 부분(원본 가로·세로에 대한 비율, 가운데 기준) — 미리 보기에 보이는 만큼.
 * 미리 보기는 칸(vw×vh)에 그림(w0×h0)을 다 들어가게(contain) 놓고 가운데를 z 배 키운 것.
 */
export function digitalCrop(vw: number, vh: number, w0: number, h0: number, z: number): { fx: number; fy: number } {
  if (!(z > 1) || !vw || !vh || !w0 || !h0) return { fx: 1, fy: 1 };
  const s = Math.min(vw / w0, vh / h0);
  return { fx: Math.min(1, vw / (w0 * s * z)), fy: Math.min(1, vh / (h0 * s * z)) };
}

/** 뒤쪽 렌즈로 보이는 카메라 이름인지(앞 카메라·이름 없음 제외) */
export function isBackCameraLabel(label: string): boolean {
  return !!label.trim() && !/front|전면|앞면|facetime|selfie|user/i.test(label);
}

/** 렌즈 이름을 짧게(아이폰은 이름으로 알 수 있음, 안드로이드는 대개 모름 = '') */
export function lensName(label: string): string {
  if (/울트라\s*와이드|ultra\s*wide|초광각/i.test(label)) return '넓게';
  if (/망원|tele/i.test(label)) return '망원';
  if (/트리플|듀얼|triple|dual/i.test(label)) return '자동';
  return '';
}

/**
 * 미리 보기의 지금 장면을 그림으로(반시계 ccw 만큼 돌려서). JPEG 92%.
 * crop: 화면 확대일 때 가운데에서 잘라 낼 비율(digitalCrop) — 잘라 낸 그대로 저장(늘리지 않음).
 */
export function grabFrame(video: HTMLVideoElement, ccw: Quarter, crop: { fx: number; fy: number } = { fx: 1, fy: 1 }): Promise<{ blob: Blob; thumb: Blob | null }> {
  const vw0 = video.videoWidth;
  const vh0 = video.videoHeight;
  if (!vw0 || !vh0) return Promise.reject(new Error('카메라 화면이 아직 준비되지 않았어요.'));
  const w0 = Math.max(1, Math.round(vw0 * Math.min(1, crop.fx)));
  const h0 = Math.max(1, Math.round(vh0 * Math.min(1, crop.fy)));
  const sx = Math.round((vw0 - w0) / 2);
  const sy = Math.round((vh0 - h0) / 2);
  const { w, h } = rotatedSize(w0, h0, ccw);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('사진을 만들지 못했어요.'));
  // 반시계 ccw: 90 → (x,y)→(y, w0−x) / 270 → (h0−y, x) / 180 → (w0−x, h0−y)
  if (ccw === 90) {
    ctx.translate(0, w0);
    ctx.rotate(-Math.PI / 2);
  } else if (ccw === 270) {
    ctx.translate(h0, 0);
    ctx.rotate(Math.PI / 2);
  } else if (ccw === 180) {
    ctx.translate(w0, h0);
    ctx.rotate(Math.PI);
  }
  ctx.drawImage(video, sx, sy, w0, h0, 0, 0, w0, h0);
  const thumb = smallCopy(canvas);
  const photo = new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        // 큰 그림 메모리를 바로 돌려준다
        canvas.width = 0;
        canvas.height = 0;
        if (b) resolve(b);
        else reject(new Error('사진을 만들지 못했어요.'));
      },
      'image/jpeg',
      0.92,
    );
  });
  return Promise.all([photo, thumb]).then(([blob, t]) => ({ blob, thumb: t }));
}

/**
 * 찍은 그 자리에서 작은 그림도 같이 만든다(images.ts makeThumb 와 같은 크기). 저장한 큰 사진을 다시 열어 줄이면
 * 느린 휴대폰에서 1초 가까이 걸려, 빨리 찍을 때 다음 사진이 밀렸다(2026-12-31). 못 만들면 null — 저장할 때 예전처럼 만든다.
 */
function smallCopy(from: HTMLCanvasElement): Promise<Blob | null> {
  try {
    const scale = Math.min(1, 480 / Math.max(from.width, from.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(from.width * scale));
    c.height = Math.max(1, Math.round(from.height * scale));
    const g = c.getContext('2d');
    if (!g) return Promise.resolve(null);
    g.imageSmoothingQuality = 'high';
    g.drawImage(from, 0, 0, c.width, c.height);
    return new Promise((resolve) => c.toBlob((b) => ((c.width = c.height = 0), resolve(b)), 'image/jpeg', 0.8));
  } catch {
    return Promise.resolve(null);
  }
}

/** 저장할 파일 이름: IMG_20261209_143005_3.jpg */
export function cameraFileName(at: number, n: number): string {
  const d = new Date(at);
  const p = (v: number) => String(v).padStart(2, '0');
  return `IMG_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${n}.jpg`;
}
