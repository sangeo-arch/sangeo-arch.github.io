/**
 * 360 사진(가로 360°·세로 180°를 펼친 그림)의 한 방향을 보통 사진처럼 평평하게 펴는 계산 — 화면을 모르는 순수 계산.
 * 각도는 돌려 보기 부품과 같다: yaw 오른쪽이 +, pitch 위가 +, 그림 한가운데가 0·0. hfov 는 가로로 보이는 각도.
 */
const RAD = Math.PI / 180;

export interface Look {
  yaw: number;
  pitch: number;
  hfov: number;
}

/** 화면 가운데의 자르는 칸이 보는 가로 각도. part = 칸 너비 ÷ 화면 너비 */
export const frameHfov = (screenHfov: number, part: number): number => (2 * Math.atan(Math.tan((screenHfov / 2) * RAD) * part)) / RAD;

/** 자른 사진의 크기: 원본이 가진 만큼(한가운데 기준). 늘리지 않고 3200 까지 */
export function cutSize(panoWidth: number, hfov: number, aspect: number): { width: number; height: number } {
  const real = 2 * Math.tan((hfov / 2) * RAD) * (panoWidth / (2 * Math.PI));
  const width = Math.max(2, Math.min(3200, Math.round(real)));
  return { width, height: Math.max(2, Math.round(width / aspect)) };
}
/** 보고서에 넣었을 때 흐려 보일 만큼 작은가 */
export const isBlurry = (width: number): boolean => width < 1000;

/** 자른 사진의 한 점이 360 그림의 어디인가(칸 단위, 가로는 이어져 있어 0 보다 작거나 너비보다 클 수 있다) */
export function mapper(look: Look, out: { width: number; height: number }, pano: { width: number; height: number }) {
  const f = out.width / 2 / Math.tan((look.hfov / 2) * RAD);
  const cp = Math.cos(look.pitch * RAD);
  const sp = Math.sin(look.pitch * RAD);
  return (u: number, v: number): { x: number; y: number } => {
    const x = (u + 0.5 - out.width / 2) / f;
    const y = -(v + 0.5 - out.height / 2) / f;
    const up = y * cp + sp;
    const fwd = cp - y * sp;
    const lon = Math.atan2(x, fwd) / RAD + look.yaw;
    const lat = Math.atan2(up, Math.hypot(x, fwd)) / RAD;
    return { x: (lon / 360 + 0.5) * pano.width - 0.5, y: (0.5 - lat / 180) * pano.height - 0.5 };
  };
}

/** 자르는 데 필요한 360 그림의 네모(큰 원본에서 여기만 읽는다). x 는 이어져 있어 음수나 너비를 넘을 수 있다 */
export function needed(look: Look, out: { width: number; height: number }, pano: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const at = mapper(look, out, pano);
  const N = 64;
  let y0 = Infinity;
  let y1 = -Infinity;
  let x0 = Infinity;
  let x1 = -Infinity;
  const mid = (look.yaw / 360 + 0.5) * pano.width;
  for (let i = 0; i <= N; i++)
    for (const [u, v] of [
      [(i / N) * (out.width - 1), 0],
      [(i / N) * (out.width - 1), out.height - 1],
      [0, (i / N) * (out.height - 1)],
      [out.width - 1, (i / N) * (out.height - 1)],
      [(out.width - 1) / 2, (i / N) * (out.height - 1)],
    ]) {
      const p = at(u, v);
      const x = p.x - Math.round((p.x - mid) / pano.width) * pano.width;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
  // 바로 위·바로 아래가 들어오면 한 바퀴가 모두 필요하다
  const f = out.width / 2 / Math.tan((look.hfov / 2) * RAD);
  const half = Math.atan(out.height / 2 / f) / RAD;
  const top = look.pitch + half >= 89.5;
  const bottom = look.pitch - half <= -89.5;
  if (top) y0 = 0;
  if (bottom) y1 = pano.height - 1;
  const round = top || bottom || x1 - x0 > pano.width * 0.9;
  const pad = 3;
  const ya = Math.max(0, Math.floor(y0) - pad);
  const yb = Math.min(pano.height, Math.ceil(y1) + pad + 1);
  if (round) return { x: 0, y: ya, width: pano.width, height: yb - ya };
  const xa = Math.floor(x0) - pad;
  return { x: xa, y: ya, width: Math.ceil(x1) + pad + 1 - xa, height: yb - ya };
}

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}
/** part(360 그림에서 box 만 읽은 것)로 평평한 사진을 만든다. 이웃 네 칸을 섞어 계단이 지지 않게 */
export function flatten(part: Pixels, box: { x: number; y: number }, look: Look, out: { width: number; height: number }, pano: { width: number; height: number }): Uint8ClampedArray {
  const at = mapper(look, out, pano);
  const res = new Uint8ClampedArray(out.width * out.height * 4);
  const { data, width: w, height: h } = part;
  const loop = w === pano.width;
  for (let v = 0, o = 0; v < out.height; v++)
    for (let u = 0; u < out.width; u++, o += 4) {
      const p = at(u, v);
      let x = p.x - box.x;
      x -= Math.floor(x / pano.width) * pano.width;
      const y = Math.min(h - 1, Math.max(0, p.y - box.y));
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const fx = x - xi;
      const fy = y - yi;
      const xa = Math.min(w - 1, xi);
      const xb = loop ? (xi + 1) % w : Math.min(w - 1, xi + 1);
      const ya = yi * w;
      const yb = Math.min(h - 1, yi + 1) * w;
      for (let c = 0; c < 3; c++) {
        const t = data[(ya + xa) * 4 + c] * (1 - fx) + data[(ya + xb) * 4 + c] * fx;
        const b = data[(yb + xa) * 4 + c] * (1 - fx) + data[(yb + xb) * 4 + c] * fx;
        res[o + c] = t * (1 - fy) + b * fy;
      }
      res[o + 3] = 255;
    }
  return res;
}

/**
 * 알아보기 쉬운 쪽(yaw): 문·창·표지판처럼 또렷한 금이 가장 많은 쪽. 빈 벽만 보이는 쪽을 피한다.
 * small = 작게 줄인 360 그림(360칸 안팎이면 넉넉하다). 천장등과 발밑(찍은 사람, 받침대)은 빼고 눈높이만 본다.
 */
export function clearest(small: Pixels): number {
  const { data, width: w, height: h } = small;
  const lum = (x: number, y: number) => {
    const i = (y * w + (x % w)) * 4;
    return data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
  };
  const cols = new Float64Array(w);
  for (let y = Math.round(h * 0.34); y < Math.round(h * 0.64); y++)
    for (let x = 0; x < w; x++) {
      const v = lum(x, y);
      // 창처럼 아주 밝은 한 곳이 모두를 이기지 않게 한 칸의 몫을 자른다
      cols[x] += Math.min(40, Math.abs(v - lum(x + 1, y))) + Math.min(40, Math.abs(v - lum(x, y + 1)));
    }
  const half = Math.round(w / 8);
  let best = 0;
  let top = -1;
  for (let k = 0; k < 24; k++) {
    const mid = Math.round((k / 24) * w);
    let sum = 0;
    // 가운데에 있는 것을 더 친다 — 문이 사진 끝에 반만 걸리지 않게
    for (let d = -half; d <= half; d++) sum += cols[(mid + d + w) % w] * (1 - Math.abs(d) / (half * 1.5));
    if (sum > top) [top, best] = [sum, mid];
  }
  const yaw = (best / w - 0.5) * 360;
  return yaw >= 180 ? yaw - 360 : yaw;
}

// ── 도면에서 보는 방향 ───────────────────────────────────
const turn = (a: number) => ((a % 360) + 360) % 360;
/** 도면 위 두 점의 방향(도면 위쪽 0°, 시계 방향). x·y 는 0~1 비율이라 도면 가로세로 비를 곱한다 */
export const bearing = (from: { x: number; y: number }, to: { x: number; y: number }, aspect: number): number => turn(Math.atan2((to.x - from.x) * aspect, from.y - to.y) / RAD);
/** 사진 한가운데가 도면의 어느 쪽인지 = 도면 방향 − 화면이 보는 각도 */
export const northOf = (planDeg: number, yaw: number): number => turn(planDeg - yaw);
/** 지금 화면이 보는 쪽(도면 기준) */
export const planDirection = (north: number, yaw: number): number => turn(north + yaw);
