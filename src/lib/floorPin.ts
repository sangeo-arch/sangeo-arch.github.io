/**
 * 「층 사진」 묶음(2026-12-15 사무실, 2026-12-16 휴대폰) — 화면·저장소를 모르는 작은 규칙만.
 *
 * 사진은 늘 기록(핀) 하나에 속하므로, 도면에 자리가 없는 사진(바로 찍은 사진·옮긴 사진·휴대폰 카메라 사진)은 층마다 하나인
 * 「층 사진」 기록에 담는다. id 가 이 글자로 시작하면 도면에 핀으로 그리지 않고 번호도 보이지 않는다.
 * id 가 층 id 로 정해져 있어 휴대폰 두 대와 사무실 PC 가 따로 만들어도 한 기록에 모인다.
 *
 * **이 기록에는 지운 기록(tombstone)을 절대 남기지 않는다** — id 가 모든 기기에서 같아서, 한 기기의 지운 기록이 다른 기기가 찍은 사진까지 숨긴다.
 */
import { FLOOR_PIN, isFloorPinId } from '../shared/sync-model';
import { isPano } from './panoPin';
import { defaultPlace } from './record';
import type { Pin } from './types';

// 앞 글자는 서버와 같이 쓴다(서버가 이 id 의 지운 기록을 받지 않는다)
export { FLOOR_PIN };
export const isUnplaced = (pin: { id: string }): boolean => isFloorPinId(pin.id);
/** 층 사진 기록 id. 사무실 휴지통에 간 기록이 있으면 n 을 올려 새로 만든다(되살리면 지운 사진까지 돌아오므로 다시 쓰지 않음) */
export const floorPinId = (sheetId: string, n = 1): string => `${FLOOR_PIN}${n > 1 ? `${n}-` : ''}${sheetId.slice(-54)}`;

/**
 * 휴대폰이 계속 사진을 넣는 바로 그 묶음인지. 사무실에서 합치며 만든 자리 없는 기록(글·녹음이 들 수 있음)과 다르다 —
 * 이 묶음만 통째로 숨기면 안 된다(뒤에 찍은 사진까지 안 보임)
 */
export const isPhoneFloorPin = (pin: Pick<Pin, 'id' | 'sheetId'>): boolean => pin.id === floorPinId(pin.sheetId);

/** 이 층에서 가장 큰 핀 번호(층 사진 묶음은 번호가 없는 것으로, 360 자리는 번호를 따로 세는 것으로 본다) */
export const maxPinNumber = (pins: readonly Pick<Pin, 'id' | 'sheetId' | 'number'>[], sheetId: string): number =>
  pins.reduce((m, p) => (p.sheetId === sheetId && !isUnplaced(p) && !isPano(p) && p.number > m ? p.number : m), 0);

/** 휴대폰에서 만드는 층 사진 기록 */
export function newFloorPin(sheet: { id: string; projectId: string; name: string }, pins: readonly Pin[], now: number): Pin {
  return {
    id: floorPinId(sheet.id),
    projectId: sheet.projectId,
    sheetId: sheet.id,
    // 보이지 않는 번호(서버가 1 이상을 요구해서 채워 둔다)
    number: maxPinNumber(pins, sheet.id) + 1,
    x: 0.5,
    y: 0.5,
    location: '',
    memo: '',
    place: defaultPlace(sheet.name),
    createdAt: now,
    updatedAt: now,
  };
}
