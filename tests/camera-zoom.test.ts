/** 2026-12-14 사장님 「멀리 있는 걸 가까이, 가까이 있는 걸 멀리 찍어야 해」 — 앱 안 카메라 확대·축소 계산 */
import { describe, expect, it } from 'vitest';
import { clampZoom, digitalCrop, DIGITAL_ZOOM, digitalZoom, hardwareZoom, hwZoomValue, isBackCameraLabel, lensName, zoomChips, zoomLabel } from '../src/lib/camera';

describe('카메라 자체 확대 범위', () => {
  it('안드로이드 흔한 값(1~8, 0.1 눈금): 1배 = 1', () => {
    const r = hardwareZoom({ min: 1, max: 8, step: 0.1 }, 1)!;
    expect(r.min).toBe(1);
    expect(r.max).toBe(8);
    expect(r.hw).toEqual({ min: 1, max: 8, step: 0.1, base: 1 });
    expect(zoomChips(r)).toEqual([1, 2, 4, 8]);
    expect(hwZoomValue(2.34, r)).toBe(2.3);
    expect(hwZoomValue(20, r)).toBe(8);
  });
  it('1보다 작은 값을 주는 기기(0.6~10): 넓게 단추가 생기고 1배는 지금 값', () => {
    const r = hardwareZoom({ min: 0.6, max: 10, step: 0.1 }, 1)!;
    expect(r.min).toBeCloseTo(0.6);
    expect(zoomChips(r)).toEqual([0.6, 1, 2, 4, 8]);
    expect(hwZoomValue(0.6, r)).toBe(0.6);
  });
  it('백분율 단위(100~400)도 1배 = 지금 값으로 맞춘다', () => {
    const r = hardwareZoom({ min: 100, max: 400, step: 1 }, 100)!;
    expect(r.min).toBe(1);
    expect(r.max).toBe(4);
    expect(hwZoomValue(2, r)).toBe(200);
    expect(zoomChips(r)).toEqual([1, 2, 4]);
  });
  it('10배 넘게는 안 키운다', () => {
    expect(hardwareZoom({ min: 1, max: 100, step: 0.1 }, 1)!.max).toBe(10);
  });
  it('쓸 만한 확대가 없거나 값이 이상하면 화면 확대로(null)', () => {
    expect(hardwareZoom(undefined, undefined)).toBeNull();
    expect(hardwareZoom({ min: 1, max: 1 }, 1)).toBeNull();
    expect(hardwareZoom({ min: 1, max: 1.2 }, 1)).toBeNull();
    expect(hardwareZoom({ min: 0, max: 4 }, 1)).toBeNull();
  });
  it('지금 값을 모르면: 최솟값이 1 이상이면 그것, 아니면 1', () => {
    expect(hardwareZoom({ min: 1, max: 5 }, undefined)!.hw!.base).toBe(1);
    expect(hardwareZoom({ min: 0.5, max: 5 }, undefined)!.hw!.base).toBe(1);
  });
});

describe('화면 확대', () => {
  it('범위는 영상 크기로(잘라 낸 사진 짧은 변 540px 이상), 4배까지', () => {
    expect(digitalZoom(3840, 2160)).toEqual({ min: 1, max: 4, hw: null });
    expect(digitalZoom(1920, 1080)).toEqual({ min: 1, max: 2, hw: null });
    expect(digitalZoom(1080, 1920).max).toBe(2);
    expect(digitalZoom(1280, 720).max).toBe(1.3);
    expect(digitalZoom(640, 480).max).toBe(1);
    expect(digitalZoom(0, 0)).toEqual(DIGITAL_ZOOM);
    expect(zoomChips(digitalZoom(3840, 2160))).toEqual([1, 2, 4]);
    expect(zoomChips(digitalZoom(1920, 1080))).toEqual([1, 2]);
    const r = digitalZoom(3840, 2160);
    expect(clampZoom(9, r)).toBe(4);
    expect(clampZoom(0.3, r)).toBe(1);
    expect(clampZoom(Number.NaN, r)).toBe(1);
  });
  it('찍는 부분 = 미리 보기에 보이는 만큼(가운데)', () => {
    // 세로 화면(375×600)에 세로 그림(1080×1920): 그림이 칸 안에 다 들어감
    expect(digitalCrop(375, 600, 1080, 1920, 1)).toEqual({ fx: 1, fy: 1 });
    const c2 = digitalCrop(375, 600, 1080, 1920, 2);
    // 위아래가 꽉 차는 경우: 세로는 정확히 1/2, 가로는 칸 폭만큼(그림 폭보다 칸이 넓으면 더 보임)
    expect(c2.fy).toBeCloseTo(0.5);
    expect(c2.fx).toBeCloseTo(Math.min(1, 375 / ((1080 * 600) / 1920) / 2));
    // 가로 그림을 세로 화면에: 2배여도 위아래(검은 띠 있던 쪽)는 칸이 남아 더 보인다
    const c3 = digitalCrop(375, 600, 1920, 1080, 2);
    expect(c3.fx).toBeCloseTo(0.5);
    expect(c3.fy).toBeCloseTo(Math.min(1, 600 / ((1080 * 375) / 1920) / 2));
  });
});

describe('배율 글자·렌즈', () => {
  it('배율 글자', () => {
    expect(zoomLabel(1)).toBe('1×');
    expect(zoomLabel(2.44)).toBe('2.4×');
    expect(zoomLabel(0.6)).toBe('0.6×');
    expect(zoomLabel(3.98)).toBe('4×');
  });
  it('뒤쪽 렌즈만(앞 카메라·이름 없음 빼고)', () => {
    expect(isBackCameraLabel('camera2 0, facing back')).toBe(true);
    expect(isBackCameraLabel('camera2 1, facing front')).toBe(false);
    expect(isBackCameraLabel('후면 울트라 와이드 카메라')).toBe(true);
    expect(isBackCameraLabel('전면 카메라')).toBe(false);
    expect(isBackCameraLabel('')).toBe(false);
  });
  it('렌즈 이름(아이폰은 이름으로 앎)', () => {
    expect(lensName('후면 울트라 와이드 카메라')).toBe('넓게');
    expect(lensName('Back Ultra Wide Camera')).toBe('넓게');
    expect(lensName('후면 망원 카메라')).toBe('망원');
    expect(lensName('후면 트리플 카메라')).toBe('자동');
    expect(lensName('camera2 2, facing back')).toBe('');
  });
});
