/** 휴대폰이 꺼지거나 주머니에 들어갔을 때의 작은 약속들(2026-12-31 재검토) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepAwake } from '../src/lib/keepAwake';
import { RESUME_MS, clearShooting, markShooting, takeShooting } from '../src/lib/lastFloor';
import { whyKeepPanos } from '../src/lib/panoServer';

const server = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../src/lib/sync/api', () => ({ api: server }));
vi.mock('../src/lib/sync/config', () => ({ SYNC: {}, serverKey: () => '' }));

describe('찍다가 꺼진 곳', () => {
  beforeEach(() => {
    const box = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => box.set(k, v), removeItem: (k: string) => box.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());
  const only = (id: string) => (x: string) => x === id;

  it('그 점검을 열 때 한 번만 돌려준다', () => {
    markShooting({ sheetId: 's6', pinId: 'p1', waiting: 2 });
    expect(takeShooting(only('s6'))).toEqual({ sheetId: 's6', pinId: 'p1', waiting: 2, pano: false });
    expect(takeShooting(only('s6'))).toBeNull();
  });
  it('다른 점검을 먼저 열어도 남아 있다', () => {
    markShooting({ sheetId: 's6', waiting: 0, pano: true });
    expect(takeShooting(only('other'))).toBeNull();
    expect(takeShooting(only('s6'))).toMatchObject({ sheetId: 's6', pano: true });
  });
  it('한나절 지난 것·제대로 닫은 것은 없다', () => {
    markShooting({ sheetId: 's6', waiting: 0 });
    expect(takeShooting(only('s6'), Date.now() + RESUME_MS + 1)).toBeNull();
    markShooting({ sheetId: 's6', waiting: 0 });
    clearShooting();
    expect(takeShooting(only('s6'))).toBeNull();
  });
});

describe('찍는 동안 화면 켜 두기', () => {
  const heard = new Map<string, () => void>();
  const locks: { released: boolean; release(): Promise<void> }[] = [];
  const held = () => locks.filter((l) => !l.released).length;
  beforeEach(() => {
    vi.useFakeTimers();
    heard.clear();
    locks.length = 0;
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (n: string, f: () => void) => heard.set(n, f), removeEventListener: (n: string) => heard.delete(n) });
    vi.stubGlobal('navigator', {
      wakeLock: {
        request: async () => {
          const l = { released: false, release: async () => void (l.released = true) };
          locks.push(l);
          return l;
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('3분 동안 아무것도 안 누르면 풀고, 누르면 다시 건다', async () => {
    const off = keepAwake();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(held()).toBe(1);
    heard.get('pointerdown')!();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(held()).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(held()).toBe(0);
    heard.get('pointerdown')!();
    await vi.advanceTimersByTimeAsync(10);
    expect([held(), locks.length]).toEqual([1, 2]);
    off();
    expect(held()).toBe(0);
    expect(heard.size).toBe(0);
  });
});

describe('360 자리·층을 지우기 전에', () => {
  const old = { id: 'pano-1', createdAt: Date.now() - RESUME_MS - 1000 };
  const today = { id: 'pano-2', createdAt: Date.now() - 60_000 };
  it('사무실이 사진을 넣은 자리는 지우지 않는다', async () => {
    server.get.mockResolvedValue({ view: { panos: { photos: [{ pinId: 'pano-1' }] } } });
    expect(await whyKeepPanos('p', [old], '자리')).toMatch(/360 사진 1장/);
    expect(await whyKeepPanos('p', [today], '자리')).toBeNull();
  });
  it('인터넷이 없으면 오늘 누른 자리만 지울 수 있다', async () => {
    server.get.mockRejectedValue(new Error('offline'));
    expect(await whyKeepPanos('p', [today], '자리')).toBeNull();
    expect(await whyKeepPanos('p', [today, old], '층')).toMatch(/인터넷이 될 때/);
    expect(await whyKeepPanos('p', [], '층')).toBeNull();
  });
});
