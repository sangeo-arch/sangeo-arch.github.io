/**
 * 붙일 보고서 항목 고르기 창 — 「층별로 보기」와 「사진에 항목 붙이기」가 같이 쓴다(2026-12-31).
 * 항목을 누르면 고른 사진 모두에 바로 붙고, 알림의 「되돌리기」로 방금 붙인 것만 뺀다.
 */
import { useState } from 'preact/hooks';
import { SEUMTEO_GROUPS, tagOf, type ProjectView, type SeumteoItem } from '../shared/sync-model';
import { attachTags, eul } from './DashParts';
import { pageThumbFile, thumbFile, ukey, type UrlMap } from './dashUtil';
import { BottomSheet, toast } from './ui';

/** 창 위에 보여 줄 고른 사진 수 */
const PEEK_MAX = 5;

export function TagPicker(props: {
  pid: string;
  view: ProjectView;
  urls: UrlMap;
  /** 고른 사진·자료 쪽 */
  ids: readonly string[];
  /** 그 가운데 지금 화면에 안 보이는 것 */
  hidden: number;
  /** 붙인 뒤(고르기 비우고 다시 읽기) */
  onDone(): void | Promise<void>;
  /** 되돌린 뒤(다시 읽기만 — 그사이 새로 고른 사진은 그대로 둔다) */
  onChanged(): void | Promise<void>;
  onClose(): void;
}) {
  const { ids, hidden, view } = props;
  const [q, setQ] = useState('');
  const flat = (s: string) => s.replace(/[\s·.]/g, '');
  const all = [...view.photos.map((p) => ({ id: p.id, tags: p.tags, thumb: thumbFile(p) })), ...(view.docs ?? []).flatMap((d) => d.pages.map((p) => ({ id: p.id, tags: p.tags, thumb: pageThumbFile(p) })))];
  const picked = all.filter((x) => ids.includes(x.id));
  // 이 점검에서 이미 쓴 항목을 많이 쓴 차례로 — 47개 가운데 다시 찾지 않게
  const count = new Map<string, number>();
  for (const t of all.flatMap((x) => x.tags)) count.set(t, (count.get(t) ?? 0) + 1);
  const used = SEUMTEO_GROUPS.flatMap((g) => g.items)
    .filter((it) => count.has(tagOf(it)))
    .sort((x, y) => count.get(tagOf(y))! - count.get(tagOf(x))!)
    .slice(0, 6);
  /** 고른 사진 모두에 이미 붙어 있는 항목 */
  const onAll = (it: SeumteoItem) => picked.length > 0 && picked.every((x) => x.tags.includes(tagOf(it)));

  /** 고른 사진 가운데 이미 붙어 있는 장수 */
  const someOf = (it: SeumteoItem) => picked.filter((x) => x.tags.includes(tagOf(it))).length;

  const pick = async (it: SeumteoItem) => {
    const tag = tagOf(it);
    if (!picked.length) return toast('고른 사진이 없어요. 사진을 먼저 골라 주세요.', true);
    if (onAll(it)) return toast('고른 사진에 이미 붙어 있는 항목이에요.');
    props.onClose();
    const add = picked.filter((x) => !x.tags.includes(tag)).map((x) => ({ photoId: x.id, tag }));
    if (await attachTags(props.pid, add, `사진 ${ids.length}장에 「${tag}」${eul(tag)} 붙였어요.`, props.onChanged)) await props.onDone();
  };

  const groups = SEUMTEO_GROUPS.map((g) => ({ ...g, items: g.items.filter((it) => flat(`${it.code}${it.name}`).includes(flat(q))) })).filter((g) => g.items.length > 0);
  const button = (it: SeumteoItem) => (
    <button key={it.code} class="btn btn-secondary dash-item" type="button" onClick={() => pick(it)}>
      <span class="code num">{it.code}</span> <span>{it.name}</span>
      {onAll(it) ? <span class="on"> ✓ 붙음</span> : someOf(it) > 0 && <span class="some num"> {someOf(it)}장에만 붙음</span>}
    </button>
  );
  return (
    <BottomSheet title={`사진 ${ids.length}장에 붙일 항목`} onClose={props.onClose} closeLabel="그만두기">
      {hidden > 0 && (
        <p class="notice" data-testid="hidden-picked">
          고른 {ids.length}장 가운데 {hidden}장은 지금 화면에 안 보여요(다른 층 등). 그 사진에도 붙어요.
        </p>
      )}
      <div class="dash-peek" aria-hidden="true">
        {picked.slice(0, PEEK_MAX).map((x) => {
          const src = x.thumb ? props.urls.get(ukey(x.thumb.kind, x.thumb.id)) : null;
          return src ? <img key={x.id} src={src} alt="" /> : <span key={x.id} class="noimg" />;
        })}
        {picked.length > PEEK_MAX && <span class="cap num">외 {picked.length - PEEK_MAX}장</span>}
      </div>
      <label class="dash-find">
        <span class="num">항목을 누르면 사진 {ids.length}장에 붙고 창이 닫혀요.</span>
        <input class="input" type="search" aria-label="항목 이름으로 찾기" placeholder="항목 이름으로 찾기 (예: 배수)" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </label>
      {!flat(q) && (
        <div class="dash-jump" role="group" aria-label="묶음으로 가기">
          {SEUMTEO_GROUPS.map((g) => (
            <button key={g.code} class="link" type="button" onClick={() => document.getElementById(`items-${g.code}`)?.scrollIntoView({ block: 'start' })}>
              <span class="dash-wide-only">{g.code} </span>
              {g.name}
            </button>
          ))}
        </div>
      )}
      {used.length > 0 && !flat(q) && (
        <section class="dash-used" data-testid="used-items">
          <h3>이 점검에서 쓴 항목</h3>
          <div>{used.map(button)}</div>
        </section>
      )}
      <div class="dash-groups">
        {groups.map((g) => (
          <section key={g.code} id={`items-${g.code}`}>
            <h3>
              {g.code} {g.name}
            </h3>
            <div class="dash-items">{g.items.map(button)}</div>
          </section>
        ))}
        {groups.length === 0 && <p class="empty">그런 이름의 항목이 없어요. 더 짧게 적어 보세요.</p>}
      </div>
    </BottomSheet>
  );
}
