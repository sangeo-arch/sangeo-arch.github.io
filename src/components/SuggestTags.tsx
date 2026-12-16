/** 「보고서 항목 제안」 — 맞는 항목을 확인하고 「맞아요」를 누르면 그 핀의 항목 없는 사진에 붙는다 */
import { useState } from 'preact/hooks';
import { suggestFor } from '../lib/suggest';
import { tagOf, type ViewPhoto, type WirePin } from '../shared/sync-model';
import { friendly } from './DashParts';
import { patchTags } from './dashUtil';
import { runBusy, toast } from './ui';

/** 이보다 많으면 접어 둔다 */
const SHOW_MAX = 4;

export function SuggestTags(props: { pid: string; pin: WirePin; floorName: string; photos: readonly ViewPhoto[]; onChanged(): void | Promise<void> }) {
  const s = suggestFor(props.pin, props.floorName, props.photos);
  // 하나둘이면 미리 골라 두고, 여럿이면 맞는 것을 사람이 고른다
  const codes = s?.items.map((i) => i.code).join(',') ?? '';
  const [pick, setPick] = useState<{ codes: string; on: ReadonlySet<string> } | null>(null);
  const [open, setOpen] = useState(false);
  if (!s) return null;
  const on = pick?.codes === codes ? pick.on : new Set(s.items.length <= 2 ? s.items.map((i) => i.code) : []);
  const toggle = (code: string) => {
    const n = new Set(on);
    if (n.has(code)) n.delete(code);
    else n.add(code);
    setPick({ codes, on: n });
  };
  const attach = async () => {
    const tags = s.items.filter((i) => on.has(i.code)).map(tagOf);
    const done = await runBusy('항목 붙이는 중', () =>
      friendly(async () => {
        await patchTags(props.pid, { add: s.photoIds.flatMap((photoId) => tags.map((tag) => ({ photoId, tag }))) });
        return true;
      }),
    );
    if (!done) return;
    toast(`사진 ${s.photoIds.length}장에 ${tags.length > 1 ? `항목 ${tags.length}개를` : `「${tags[0]}」을`} 붙였어요.`);
    await props.onChanged();
  };
  return (
    <div class="dash-suggest" data-testid="suggest">
      <p>
        <strong>보고서 항목 제안</strong>{' '}
        <span class="cap">
          항목 없는 사진 {s.photoIds.length}장{s.items.length > 2 ? ' · 맞는 항목을 누르세요' : ''}
        </span>
      </p>
      {s.items.length > SHOW_MAX && !open ? (
        <button class="link" type="button" onClick={() => setOpen(true)}>
          제안 {s.items.length}개 보기
        </button>
      ) : (
        <>
          <div class="chips">
            {s.items.map((i) => (
              <button key={i.code} type="button" class="chip" aria-pressed={on.has(i.code)} onClick={() => toggle(i.code)}>
                {i.code} {i.name}
              </button>
            ))}
          </div>
          <button class="btn btn-secondary" type="button" disabled={!on.size} onClick={attach}>
            맞아요, 붙이기
          </button>
        </>
      )}
    </div>
  );
}
