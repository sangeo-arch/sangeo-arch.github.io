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
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
  } catch (e) {
    // 해상도 조건 때문에 실패하는 기기 — 조건 없이 한 번 더
    if (e instanceof DOMException && (e.name === 'OverconstrainedError' || e.name === 'ConstraintNotSatisfiedError')) {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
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

/** 미리 보기의 지금 장면을 그림으로(반시계 ccw 만큼 돌려서). JPEG 92%. */
export function grabFrame(video: HTMLVideoElement, ccw: Quarter): Promise<Blob> {
  const w0 = video.videoWidth;
  const h0 = video.videoHeight;
  if (!w0 || !h0) return Promise.reject(new Error('카메라 화면이 아직 준비되지 않았어요.'));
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
  ctx.drawImage(video, 0, 0, w0, h0);
  return new Promise((resolve, reject) => {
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
}

/** 저장할 파일 이름: IMG_20261209_143005_3.jpg */
export function cameraFileName(at: number, n: number): string {
  const d = new Date(at);
  const p = (v: number) => String(v).padStart(2, '0');
  return `IMG_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${n}.jpg`;
}
