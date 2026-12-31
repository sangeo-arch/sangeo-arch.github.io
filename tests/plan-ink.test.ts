import { describe, expect, it } from 'vitest';
import { dodge, inkFromPixels, inkIn, nudge } from '../src/lib/planInk';

/** 흰 종이에 검은 네모들을 그린 그림 */
function paper(w: number, h: number, rects: [number, number, number, number][], bg = 255) {
  const d = new Uint8ClampedArray(w * h * 4).fill(255);
  const put = (x: number, y: number, v: number) => d.set([v, v, v, 255], (y * w + x) * 4);
  if (bg !== 255) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, bg);
  for (const [x0, y0, rw, rh] of rects) for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) put(x, y, 0);
  return d;
}
/** 1000×600 도면: 바깥 벽 + 가운데 벽, (240~290, 140~152)에 글자 네 개 */
const WALLS: [number, number, number, number][] = [
  [20, 20, 960, 6],
  [20, 574, 960, 6],
  [20, 20, 6, 560],
  [974, 20, 6, 560],
  [500, 20, 6, 560],
];
const NAME: [number, number, number, number][] = [0, 1, 2, 3].map((i) => [240 + i * 13, 140, 10, 12]);
const plan = inkFromPixels(paper(1000, 600, [...WALLS, ...NAME]), 1000, 600)!;
const drawn = { w: 1000, h: 600 };

describe('도면에서 글자 자리 재기', () => {
  it('벽은 빼고 글자만 센다', () => {
    expect(inkIn(plan, 0, 0, 1000, 600)).toBe(4 * 120);
    expect(inkIn(plan, 490, 0, 520, 600)).toBe(0);
    expect(inkIn(plan, 230, 130, 262, 160)).toBeGreaterThan(200);
  });
  it('그림 밖을 물어도 0', () => {
    expect(inkIn(plan, -50, -50, -10, -10)).toBe(0);
    expect(inkIn(plan, 990, 590, 2000, 2000)).toBe(0);
  });
  it('어두운 사진·빈 종이·벽만 있는 도면은 재지 않는다', () => {
    expect(inkFromPixels(paper(200, 200, [], 90), 200, 200)).toBeNull();
    expect(inkFromPixels(paper(200, 200, []), 200, 200)).toBeNull();
    expect(inkFromPixels(paper(1000, 600, WALLS), 1000, 600)).toBeNull();
  });
  it('비치는 그림(바탕 없는 PNG)은 흰 종이로 본다', () => {
    const d = paper(200, 200, [[90, 90, 8, 8]]);
    for (let i = 0; i < 200 * 200; i++) if (d[i * 4] === 255) d.set([0, 0, 0, 0], i * 4);
    expect(inkIn(inkFromPixels(d, 200, 200)!, 0, 0, 200, 200)).toBe(64);
  });
});

describe('핀 번호 비켜 놓기', () => {
  const under = (x: number, y: number) => inkIn(plan, x - 17, y - 17, x + 17, y + 17);
  it('글자를 안 가리는 핀은 그대로 자리 위에', () => {
    expect(dodge([{ id: 'a', x: 0.7, y: 0.5 }], plan, drawn).size).toBe(0);
  });
  it('글자 위의 핀은 글자가 없는 가까운 곳으로', () => {
    const s = dodge([{ id: 'a', x: 0.266, y: 146 / 600 }], plan, drawn).get('a')!;
    expect(s).toBeTruthy();
    expect(under(266 + s.dx, 146 + s.dy)).toBe(0);
    expect(Math.hypot(s.dx, s.dy)).toBeLessThanOrEqual(56.01);
    // 자리 표시(점)가 번호에 덮이지 않을 만큼은 떨어진다
    expect(Math.hypot(s.dx, s.dy)).toBeGreaterThan(27);
  });
  it('이름을 읽을 수 없을 만큼 작게 띄우면 비키지 않는다', () => {
    const spot = [{ id: 'a', x: 0.266, y: 146 / 600 }];
    expect(dodge(spot, plan, { w: 330, h: 198 }).size).toBe(0);
    expect(dodge(spot, plan, { w: 500, h: 300 }).size).toBe(1);
    expect(nudge(spot[0], undefined, plan, { w: 330, h: 198 }, 31)).toBeUndefined();
  });
  it('조금씩 확대하는 동안 번호가 이리저리 튀지 않는다', () => {
    const spot = [{ id: 'a', x: 0.266, y: 146 / 600 }, { id: 'b', x: 0.29, y: 152 / 600 }];
    let was: ReturnType<typeof dodge> | undefined;
    let jumps = 0;
    for (let k = 1; k < 2; k *= 1.1) {
      const now = dodge(spot, plan, { w: 1000 * k, h: 600 * k }, was);
      for (const [id, s] of now) {
        const p = was?.get(id);
        if (p && Math.hypot(p.dx - s.dx, p.dy - s.dy) > 15) jumps++;
      }
      was = now;
    }
    expect(jumps).toBeLessThanOrEqual(1);
  });
  it('같은 방에 빈 곳이 있으면 벽을 넘지 않는다', () => {
    // 이름 바로 위(28px)에 벽이 있는 방 — 위로 가면 옆방이다
    const low = inkFromPixels(paper(1000, 600, [...WALLS, [20, 122, 486, 4], ...NAME]), 1000, 600)!;
    const s = dodge([{ id: 'a', x: 0.266, y: 146 / 600 }], low, drawn).get('a')!;
    expect(146 + s.dy).toBeGreaterThan(126);
    // 벽이 없으면 늘 하던 대로 위로
    expect(dodge([{ id: 'a', x: 0.266, y: 146 / 600 }], plan, drawn).get('a')!.dy).toBeLessThan(-20);
  });
  it('같은 이름 위의 핀 둘은 서로 겹치지 않는다', () => {
    const m = dodge([{ id: 'a', x: 0.25, y: 146 / 600 }, { id: 'b', x: 0.28, y: 146 / 600 }], plan, drawn);
    const a = { x: 250 + m.get('a')!.dx, y: 146 + m.get('a')!.dy };
    const b = { x: 280 + m.get('b')!.dx, y: 146 + m.get('b')!.dy };
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(37);
  });
  it('온통 작은 무늬면 비켜도 낫지 않으므로 그대로 둔다', () => {
    const dots: [number, number, number, number][] = [];
    for (let y = 5; y < 390; y += 12) for (let x = 5; x < 390; x += 12) dots.push([x, y, 5, 5]);
    const busy = inkFromPixels(paper(400, 400, dots), 400, 400)!;
    expect(dodge([{ id: 'a', x: 0.5, y: 0.5 }], busy, { w: 400, h: 400 }).size).toBe(0);
  });
  it('도면 밖으로 나가지 않는다', () => {
    const edge = inkFromPixels(paper(1000, 600, [[4, 4, 10, 12], [17, 4, 10, 12], [30, 4, 10, 12]]), 1000, 600)!;
    const s = dodge([{ id: 'a', x: 0.02, y: 0.016 }], edge, drawn).get('a')!;
    expect(20 + s.dx).toBeGreaterThanOrEqual(19);
    expect(9.6 + s.dy).toBeGreaterThanOrEqual(19);
  });
  it('고른 핀이 커지며 이름을 덮으면 조금만 밀고, 진짜 자리는 번호 안에 남는다', () => {
    const spot = { x: 0.266, y: 175 / 600 };
    expect(dodge([{ id: 'a', ...spot }], plan, drawn).size).toBe(0);
    const s = nudge(spot, undefined, plan, drawn, 31)!;
    expect(s.dy).toBeGreaterThan(0);
    expect(Math.hypot(s.dx, s.dy)).toBeLessThanOrEqual(24);
    expect(inkIn(plan, 266 + s.dx - 31, 175 + s.dy - 31, 266 + s.dx + 31, 175 + s.dy + 31)).toBe(0);
    expect(nudge({ x: 0.7, y: 0.5 }, undefined, plan, drawn, 31)).toBeUndefined();
  });
  it('비켜 있던 핀을 고르면 커진 번호가 진짜 자리의 점을 덮지 않는다', () => {
    const spot = { x: 0.266, y: 146 / 600 };
    const base = dodge([{ id: 'a', ...spot }], plan, drawn).get('a')!;
    const s = nudge(spot, base, plan, drawn, 31)!;
    expect(Math.hypot(s.dx, s.dy)).toBeGreaterThanOrEqual(37);
  });
  it('크게 확대하면 가리는 글자가 줄어 제자리로 돌아온다', () => {
    const spot = [{ id: 'a', x: 0.26, y: 163 / 600 }];
    expect(dodge(spot, plan, drawn).size).toBe(1);
    expect(dodge(spot, plan, { w: 4000, h: 2400 }).size).toBe(0);
  });
});
