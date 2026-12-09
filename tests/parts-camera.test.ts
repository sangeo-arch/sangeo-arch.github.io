/** 2026-12-09 사장님 요청: 부위 여러 개 고르기 · 앱 안 카메라 방향 계산 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { bodyAngle, cameraFileName, rotatedSize, shotRotation, signFrom, signOfScore, signScore } from '../src/lib/camera';
import { fileLocation, locationLabel } from '../src/lib/record';
import { seumteoCaption } from '../src/lib/seumteo';
import { parseFieldRequest } from '../src/shared/sync-model';

describe('부위', () => {
  it('위치 글: 이름 + 부위, 하나만 있어도 됨', () => {
    expect(locationLabel({ location: '남자 화장실', parts: ['벽', '천정'] })).toBe('남자 화장실 (벽·천정)');
    expect(locationLabel({ location: '', parts: ['바닥'] })).toBe('바닥');
    expect(locationLabel({ location: '계단실', parts: [] })).toBe('계단실');
    expect(locationLabel({ location: ' 계단실 ' })).toBe('계단실');
  });
  it('파일 이름용 위치: 이름_부위', () => {
    expect(fileLocation({ location: '남자 화장실', parts: ['천정', '설비'] })).toBe('남자 화장실_천정·설비');
    expect(fileLocation({ location: '', parts: ['창호'] })).toBe('창호');
    expect(fileLocation({ location: '옥상' })).toBe('옥상');
  });
  it('세움터 설명에 부위가 들어간다', () => {
    expect(seumteoCaption({ location: '남자 화장실', parts: ['천정'], measures: [] }, '1층')).toBe('남자 화장실 천정 현황');
    expect(seumteoCaption({ location: '', parts: ['벽', '바닥'] }, '지하1층')).toBe('벽·바닥 현황');
    expect(seumteoCaption({ location: '' }, '지하1층')).toBe('지하1층 현황');
  });
  it('서버 형식: 부위를 받고, 글자가 아닌 값·빈칸은 버리고, 없으면 칸 자체가 없다', () => {
    const base = { id: 'proj_0001', name: '점검', date: '2026-12-09', createdAt: 1, updatedAt: 1 };
    const pin = { id: 'pin_00001', sheetId: 'sheet_0001', number: 1, x: 0.5, y: 0.5, location: '', memo: '', createdAt: 1, updatedAt: 1 };
    const r = parseFieldRequest({ project: base, pins: [{ ...pin, parts: ['벽', 3, '', '천정'] }] }, 'proj_0001', 10);
    expect(r.req.pins[0].parts).toEqual(['벽', '천정']);
    const r2 = parseFieldRequest({ project: base, pins: [pin] }, 'proj_0001', 10);
    expect('parts' in r2.req.pins[0]).toBe(false);
  });
});

describe('앱 안 카메라 방향', () => {
  it('중력 센서 → 몸체 각도(똑바로 0, 윗부분 왼쪽 90, 거꾸로 180, 윗부분 오른쪽 270)', () => {
    expect(bodyAngle(0, 9.8, 90)).toBe(0);
    expect(bodyAngle(9.8, 0, 0)).toBe(90);
    expect(bodyAngle(0, -9.8, 0)).toBe(180);
    expect(bodyAngle(-9.8, 0, 0)).toBe(270);
  });
  it('바닥·천정을 찍으려 눕히면 직전 방향을 그대로 쓴다', () => {
    expect(bodyAngle(0.5, 0.8, 90)).toBe(90);
    expect(bodyAngle(1, 2, 270)).toBe(270);
  });
  it('대각선(경계)에서는 바꾸지 않는다', () => {
    expect(bodyAngle(6.9, 6.9, 0)).toBe(0);
    expect(bodyAngle(6.9, 6.9, 90)).toBe(90);
  });
  it('찍은 그림 돌리기: 화면이 돌아가 있으면 0, 세로 화면이면 몸체 각도', () => {
    // 화면이 가로로 돌아가 있으면 미리 보기가 이미 바로 서 있다 → 돌리지 않음(센서 값과 상관없이)
    expect(shotRotation(90, 90)).toBe(0);
    expect(shotRotation(270, 270)).toBe(0);
    expect(shotRotation(0, 90)).toBe(0); // 2026-12-09 검토: 센서를 아직 모를 때 가로 사진이 돌아가던 문제
    expect(shotRotation(270, -90)).toBe(0); // 일부 브라우저는 −90 으로 알려 줌
    // 세로 화면(자동 회전 꺼짐)에서는 몸체 각도만큼
    expect(shotRotation(90, 0)).toBe(90);
    expect(shotRotation(270, 0)).toBe(270);
    expect(shotRotation(180, 0)).toBe(180);
    expect(shotRotation(0, 0)).toBe(0);
    // 센서 값이 없으면(아이폰 권한 거절 등) 화면 그대로
    expect(shotRotation(null, 0)).toBe(0);
    expect(bodyAngle(0.5, 0.5, null)).toBeNull();
  });

  it('센서 부호는 화면 방향과 견주어 정한다(세워 들었을 때만)', () => {
    expect(signFrom(0, 9.8, 0)).toBe(1);
    expect(signFrom(0, -9.8, 0)).toBe(-1); // 거꾸로 읽는 기기
    expect(signFrom(9.8, 0, 90)).toBe(1);
    expect(signFrom(-9.8, 0, 90)).toBe(-1);
    expect(signFrom(-9.8, 0, -90)).toBe(1);
    expect(signFrom(9.8, 0, 0)).toBe(0); // 자동 회전 꺼짐 + 눕힘: 모름
    expect(signFrom(0.5, 0.5, 0)).toBe(0); // 바닥을 향함: 모름
  });

  it('센서 부호는 쌓아서 정한다: 잠깐 거꾸로 든 것(화면이 안 돌아감)으로는 안 뒤집힌다', () => {
    let s = 0;
    expect(signOfScore(s)).toBe(0);
    for (let i = 0; i < 19; i++) s = signScore(s, 1);
    expect(signOfScore(s)).toBe(0); // 아직 모름
    for (let i = 0; i < 600; i++) s = signScore(s, 1); // 바로 든 채 10초
    expect(signOfScore(s)).toBe(1);
    for (let i = 0; i < 180; i++) s = signScore(s, -1); // 3초 동안 「거꾸로」로 보임
    expect(signOfScore(s)).toBe(1);
    for (let i = 0; i < 100; i++) s = signScore(s, 0); // 모름은 점수를 안 바꿈
    expect(signOfScore(s)).toBe(1);
    // 처음부터 거꾸로 읽는 기기는 금방 −1
    let r = 0;
    for (let i = 0; i < 25; i++) r = signScore(r, -1);
    expect(signOfScore(r)).toBe(-1);
  });
  it('돌린 그림 크기', () => {
    expect(rotatedSize(1080, 1920, 90)).toEqual({ w: 1920, h: 1080 });
    expect(rotatedSize(1080, 1920, 180)).toEqual({ w: 1080, h: 1920 });
  });
  it('파일 이름', () => {
    expect(cameraFileName(new Date(2026, 11, 9, 14, 3, 5).getTime(), 3)).toBe('IMG_20261209_140305_3.jpg');
  });
});
