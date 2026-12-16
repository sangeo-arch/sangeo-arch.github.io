/**
 * 사무실: 현장에서 고른 분류를 보고 세움터 항목을 **제안만** 한다(2026-12-16). 「맞아요」를 눌러야 붙는다.
 * 항목이 하나라도 붙은 사진은 사람이 정한 것으로 보고 다시 묻지 않는다. 나중에 올라온 사진은 다시 여쭌다.
 */
import { SEUMTEO_ITEMS, type SeumteoItem, type ViewPhoto, type WirePin } from '../shared/sync-model';
import { suggestCodes } from './fieldClass';

export interface Suggestion {
  items: SeumteoItem[];
  /** 아직 항목이 없는 사진 */
  photoIds: string[];
}

export function suggestFor(pin: Pick<WirePin, 'parts' | 'place'>, floorName: string, photos: readonly Pick<ViewPhoto, 'id' | 'tags'>[]): Suggestion | null {
  const photoIds = photos.filter((p) => p.tags.length === 0).map((p) => p.id);
  if (!photoIds.length) return null;
  const codes = suggestCodes(pin, floorName);
  const items = codes.map((c) => SEUMTEO_ITEMS.find((i) => i.code === c)).filter((i): i is SeumteoItem => !!i);
  return items.length ? { items, photoIds } : null;
}
