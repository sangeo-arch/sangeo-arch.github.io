/**
 * 핀 번호가 도면의 방 이름을 가리지 않게 비켜 놓을 자리 찾기(2027-01-01 사장님 승인).
 * 방 이름은 도면 그림 안의 점일 뿐이라 글자를 읽지는 않는다. 벽처럼 길게 이어진 선은 빼고
 * 「따로 떨어진 작은 덩어리」(글자·작은 기호)가 어디 있는지만 재서, 번호를 그런 덩어리가 적은 쪽으로 옮긴다.
 * 점검 자리(x·y)는 바꾸지 않는다 — 화면에 그리는 자리만이다. 못 재면(사진으로 찍은 도면 등) 예전처럼 자리 위에 그린다.
 */

/** 글자로 보이는 점의 수를 네모 칸마다 바로 셀 수 있게 쌓아 둔 표 */
export interface PlanInk {
  w: number;
  h: number;
  sum: Uint32Array;
  /**
   * 점마다 적어 둔 것. 글자면 그 덩어리의 높이(그림 px), 벽처럼 길게 이어진 선이면 WALL, 나머지는 0.
   * 높이는 화면에서 읽을 만한 이름인지, 벽은 번호가 옆방으로 넘어가는지 보는 데 쓴다
   */
  mark: Uint8Array;
}

const SIDE = 1000;
const WALL = 255;
/** 흰 종이에 그린 도면만 본다: 어두운 점이 이보다 많으면 사진이나 짙은 스캔이다 */
const TOO_DARK = 0.35;

/** 그림 점(RGBA) → 글자 표. 글자처럼 보이는 것이 없거나 못 재면 null */
export function inkFromPixels(data: ArrayLike<number>, w: number, h: number): PlanInk | null {
  const n = w * h;
  const dark = new Uint8Array(n);
  let darkCount = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    // 비치는 그림(PNG)은 흰 종이 위에 놓인 것으로
    const a = data[j + 3] / 255;
    const lum = (data[j] * 0.3 + data[j + 1] * 0.59 + data[j + 2] * 0.11) * a + 255 * (1 - a);
    if (lum < 190) {
      dark[i] = 1;
      darkCount++;
    }
  }
  if (!darkCount || darkCount > n * TOO_DARK) return null;
  const small = Math.max(10, Math.round(Math.max(w, h) * 0.035));
  const wide = Math.max(w, h) * 0.08;
  const text = new Uint8Array(n);
  const mark = new Uint8Array(n);
  const stack = new Int32Array(darkCount);
  const seen = new Int32Array(darkCount);
  let found = false;
  for (let start = 0; start < n; start++) {
    if (dark[start] !== 1) continue;
    let top = 0;
    let size = 0;
    let x0 = w;
    let x1 = 0;
    let y0 = h;
    let y1 = 0;
    stack[top++] = start;
    dark[start] = 2;
    while (top) {
      const at = stack[--top];
      seen[size++] = at;
      const x = at % w;
      const y = (at - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++)
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const to = ny * w + nx;
          if (dark[to] === 1) {
            dark[to] = 2;
            stack[top++] = to;
          }
        }
    }
    const long = Math.max(x1 - x0, y1 - y0) + 1;
    const short = Math.min(x1 - x0, y1 - y0) + 1;
    if (long > wide) for (let i = 0; i < size; i++) mark[seen[i]] = WALL;
    // 붙어 버린 낱말은 옆으로 길다. 가늘고 긴 것은 벽·치수선 토막
    if (size < 3 || short > small || long > small * 6 || (short <= 3 && long > 10)) continue;
    found = true;
    for (let i = 0; i < size; i++) {
      text[seen[i]] = 1;
      mark[seen[i]] = Math.min(WALL - 1, y1 - y0 + 1);
    }
  }
  if (!found) return null;
  const sum = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += text[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  return { w, h, sum, mark };
}

/** 두 점을 잇는 줄이 벽을 몇 번 넘는지(그림 px) */
function crossings(ink: PlanInk, x0: number, y0: number, x1: number, y1: number): number {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  let n = 0;
  // 벽 위에 있는 자리(벽 균열)는 어느 쪽으로 가도 넘은 것이 아니다
  let on = true;
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    const hit = x >= 0 && y >= 0 && x < ink.w && y < ink.h && ink.mark[y * ink.w + x] === WALL;
    if (hit && !on) n++;
    on = hit;
  }
  return n;
}

/** 네모 칸 안의 글자 점 수(그림 밖은 0) */
export function inkIn(ink: PlanInk, x0: number, y0: number, x1: number, y1: number): number {
  const cx = (v: number) => Math.min(ink.w, Math.max(0, Math.round(v)));
  const cy = (v: number) => Math.min(ink.h, Math.max(0, Math.round(v)));
  const [a, b, c, d] = [cx(x0), cy(y0), cx(x1), cy(y1)];
  if (c <= a || d <= b) return 0;
  const at = (x: number, y: number) => ink.sum[y * (ink.w + 1) + x];
  return at(c, d) - at(a, d) - at(c, b) + at(a, b);
}

/** 번호 동그라미의 반지름(화면 px, 테두리까지) */
const R = 19;
/** 멀어야 이만큼 — 더 멀면 어느 자리의 번호인지 모른다 */
const FAR = [28, 35, 42, 49, 56];
const WAYS = 16;
/** 번호끼리 이만큼은 떨어진다(맞닿으면 한 덩어리로 보인다) */
const APART = R * 2 + 6;

/** 글자가 화면에서 이만큼은 커야 비켜선다. 휴대폰에 큰 도면을 통째로 띄우면 이름을 어차피 못 읽는데 번호만 흩어진다 */
const READ = 5;
/** 네모 칸(화면 px) 안에 읽을 만한 크기의 글자가 있는지 */
function readable(ink: PlanInk, x0: number, y0: number, x1: number, y1: number, kx: number, ky: number): boolean {
  for (let y = Math.max(0, Math.round(y0 * ky)); y < Math.min(ink.h, Math.round(y1 * ky)); y++)
    for (let x = Math.max(0, Math.round(x0 * kx)); x < Math.min(ink.w, Math.round(x1 * kx)); x++) {
      const v = ink.mark[y * ink.w + x];
      if (v !== WALL && v >= READ * ky) return true;
    }
  return false;
}

export interface Shift {
  dx: number;
  dy: number;
}

/**
 * 번호마다 얼마나 비켜 그릴지(화면 px). 글자를 안 가리는 번호와, 비켜도 나아지지 않는 번호는 결과에 없다.
 * spots 의 x·y 는 0~1, drawn = 화면에 그려진 도면 크기(px), was = 앞서 정한 것(비슷하면 그대로 둔다 — 확대할 때마다 번호가 튀지 않게)
 */
export function dodge(spots: { id: string; x: number; y: number }[], ink: PlanInk, drawn: { w: number; h: number }, was?: Map<string, Shift>): Map<string, Shift> {
  const out = new Map<string, Shift>();
  if (!drawn.w || !drawn.h) return out;
  const kx = ink.w / drawn.w;
  const ky = ink.h / drawn.h;
  // 360 자리는 네모라 모서리까지, 이름에 바짝 붙지 않게 조금 넉넉히
  const half = R + 1;
  const under = (x: number, y: number) => inkIn(ink, (x - half) * kx, (y - half) * ky, (x + half) * kx, (y + half) * ky);
  const at = spots.map((s) => ({ id: s.id, x: s.x * drawn.w, y: s.y * drawn.h, n: 0 }));
  for (const p of at) {
    p.n = under(p.x, p.y);
    if (p.n >= 3 && !readable(ink, p.x - half, p.y - half, p.x + half, p.y + half, kx, ky)) p.n = 0;
  }
  const badges = at.filter((p) => p.n < 3).map((p) => ({ x: p.x, y: p.y }));
  for (const p of at) {
    if (p.n < 3) continue;
    let best: { x: number; y: number; cost: number } | undefined;
    const look = (dx: number, dy: number, bonus: number) => {
      const x = p.x + dx;
      const y = p.y + dy;
      if (x < R || y < R || x > drawn.w - R || y > drawn.h - R) return;
      let cost = under(x, y) / p.n + Math.hypot(dx, dy) / 300 - bonus;
      for (const b of badges) {
        const d = Math.hypot(b.x - x, b.y - y);
        if (d < APART) cost += 1 - d / APART + 0.3;
      }
      // 다른 번호의 자리 표시를 덮지 않게
      for (const q of at) if (q !== p && Math.hypot(q.x - x, q.y - y) < R) cost += 0.3;
      if (best && cost >= best.cost - 1e-6) return;
      // 같은 방 안에 자리가 있으면 벽을 넘지 않는다 — 옆방의 핀으로 보인다
      cost += Math.min(2, crossings(ink, p.x * kx, p.y * ky, x * kx, y * ky)) * 0.25;
      if (!best || cost < best.cost - 1e-6) best = { x, y, cost };
    };
    const old = was?.get(p.id);
    if (old) look(old.dx, old.dy, 0.2);
    for (const far of FAR)
      for (let i = 0; i < WAYS; i++) {
        // 위쪽부터 — 지도 핀처럼 번호가 자리 위에 서는 것이 가장 익숙하다
        const turn = ((i % 2 ? -1 : 1) * Math.ceil(i / 2) * 2 * Math.PI) / WAYS;
        look(Math.sin(turn) * far, -Math.cos(turn) * far, 0);
      }
    if (best && best.cost < 0.7) {
      out.set(p.id, { dx: best.x - p.x, dy: best.y - p.y });
      badges.push(best);
    } else badges.push(p);
  }
  return out;
}

/**
 * 고른 핀은 크게 그려져서 옆의 방 이름까지 덮는다 → 이름이 안 가릴 만큼만 조금 더 민다.
 * base = 이미 비켜 있던 만큼, r = 커진 반지름(테두리까지). 나아지지 않으면 base 그대로
 */
export function nudge(spot: { x: number; y: number }, base: Shift | undefined, ink: PlanInk, drawn: { w: number; h: number }, r: number): Shift | undefined {
  if (!drawn.w || !drawn.h) return base;
  const kx = ink.w / drawn.w;
  const ky = ink.h / drawn.h;
  const at = { x: spot.x * drawn.w, y: spot.y * drawn.h };
  const from = { x: base?.dx ?? 0, y: base?.dy ?? 0 };
  const under = (dx: number, dy: number) => inkIn(ink, (at.x + dx - r) * kx, (at.y + dy - r) * ky, (at.x + dx + r) * kx, (at.y + dy + r) * ky);
  const n = under(from.x, from.y);
  /** 줄로 이은 핀이면 커진 번호가 진짜 자리의 점을 덮지 않게, 아니면 번호가 진짜 자리를 벗어나지 않게 */
  const lost = (d: number) => (base ? d < r + 6 : d > r - 7);
  const cost = (dx: number, dy: number, far: number) => under(dx, dy) / Math.max(n, 3) + far / 150 + (lost(Math.hypot(dx, dy)) ? 0.6 : 0);
  let best = { dx: from.x, dy: from.y, cost: cost(from.x, from.y, 0) };
  const stay = best.cost;
  if (stay < 0.1 || (!base && !readable(ink, at.x - r, at.y - r, at.x + r, at.y + r, kx, ky))) return base;
  for (let far = 6; far <= 36; far += 6)
    for (let i = 0; i < WAYS; i++) {
      const turn = (i * 2 * Math.PI) / WAYS;
      const dx = from.x + Math.sin(turn) * far;
      const dy = from.y - Math.cos(turn) * far;
      const c = cost(dx, dy, far);
      if (c < best.cost - 1e-6) best = { dx, dy, cost: c };
    }
  return best.cost < stay - 0.3 ? { dx: best.dx, dy: best.dy } : base;
}

/** 도면 그림마다 한 번만 잰다(열어 본 순서로 몇 장만 들고 있는다) */
const kept = new Map<string, PlanInk | null>();
export async function planInk(img: HTMLImageElement): Promise<PlanInk | null> {
  const key = img.src;
  if (kept.has(key)) return kept.get(key)!;
  let ink: PlanInk | null = null;
  try {
    const k = Math.min(1, SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    // 줄여서 받으면 큰 도면에서 화면이 덜 막힌다. 안 되는 브라우저는 그림을 바로 줄여 그린다
    const small = typeof createImageBitmap === 'function' ? await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }).catch(() => null) : null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (g && img.naturalWidth) {
      g.imageSmoothingQuality = 'high';
      g.drawImage(small ?? img, 0, 0, w, h);
      ink = inkFromPixels(g.getImageData(0, 0, w, h).data, w, h);
    }
    small?.close();
    // 아이폰은 캔버스 메모리를 늦게 돌려준다
    c.width = c.height = 0;
  } catch {
    /* 못 재면 예전처럼 자리 위에 그린다 */
  }
  kept.set(key, ink);
  if (kept.size > 6) kept.delete(kept.keys().next().value!);
  return ink;
}
