/**
 * 사무실 화면 「층별로 보기」(2026-12-15 사장님 「핀 위치를 제대로 알기 어렵게 되어 있어」「한 번에 내려받기가 없어서」).
 * 왼쪽 층 목록 · 가운데 도면과 핀 · 오른쪽 사진. 핀을 누르면 그 사진이 맨 앞으로, 사진을 누르면 그 핀이 크고 짙게.
 * 받기 네 가지(전체·이 층·고른 사진·한 장)와 다른 층으로 옮기기도 여기서.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { go } from '../hooks';
import { isOfficeFloor } from '../lib/officeRegister';
import { hasContent, hasText, notMoved, officeFloors, photoPlaces, photoTitles, pinWord, planMove, planMoveBack, wireProjectOf, withLost, type MovePlan, type OfficeFloor, type PinGroup } from '../lib/officePhotos';
import { officeClient, sendItems } from '../lib/officeUpload';
import { recordText } from '../lib/record';
import { api } from '../lib/sync/api';
import { tagCode, type ProjectView } from '../shared/sync-model';
import { AudioPlay, BigPhoto, FloorNav, FloorPicker, afterTrash, friendly, keepFirst, keepSeen, receivePhotos, toPlace, usePlanImages, type AnyFloor, type BigItem, type PlanImage } from './DashParts';
import { ImportPanel } from './DashImport';
import { PanoImport } from './PanoImport';
import { Legend, PanoView } from './PanoView';
import { panoSpots, type PanoSpot } from '../lib/panoPin';
import { MergePanel } from './DashMerge';
import { dropEmptyFloor, trashPhoto } from './DashTrash';
import { setupPath } from './DashRegister';
import { PlanViewer } from './PlanViewer';
import { SuggestTags } from './SuggestTags';
import { TagPicker } from './TagPicker';
import { patchTags, thumbFile, ukey, type UrlMap } from './dashUtil';
import { BottomSheet, confirmDialog, isTouchOnly, runBusy, toast } from './ui';

interface Moved {
  plan: MovePlan;
  to: AnyFloor;
}

export function FloorTab(props: { pid: string; view: ProjectView; urls: UrlMap; onInner(open: boolean): void; onChanged(): void | Promise<void> }) {
  const { pid, view, urls } = props;
  const floors = useMemo(() => officeFloors(view), [view]);
  const names = useMemo(() => photoPlaces(view, floors), [view, floors]);
  const titles = useMemo(() => photoTitles(floors), [floors]);
  // 도면 없는 곳은 무엇이라도 들어 있을 때만(사무실에서 잘못 만든 빈 층이 목록에 남지 않게)
  const spots = useMemo(() => panoSpots(withLost(view)), [view]);
  const listed = floors.filter((f) => f.sheet.kind === 'plan' || f.groups.some((g) => g.placed || hasContent(g)) || spots.some((s) => s.pin.sheetId === f.sheet.id));
  const blank360 = useMemo(() => blankText(spots, listed), [spots, floors]);
  const [floorId, setFloorId] = useState<string>('');
  const floor = listed.find((f) => f.sheet.id === floorId) ?? listed.find((f) => f.photos.length > 0) ?? listed[0];
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 도면에서 누른 핀 — 그 사진 묶음이 맨 앞으로 온다 */
  const [topPin, setTopPin] = useState<string | null>(null);
  /** 크게 보이는 핀(핀을 누르거나 사진을 누르면) */
  const [hotPin, setHotPin] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; nonce: number; keep: boolean } | null>(null);
  const [viewing, setViewing] = useState<BigItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [moved, setMoved] = useState<Moved | null>(null);
  const [panel, setPanel] = useState<'import' | 'merge' | 'gather' | { spot: string } | null>(null);
  const photosRef = useRef<HTMLElement>(null);
  const { plans, load } = usePlanImages(pid);

  const sheet = floor?.sheet;
  useEffect(() => {
    if (!panel && sheet?.kind === 'plan' && sheet.uploaded) void load(sheet.id);
  }, [sheet?.id, sheet?.uploaded, panel]);
  // 화면에서 사라진 사진은 고른 것에서도 뺀다
  useEffect(() => {
    const ids = new Set(view.photos.map((p) => p.id));
    setSelected((s) => ([...s].every((id) => ids.has(id)) ? s : new Set([...s].filter((id) => ids.has(id)))));
  }, [view]);

  /** 안쪽 화면이 열려 있나 — 그 자리가 지워졌으면 층 화면이 보인다 */
  const inside = typeof panel === 'string' || (!!panel && spots.some((s) => s.pin.id === panel.spot));
  useLayoutEffect(() => props.onInner(inside), [inside]);

  if (panel === 'import') return <ImportPanel pid={pid} view={view} onChanged={props.onChanged} onClose={() => setPanel(null)} />;
  if (panel === 'merge') return <MergePanel pid={pid} view={view} onChanged={props.onChanged} onClose={() => setPanel(null)} />;

  if (panel === 'gather') return <PanoImport pid={pid} view={view} plans={{ plans, load }} onChanged={props.onChanged} onClose={(id) => (id && setFloorId(id), setPanel(null))} />;
  if (panel && spots.some((s) => s.pin.id === panel.spot))
    return (
      <PanoView
        pid={pid}
        view={view}
        urls={urls}
        plans={{ plans, load }}
        spotId={panel.spot}
        onSpot={(id) => setPanel({ spot: id })}
        onGather={() => setPanel('gather')}
        onChanged={props.onChanged}
        onClose={() => {
          setFloorId(spots.find((s) => s.pin.id === panel.spot)?.pin.sheetId ?? floorId);
          setPanel(null);
        }}
      />
    );

  const openFloor = (id: string) => {
    setFloorId(id);
    setTopPin(null);
    setHotPin(null);
    setFocus(null);
  };
  const showPin = (id: string, keep: boolean) => {
    setHotPin(id);
    setFocus((f) => ({ id, nonce: (f?.nonce ?? 0) + 1, keep }));
  };
  const tapPin = (id: string) => {
    setTopPin(id);
    setHotPin(id);
    // 사진을 아래까지 내려 보던 중이면 맨 앞으로 온 묶음이 보이게
    requestAnimationFrame(() => {
      const el = photosRef.current;
      if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
    });
  };
  const toggle = (ids: string[], on?: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      const add = on ?? !ids.every((id) => n.has(id));
      for (const id of ids) if (add) n.add(id); else n.delete(id);
      return n;
    });

  const move = async (to: AnyFloor) => {
    setPicking(false);
    if (floor) setFloorId(floor.sheet.id);
    const ids = new Set(selected);
    const from = floors.map((f) => ({ name: f.sheet.name, id: f.sheet.id, n: f.photos.filter((p) => ids.has(p.id)).length })).filter((x) => x.n > 0 && x.id !== to.id);
    const n = from.reduce((s, x) => s + x.n, 0);
    if (!n) return toast(`고른 사진은 이미 「${to.name}」에 있어요.`);
    const ok = await confirmDialog({
      title: `사진 ${n}장을 「${to.name}」${toPlace(to.name).slice(to.name.length)} 옮길까요?`,
      message: `${from.map((x) => `${x.name} ${x.n}장`).join(', ')}을 옮겨요. 핀과 메모는 원래 자리에 남아요. 찍은 휴대폰의 화면은 바뀌지 않아요. 옮긴 뒤 그 휴대폰에서 원래 핀이나 층을 지우면 이 사진이 되돌아가거나 지워져요. 지우지 않게 알려 주세요.`,
      confirmLabel: '옮기기',
    });
    if (!ok) return;
    // 많이 옮기다 끊기면 앞부분만 옮겨질 수 있다 → 보낸 것을 적어 두고, 몇 장이 옮겨졌는지는 다시 읽은 점검으로 센다
    let sent: MovePlan | null = null;
    const ok2 = await runBusy('사진 옮기는 중', () =>
      friendly(async () => {
        const now = (await api.get(pid)).view;
        const plan = planMove(now, ids, to, Date.now());
        if (plan.tags.length) await patchTags(pid, { add: plan.tags });
        sent = plan;
        await sendItems(pid, wireProjectOf(now.project!), plan, officeClient);
        return true;
      }),
    );
    await props.onChanged();
    if (sent) setMoved({ plan: sent, to });
    if (ok2) setSelected(new Set());
  };
  const undoMove = async () => {
    if (!moved) return;
    const n = await runBusy('되돌리는 중', () =>
      friendly(async () => {
        const now = (await api.get(pid)).view;
        const back = planMoveBack(now, moved.plan, Date.now());
        await sendItems(pid, wireProjectOf(now.project!), back, officeClient);
        const there = new Set(now.photos.filter((p) => moved.plan.from.get(p.id) === p.pinId).map((p) => p.id));
        return { n: back.photos.length, stay: moved.plan.photos.filter((p) => !there.has(p.id)).length - back.photos.length };
      }),
    );
    await props.onChanged();
    if (!n) return;
    setMoved(null);
    const stay = n.stay > 0 ? ` ${n.stay}장은 원래 핀이 휴지통에 있거나 그사이 다른 곳으로 옮겨져 그대로예요.` : '';
    toast(n.n ? `사진 ${n.n}장을 원래 자리로 되돌렸어요.${stay}` : '되돌릴 사진이 없어요. 원래 핀이 휴지통에 있거나, 이미 다른 곳으로 옮겨졌어요.', !n.n || n.stay > 0);
  };

  // 아래쪽에서 골라 옮기면 안내와 「되돌리기」가 화면 위로 벗어나 있다 → 그리로 올린다
  const movedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (moved) movedRef.current?.scrollIntoView({ block: 'center' });
  }, [moved]);

  const shownGroups = floor ? orderGroups(floor.groups, topPin) : [];
  /** 크게 보기에서 넘겨 볼 차례 = 화면에 보이는 차례 */
  const strip: BigItem[] = shownGroups.flatMap((g) => g.photos.filter((p) => p.uploaded).map((p) => ({ kind: 'photo' as const, id: p.id, name: names.get(p.id)?.name ?? '', title: titles.get(p.id) })));

  const total = view.photos.length;
  // 화면을 다시 읽을 때마다 센다 — 휴대폰 시계가 빠르면 휴대폰이 다음에 올릴 때 원래 자리로 되돌아갈 수 있다
  // 옮긴 뒤 휴지통으로 보낸 사진은 「없어요」로 세지 않는다
  const gone = new Set(view.trash?.photos.map((p) => p.id));
  const movedPhotos = moved ? moved.plan.photos.filter((p) => !gone.has(p.id)) : [];
  const back = notMoved(view, { photos: movedPhotos }).length;
  const went = movedPhotos.length - back;
  return (
    <div class="dash-floor-tab">
      <div class="dash-tools">
        {/* 넓은 화면에서는 도면 제목 옆에 있다 */}
        {floor && (
          <button class="btn btn-secondary dash-narrow-only" type="button" disabled={!floor.photos.length && !floor.groups.some((g) => g.placed || g.audios.length)} onClick={() => receivePhotos(pid, { kind: 'floor', sheetId: floor.sheet.id })}>
            이 층 받기 {floor.photos.length > 0 && <span class="num">({floor.photos.length}장)</span>}
          </button>
        )}
        {/* 이 화면의 채운 단추는 하나. 더 급한 것(360 할 일, 고른 사진의 「항목 붙이기」)이 채워져 있으면 비켜 준다 */}
        <button class={`btn ${blank360 || selected.size > 0 || !total ? 'btn-secondary' : 'btn-primary'}`} type="button" disabled={!total && !view.audios.length} onClick={() => receivePhotos(pid, { kind: 'all' })}>
          전체 받기 <span class="num">(<span class="dash-wide-only">사진 </span>{total}장)</span>
        </button>
        <button class="btn btn-secondary" type="button" data-testid="add-photos" onClick={() => setAdding(true)}>
          사진 넣기
        </button>
        {!blank360 && (
          <button class="btn btn-secondary" type="button" data-testid="gather" onClick={() => setPanel('gather')}>
            360 사진 넣기
          </button>
        )}
      </div>
      {/* 지금 할 일이 있으면 그 말과 단추를 한 칸에 */}
      {blank360 && (
        <div class="dash-group dash-left" data-testid="todo-360">
          <p data-testid="blank-360">{blank360}</p>
          {/* 사진을 고르면 아래 「항목 붙이기」가 채워진다 → 채운 단추는 하나만 */}
          <button class={`btn ${selected.size > 0 ? 'btn-secondary' : 'btn-primary'}`} type="button" data-testid="gather" onClick={() => setPanel('gather')}>
            360 사진 넣기
          </button>
        </div>
      )}
      {adding && (
        <BottomSheet title="어떤 사진을 넣을까요?" onClose={() => setAdding(false)} closeLabel="그만두기">
          <ul class="list">
            {ADDS.map((x) => (
              <li key={x.to}>
                <button class="row-btn" type="button" data-testid={x.to} onClick={() => (setAdding(false), setPanel(x.to))}>
                  <span class="main">
                    <span class="name">{x.name}</span>
                    <span class="sub">{x.sub}</span>
                  </span>
                  <span class="go chev">›</span>
                </button>
              </li>
            ))}
          </ul>
        </BottomSheet>
      )}
      {moved && (
        <div class="box dash-moved" role="status" data-testid="moved" ref={movedRef}>
          {went > 0 && (
            <p>
              사진 {went}장을 「{moved.to.name}」{toPlace(moved.to.name).slice(moved.to.name.length)} 옮겼어요. <strong>휴대폰에서 원래 핀을 지우지 마세요.</strong> 옮긴 사진이 되돌아가거나 지워져요.
            </p>
          )}
          {back > 0 && <p style="color:var(--danger)">사진 {back}장은 「{moved.to.name}」에 없어요. 다시 골라 옮겨 주세요.</p>}
          <div class="link-row">
            {went > 0 && (
              <button class="link" type="button" onClick={undoMove}>
                되돌리기
              </button>
            )}
            <button class="link" type="button" onClick={() => (openFloor(moved.to.id), setMoved(null))}>
              「{moved.to.name}」 보기
            </button>
            <button class="link" type="button" onClick={() => setMoved(null)}>
              닫기
            </button>
          </div>
        </div>
      )}
      {!floor ? (
        <div class="empty">
          <p>{view.sheets.length ? '아직 도면이나 사진이 없어요. 휴대폰에서 사진을 찍으면 여기에 보여요.' : `아직 도면이 없어요.${isTouchOnly() ? ' 도면은 사무실 PC에서 넣어요.' : ''}`}</p>
          {!isTouchOnly() && (
            <button class="btn btn-primary" type="button" onClick={() => go(setupPath(pid))}>
              도면 넣기
            </button>
          )}
        </div>
      ) : (
        <div class={`dash-office${floor.sheet.kind === 'noplan' ? ' noplan' : ''}`}>
          <FloorNav
            testid="floor-list"
            items={listed.map((f) => {
              const n360 = spots.filter((s) => s.pin.sheetId === f.sheet.id).length;
              return { id: f.sheet.id, name: f.sheet.name || '(이름 없음)', note: f.photos.length ? `${f.photos.length}장` : n360 ? `360 ${n360}곳` : '사진 없음', warn: !f.photos.length && !n360 };
            })}
            value={floor.sheet.id}
            onPick={openFloor}
          />
          <FloorPlan pid={pid} onChanged={props.onChanged} floor={floor} spots={spots.filter((s) => s.pin.sheetId === floor.sheet.id)} onSpot={(id) => setPanel({ spot: id })} plan={plans.get(floor.sheet.id)} hotPin={hotPin} focus={focus} onTap={tapPin} onRetry={() => load(floor.sheet.id, true)} onReceive={() => receivePhotos(pid, { kind: 'floor', sheetId: floor.sheet.id })} />
          <section class="dash-floor-photos" ref={photosRef} data-testid="floor-photos">
            <div class="dash-item-head">
              <div>
                <h2>
                  사진 <span class="cap num">{floor.photos.length}장</span>
                </h2>
                {floor.photos.length > 0 && <p class="small muted">사진을 누르면 골라져요.</p>}
              </div>
              {floor.photos.length > 0 && (
                <button class="link" type="button" onClick={() => toggle(floor.photos.map((p) => p.id))}>
                  {floor.photos.every((p) => selected.has(p.id)) ? '이 층만 취소' : '이 층 모두 고르기'}
                </button>
              )}
            </div>
            {shownGroups.map((g) => (
              <Group
                key={g.pin.id}
                pid={pid}
                group={g}
                noplan={floor.sheet.kind === 'noplan'}
                floorName={floor.sheet.name}
                onChanged={props.onChanged}
                hot={g.pin.id === hotPin}
                urls={urls}
                selected={selected}
                nameOf={(id) => names.get(id)?.name ?? ''}
                onToggle={(id) => {
                  toggle([id]);
                  if (g.placed) showPin(g.pin.id, true);
                  else setHotPin(g.pin.id);
                }}
                onToggleAll={() => toggle(g.photos.map((p) => p.id))}
                onShow={() => showPin(g.pin.id, false)}
                onView={(id, name) => setViewing({ kind: 'photo', id, name, title: titles.get(id) })}
                onReceive={(id) => receivePhotos(pid, { kind: 'photos', ids: new Set([id]) })}
              />
            ))}
            {floor.photos.length === 0 && <p class="empty">{spots.some((s) => s.pin.sheetId === floor.sheet.id) ? `보고서 사진은 아직 없어요.${spots.some((s) => s.pin.sheetId === floor.sheet.id && s.photos.some((p) => p.uploaded)) ? ` ${floor.sheet.kind === 'noplan' ? '360 자리' : '네모'}를 누르면 360 사진에서 잘라 넣을 수 있어요.` : ''}` : '이 층에는 사진이 없어요.'}</p>}
            {/* 휴대폰에서 지운 층인데 빈 「층 사진」 묶음 때문에 남아 있을 수 있는 것. 사무실에서 넣은 층은 휴대폰에서 지우지 못하므로 권하지 않는다 */}
            {!isOfficeFloor(floor.sheet.id) && !spots.some((s) => s.pin.sheetId === floor.sheet.id) && floor.groups.length > 0 && floor.groups.every((g) => !g.placed && !hasContent(g)) && (
              <button class="link" type="button" data-testid="drop-floor" onClick={async () => (await dropEmptyFloor(pid, floor.sheet, view)) && props.onChanged()}>
                휴대폰에서 지운 층이면 목록에서 빼기
              </button>
            )}
          </section>
        </div>
      )}
      {selected.size > 0 && (
        <>
          <div class="dash-bar-space" />
          <div class="bottombar dash-bar wide-main">
            <div class="inner">
              <span class="hint num">사진 {selected.size}장 골랐어요{otherFloors(floors, floor, selected)}</span>
              <button class="link" type="button" onClick={() => setSelected(new Set())}>
                모두 취소
              </button>
              <button class="btn btn-secondary" type="button" onClick={() => setPicking(true)}>
                다른 층으로 옮기기
              </button>
              <button class="btn btn-secondary" type="button" onClick={() => receivePhotos(pid, { kind: 'photos', ids: selected })}>
                고른 사진 {selected.size}장 받기
              </button>
              <button class="btn btn-primary" type="button" data-testid="tag-selected" onClick={() => setTagging(true)}>
                항목 붙이기
              </button>
            </div>
          </div>
        </>
      )}
      {tagging && (
        <TagPicker
          pid={pid}
          view={view}
          urls={urls}
          ids={[...selected]}
          hidden={selected.size - (floor?.photos.filter((p) => selected.has(p.id)).length ?? 0)}
          onDone={() => {
            // 층을 고르지 않고 보던 중이면 그 층에 머문다
            if (floor) setFloorId(floor.sheet.id);
            setSelected(new Set());
            return props.onChanged();
          }}
          onChanged={props.onChanged}
          onClose={() => setTagging(false)}
        />
      )}
      {picking && (
        <FloorPicker
          title={`사진 ${selected.size}장을 어느 층으로 옮길까요?`}
          floors={view.sheets}
          note={(f) => `${floors.find((x) => x.sheet.id === f.id)?.photos.length ?? 0}장`}
          onPick={move}
          onClose={() => setPicking(false)}
        />
      )}
      {viewing && (
        <BigPhoto
          pid={pid}
          at={viewing}
          list={strip}
          onAt={setViewing}
          onTrash={async (x) => {
            const photo = view.photos.find((p) => p.id === x.id);
            if (!photo || !(await trashPhoto(pid, photo, '이'))) return;
            // 층을 고르지 않고 보던 중이면 그 층에 머문다(마지막 사진을 지우면 사진 있는 다음 층으로 넘어가 버린다)
            if (floor) setFloorId(floor.sheet.id);
            setViewing(afterTrash(strip, x.id));
            void props.onChanged();
          }}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

/** 자리만 누르고 360 사진을 아직 안 넣은 곳. 없으면 빈 글 */
function blankText(spots: readonly PanoSpot[], floors: readonly OfficeFloor[]): string {
  const blank = spots.filter((s) => !s.photos.some((p) => p.uploaded));
  if (!blank.length) return '';
  const by = floors.map((f) => ({ name: f.sheet.name || '(이름 없음)', n: blank.filter((s) => s.pin.sheetId === f.sheet.id).length })).filter((x) => x.n > 0);
  const where = by.slice(0, 4).map((x) => (by.length > 1 ? `${x.name}\u00a0${x.n}곳` : x.name));
  return `360 자리 ${blank.length}곳에 사진이 아직 없어요${where.length ? ` (${where.join(', ')}${by.length > 4 ? ` 외 ${by.length - 4}개 층` : ''})` : ''}.`;
}

/** 「사진 넣기」에서 고르는 두 가지 */
const ADDS = [
  { to: 'import', name: '휴대폰 사진 넣기', sub: '앱 없이 휴대폰 카메라로 찍은 사진을 층별로 넣어요' },
  { to: 'merge', name: '다른 점검에서 사진 가져오기', sub: '같은 건물이 점검 두 개로 나뉘었을 때 하나로 모아요' },
] as const;

/** 다른 층에서 고른 사진도 있으면 알린다(안 보이는 사진까지 옮기는 일이 없게) */
function otherFloors(floors: OfficeFloor[], now: OfficeFloor | undefined, selected: ReadonlySet<string>): string {
  const n = floors.filter((f) => f !== now).reduce((s, f) => s + f.photos.filter((p) => selected.has(p.id)).length, 0);
  return n ? ` (다른 층 ${n}장 포함)` : '';
}

/** 누른 핀의 묶음을 맨 앞으로. 아무것도 없는 핀은 눌렀을 때만 보인다 */
function orderGroups(groups: PinGroup[], topPin: string | null): PinGroup[] {
  const shown = groups.filter((g) => g.pin.id === topPin || hasContent(g));
  const top = shown.find((g) => g.pin.id === topPin);
  return top ? [top, ...shown.filter((g) => g !== top)] : shown;
}

// ── 가운데: 도면과 핀 ──────────────────────────────────────
function FloorPlan(props: {
  pid: string;
  onChanged(): void | Promise<void>;
  floor: OfficeFloor;
  /** 이 층의 360 자리 */
  spots: PanoSpot[];
  onSpot(id: string): void;
  plan: PlanImage | 'error' | undefined;
  hotPin: string | null;
  focus: { id: string; nonce: number; keep: boolean } | null;
  onTap(id: string): void;
  onRetry(): void;
  onReceive(): void;
}) {
  const { floor, plan } = props;
  const { sheet } = floor;
  const placed = floor.groups.filter((g) => g.placed);
  const hot = floor.groups.find((g) => g.pin.id === props.hotPin);
  const any = floor.photos.length > 0 || floor.groups.some((g) => g.audios.length > 0);
  return (
    <section class="dash-floor-plan">
      <div class="dash-item-head">
        <h2>
          {sheet.name} {sheet.kind === 'plan' ? '도면' : ''}
        </h2>
        <button class="btn btn-secondary dash-wide-only" type="button" disabled={!any && !placed.length} onClick={props.onReceive}>
          이 층 받기 {floor.photos.length > 0 && <span class="num">(사진 {floor.photos.length}장)</span>}
        </button>
      </div>
      {sheet.kind === 'noplan' ? (
        <div class="box">
          <p>도면이 없는 곳이에요. 사진은 기록 순서대로 보여요.</p>
        </div>
      ) : !sheet.uploaded ? (
        <div class="box">
          <p>도면이 아직 휴대폰에서 올라오지 않았어요. 휴대폰을 와이파이에 연결하고 앱을 열어 두세요.</p>
        </div>
      ) : plan === 'error' ? (
        <div class="box">
          <p style="margin-bottom:12px">도면을 불러오지 못했어요.</p>
          <button class="btn btn-secondary" type="button" onClick={props.onRetry}>
            다시 불러오기
          </button>
        </div>
      ) : (
        plan ? (
          <PlanViewer
            key={sheet.id}
            src={plan.src}
            width={plan.width}
            height={plan.height}
            label={`${sheet.name} 도면`}
            under={{ testid: 'floor-plan', note: placed.length ? (props.spots.some((s) => s.photos.some((p) => p.uploaded)) ? '핀·네모를 누르면 사진이 보여요.' : '핀을 누르면 사진이 보여요.') : props.spots.length ? '네모를 누르면 360 사진이 열려요.' : '이 층에는 핀이 없어요.' }}
            pins={[
              ...props.spots.map((s) => ({ id: s.pin.id, number: s.pin.number, label: s.label, x: s.pin.x, y: s.pin.y, hasPhoto: s.photos.some((p) => p.uploaded), kind: 'pano' as const })),
              ...placed.map((g) => ({ id: g.pin.id, number: g.pin.number, label: g.label, x: g.pin.x, y: g.pin.y, hasPhoto: g.photos.length > 0 })),
            ]}
            selectedId={props.hotPin}
            focus={props.focus}
            resetKey={sheet.id}
            onPinTap={(id) => (props.spots.some((s) => s.pin.id === id) ? props.onSpot(id) : props.onTap(id))}
          />
        ) : (
          <div class="plan-wrap dash-plan">
            <p class="empty">도면 불러오는 중…</p>
          </div>
        )
      )}
      {sheet.kind === 'plan' && placed.some((g) => !g.photos.length) && <p class="small muted plan-blank">흰 핀은 사진이 없는 곳이에요.</p>}
      {props.spots.length > 0 &&
        (sheet.kind === 'plan' ? (
          <Legend blank={props.spots.some((s) => !s.photos.some((p) => p.uploaded))} />
        ) : (
          <div class="pano-chips" role="group" aria-label="이 층의 360 자리">
            {props.spots.map((s) => (
              <button key={s.pin.id} type="button" class="chip" onClick={() => props.onSpot(s.pin.id)}>
                360 자리 {s.label}
              </button>
            ))}
          </div>
        ))}
      {/* 도면이 없는 곳은 아래 사진 칸에 같은 내용이 있다 — 여기에 또 띄우면 누를 때마다 사진이 밀려 내려간다(2026-12-31) */}
      {hot && sheet.kind === 'plan' ? (
        <div class="dash-pin-card" data-testid="pin-card" aria-live="polite">
          <p class="t">{hot.title}</p>
          <p class="num">
            사진 {hot.photos.length}장{hot.audios.length ? ` · 녹음 ${hot.audios.length}개` : ''}
          </p>
          {recordText(hot.pin) && <p class="dash-memo">{recordText(hot.pin)}</p>}
          <SuggestTags key={hot.pin.id} pid={props.pid} pin={hot.pin} floorName={sheet.name} photos={hot.photos} onChanged={props.onChanged} />
        </div>
      ) : null}
    </section>
  );
}

// ── 오른쪽: 사진 묶음 ──────────────────────────────────────
function Group(props: {
  pid: string;
  group: PinGroup;
  noplan: boolean;
  floorName: string;
  onChanged(): void | Promise<void>;
  hot: boolean;
  urls: UrlMap;
  selected: ReadonlySet<string>;
  nameOf(id: string): string;
  onToggle(id: string): void;
  onToggleAll(): void;
  onShow(): void;
  onView(id: string, name: string): void;
  onReceive(id: string): void;
}) {
  const { group: g, hot } = props;
  const text = hasText(g.pin) ? recordText(g.pin) : '';
  const onPlan = g.placed && !props.noplan;
  return (
    <div class={`dash-group${hot ? (props.noplan ? ' picked' : ' hot') : ''}`} data-testid="photo-group" data-pin={g.pin.id}>
      <div class="dash-pin-head">
        <h3>
          {g.title} <span class="cap num">{/사진$/.test(g.title) ? '' : '사진 '}{g.photos.length}장</span>
        </h3>
        <span class="link-row">
          {hot && onPlan && <span class="dash-hot-label">도면에 표시됨</span>}
          {onPlan && !hot && (
            <button class="link" type="button" onClick={props.onShow}>
              도면에서 보기
            </button>
          )}
          {g.photos.length > 1 && (
            <button class="link" type="button" onClick={(e) => (props.onToggleAll(), keepFirst(e.currentTarget))}>
              {g.photos.every((p) => props.selected.has(p.id)) ? '여기만 취소' : '모두 고르기'}
            </button>
          )}
        </span>
      </div>
      {g.pin.prior && (
        <p class="dash-prior">
          <span class="dash-prior-label">지난번 지적</span> {[g.pin.prior.tags.map(tagCode).join(', '), g.pin.prior.text].filter(Boolean).join(' · ')}
        </p>
      )}
      {text && <p class="dash-memo">{text}</p>}
      {g.audios.length > 0 && (
        <div class="dash-audio">
          {g.audios.map((a, i) => (
            <AudioPlay key={a.id} pid={props.pid} audio={a} index={i + 1} />
          ))}
        </div>
      )}
      {g.photos.length > 0 && (
        <div class="thumbs dash-thumbs">
          {g.photos.map((p, i) => {
            const f = thumbFile(p);
            const src = f ? props.urls.get(ukey(f.kind, f.id)) : null;
            const sel = props.selected.has(p.id);
            const name = props.nameOf(p.id);
            return (
              <div class="dash-photo" key={p.id} data-testid="floor-photo" data-photo={p.id}>
                <button class="thumb" type="button" aria-pressed={sel} aria-label={`${g.placed ? `${pinWord({ kind: props.noplan ? 'noplan' : 'plan' })} ${g.label} ` : ''}사진 ${i + 1} ${sel ? '고름' : '고르기'}`} onClick={(e) => (props.onToggle(p.id), keepSeen(e.currentTarget))}>
                  <Thumb src={src} uploaded={p.uploaded} />
                  <span class="n num">{i + 1}</span>
                  {sel && <span class="dash-check">고름</span>}
                </button>
                <div class="link-row">
                  <button class="link" type="button" disabled={!p.uploaded} onClick={() => props.onView(p.id, name)}>
                    크게 보기
                  </button>
                  <button class="link" type="button" disabled={!p.uploaded} onClick={() => props.onReceive(p.id)}>
                    받기
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {hot && props.noplan && g.placed && <SuggestTags key={g.pin.id} pid={props.pid} pin={g.pin} floorName={props.floorName} photos={g.photos} onChanged={props.onChanged} />}
    </div>
  );
}

/** 작은 그림. 이 화면이 못 여는 형식(아이폰 HEIC)은 글로 */
export function Thumb(props: { src: string | null | undefined; uploaded: boolean }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [props.src]);
  if (props.src && !bad) return <img src={props.src} alt="" loading="lazy" onError={() => setBad(true)} />;
  return <span class="cap">{bad ? '미리보기 없음' : props.uploaded ? '불러오는 중…' : '아직 안 올라옴'}</span>;
}
