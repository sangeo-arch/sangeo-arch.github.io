/**
 * 다른 점검에서 사진 가져오기(사무실 PC, 2026-12-15) — 같은 건물을 여러 휴대폰에서 따로 만들어 점검이 나뉘었을 때 하나로 모은다.
 * 1) 옛 점검 고르기 → 2) 층마다 어느 층인지, 핀 자리를 그대로 쓸지 → 3) 가져오기 → 4) 다 들어갔는지 세어 보고 옛 점검을 휴지통으로(여쭙고).
 * 옛 점검은 휴지통에 넣기 전까지 그대로다(복사). 계산은 lib/officeMerge.ts.
 */
import { useEffect, useState } from 'preact/hooks';
import { formatDate } from '../lib/naming';
import { earlierChoice, guessFloor, isClean, leftBehind, mergeSources, planMerge, runMerge, type FloorSource, type LeftBehind } from '../lib/officeMerge';
import { officeClient } from '../lib/officeUpload';
import { api } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import { hasText } from '../lib/officePhotos';
import type { ProjectListItem, ProjectView, WirePin } from '../shared/sync-model';
import { FloorPicker, friendly, toPlace, useLeaveGuard, usePlanImages, type AnyFloor } from './DashParts';
import { confirmDialog, runBusy, toast } from './ui';

interface Choice {
  /** undefined = 아직 안 고름, null = 가져오지 않음 */
  to?: AnyFloor | null;
  /** 고르지 않았으면 도면 비율로 정한 값을 쓴다 */
  keepPins?: boolean;
}
interface Done {
  copied: number;
  /** 앞서 가져온 것 중 자리를 바꾼 사진·녹음 */
  moved: number;
  /** 사람이 다른 층으로 옮겨 두어 그대로 둔 사진 */
  stayed: number;
  left: LeftBehind;
  /** 옛 점검에만 있는 자료·지난번 지적 등(옮기지 않음) */
  extras: string[];
  /** 아직 휴대폰에서 안 올라온 사진·녹음 */
  waiting: number;
}

export function MergePanel(props: { pid: string; view: ProjectView; onChanged(): void | Promise<void>; onClose(): void }) {
  const { pid, view } = props;
  const [list, setList] = useState<ProjectListItem[] | null>(null);
  const [from, setFrom] = useState<ProjectView | null>(null);
  const [choices, setChoices] = useState<Map<string, Choice>>(new Map());
  const [made, setMade] = useState<AnyFloor[]>([]);
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  useLeaveGuard(!!from && !done);

  const loadList = async () => {
    const r = await runBusy('점검 목록 불러오는 중', () => friendly(() => api.list()));
    const name = (view.project?.name ?? '').replace(/\s+/g, '');
    const near = (p: ProjectListItem) => Number(p.date !== view.project?.date) + Number(!p.name.replace(/\s+/g, '').includes(name.slice(0, 3)));
    setList((r?.projects ?? []).filter((p) => p.id !== pid).sort((a, b) => near(a) - near(b)));
  };
  useEffect(() => {
    void loadList();
  }, []);

  const open = async (p: ProjectListItem) => {
    const v = await runBusy('점검 불러오는 중', () => friendly(async () => (await api.get(p.id)).view));
    if (!v?.project) return;
    const src = mergeSources(v);
    if (!src.length) {
      const n = v.panos?.photos.length ?? 0;
      const spots = v.panos?.pins.length ?? 0;
      if (n || spots) toast(`그 점검에는 ${n ? `360 사진 ${n}장` : `360 자리 ${spots}곳`}만 있어요. 360 사진은 여기로 옮기지 못해요. 그 점검은 지우지 말고 두세요.`, true);
      else toast('그 점검에는 사진·녹음·글이 없어요. 지우려면 그 점검을 열어 「건물 정보·서류」 맨 아래 「이 점검 지우기」를 누르세요.', true);
      return;
    }
    // 앞서 가져온 적이 있으면 그때 그 층으로, 처음이면 이름이 같은 층으로
    const start = (s: FloorSource) => view.sheets.find((x) => x.id === earlierChoice(v, view, s.sheet.id)?.sheetId) ?? guessFloor(s.sheet, view) ?? undefined;
    setChoices(new Map(src.map((s) => [s.sheet.id, { to: start(s) }])));
    setMade([]);
    setDone(null);
    setFrom(v);
  };

  const floors: AnyFloor[] = [...view.sheets, ...made.filter((m) => !view.sheets.some((s) => s.id === m.id))];
  const sources = from ? mergeSources(from) : [];
  const earlier = (s: FloorSource) => (from ? earlierChoice(from, view, s.sheet.id) : null);
  const set = (id: string, patch: Choice) => setChoices((m) => new Map(m).set(id, { ...m.get(id), ...patch }));
  const olds = usePlanImages(from?.project?.id ?? '');
  const news = usePlanImages(pid);
  const sizeOf = (p: ReturnType<typeof olds.plans.get>) => (p && p !== 'error' ? p.width / p.height : 0);
  /**
   * 핀 자리를 그대로 쓸지. 두 도면의 가로세로 비율이 같으면 그대로 쓰자고 권하고 사람이 바꾼다.
   * undefined = 도면을 아직 못 봄(누가 고르기 전에는 가져오지 않는다 — 핀 자리가 말없이 사라지지 않게)
   */
  const keepOf = (s: FloorSource): boolean | undefined => {
    const c = choices.get(s.sheet.id);
    if (c?.to?.kind === 'noplan') return true;
    if (s.sheet.kind === 'noplan' || !s.pins.length) return false;
    if (c?.keepPins !== undefined) return c.keepPins;
    const was = earlier(s);
    if (was && was.sheetId === c?.to?.id) return was.keepPins;
    const a = sizeOf(olds.plans.get(s.sheet.id));
    const b = sizeOf(news.plans.get(c?.to?.id ?? ''));
    return a > 0 && b > 0 ? Math.abs(a - b) / b < 0.01 : undefined;
  };
  const undecided = sources.filter((s) => choices.get(s.sheet.id)?.to === undefined);
  const take = sources.filter((s) => choices.get(s.sheet.id)?.to);
  const unseen = take.filter((s) => keepOf(s) === undefined);
  const count = take.reduce((n, s) => n + s.photos - s.notUploaded, 0);

  const run = async () => {
    if (!from?.project) return;
    const fromPid = from.project.id;
    const picked = new Map(sources.map((s) => [s.sheet.id, { to: choices.get(s.sheet.id)?.to ?? null, keepPins: keepOf(s) ?? false }]));
    const res = await runBusy('사진 가져오는 중', (progress) =>
      friendly(async (): Promise<Done> => {
        const a = (await api.get(fromPid)).view;
        const b = (await api.get(pid)).view;
        const plan = planMerge(a, b, picked, Date.now());
        await runMerge(fromPid, b, plan, officeClient, sha256Hex, (d, t) => progress('사진 가져오는 중', d, t));
        progress('다 들어갔는지 세어 보는 중', 0, 0);
        // 가져오는 사이 옛 점검에 새로 올라온 것도 세도록 둘 다 다시 읽는다
        const [a2, b2] = [(await api.get(fromPid)).view, (await api.get(pid)).view];
        // 「가져왔어요」는 보낸 수가 아니라 실제로 새로 보이는 수
        const had = new Set([...b.photos, ...b.audios].map((x) => x.id));
        const copied = [...a2.photos, ...a2.audios].filter((x) => !had.has(x.id) && [...b2.photos, ...b2.audios].some((y) => y.id === x.id)).length;
        const left = leftBehind(a2, b2);
        return { copied, moved: plan.moves.photos.length + plan.moves.audios.length, stayed: plan.stayed, left, extras: extrasOf(a2, left), waiting: a2.photos.filter((p) => !p.uploaded).length + a2.audios.filter((x) => !x.uploaded).length };
      }),
    );
    await props.onChanged();
    if (res) setDone(res);
  };

  const trashOld = async () => {
    if (!from?.project) return;
    const p = from.project;
    const extras = done?.extras ?? [];
    const ok = await confirmDialog({
      title: `「${p.name || '이름 없음'}」 점검을 휴지통에 넣을까요?`,
      message: `사진은 모두 이 점검으로 들어왔어요. ${extras.length ? `가져오지 않은 것: ${extras.join(', ')}. ` : ''}휴지통에서 언제든 되살릴 수 있어요. 그 점검을 만든 휴대폰에서는 앞으로 이 점검을 받아서 찍어 주세요(옛 점검에 찍으면 휴지통으로 올라가요).`,
      requireCheck: '그 점검을 찍은 휴대폰에 「모두 올라갔어요」가 떠 있는 것을 보았어요',
      confirmLabel: '휴지통으로',
      danger: true,
    });
    if (!ok) return;
    const r = await runBusy('휴지통에 넣는 중', () =>
      friendly(async () => {
        // 여쭤 보는 사이 새로 올라온 것이 있으면 넣지 않는다
        const l = leftBehind((await api.get(p.id)).view, (await api.get(pid)).view);
        if (isClean(l)) await api.trash(p.id, true);
        return l;
      }),
    );
    if (!r) return;
    if (!isClean(r)) {
      if (done) setDone({ ...done, copied: 0, moved: 0, stayed: 0, left: r });
      toast('그사이 옛 점검에 새로 올라오거나 고친 것이 있어요. 「다시 가져오기」를 누른 뒤 넣어 주세요.', true);
      return;
    }
    toast('옛 점검을 휴지통에 넣었어요. 점검 목록 위 「휴지통」에서 되살릴 수 있어요.');
    props.onClose();
  };

  return (
    <section data-testid="merge-panel">
      <div class="dash-item-head">
        <h2>다른 점검에서 사진 가져오기</h2>
        <button class="btn btn-secondary" type="button" onClick={props.onClose}>
          ‹ 층별로 보기
        </button>
      </div>
      {done && from ? (
        <DoneView name={from.project?.name ?? ''} done={done} onAgain={run} onFloors={() => setDone(null)} onTrash={trashOld} onClose={props.onClose} />
      ) : !from ? (
        <>
          <p class="lead">
            같은 건물을 휴대폰마다 따로 만들어 점검이 나뉘었을 때 써요. 고른 점검의 사진·녹음·메모를 지금 점검 「{view.project?.name}」에 모아요. 어느 점검에서 가져올까요?
          </p>
          {list === null ? (
            <p class="empty">불러오는 중…</p>
          ) : list.length === 0 ? (
            <p class="empty">다른 점검이 없어요.</p>
          ) : (
            <ul class="list" data-testid="merge-list">
              {list.map((p) => (
                <li key={p.id}>
                  <button class="row-btn" type="button" onClick={() => open(p)}>
                    <span class="main">
                      <span class="name">{p.name || '(이름 없음)'}</span>
                      <span class="sub num">
                        {formatDate(p.date)} · 사진 {p.photosUp}/{p.photos}
                      </span>
                    </span>
                    <span class="go">고르기 ›</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <p class="lead">
            「{from.project?.name}」의 층마다 지금 점검의 어느 층인지 골라 주세요. 층 이름이 잘못 적힌 것도 여기서 바로잡혀요. 옛 점검은 그대로 남아 있어요.{' '}
            <button class="link" type="button" onClick={() => setFrom(null)}>
              다른 점검 고르기
            </button>
          </p>
          {sources.map((s) => {
            const c = choices.get(s.sheet.id) ?? {};
            const compare = s.pins.length > 0 && s.sheet.kind === 'plan' && c.to?.kind === 'plan';
            return (
              <div class="dash-group" key={s.sheet.id} data-testid="merge-floor">
                <h3>
                  옛 점검의 「{s.sheet.name}」{' '}
                  <span class="cap num">
                    사진 {s.photos}장{s.pins.length ? ` · 핀 ${s.pins.length}개` : ''}
                    {s.audios ? ` · 녹음 ${s.audios}개` : ''}
                  </span>
                </h3>
                {s.notUploaded > 0 && <p class="notice">사진 {s.notUploaded}장은 아직 휴대폰에서 올라오지 않아 지금은 못 가져와요. 올라온 뒤 다시 가져오면 돼요.</p>}
                <button class="btn btn-secondary dash-bundle-floor" type="button" onClick={() => setPickFor(s.sheet.id)}>
                  {c.to === undefined ? '어느 층인지 고르기' : c.to === null ? '가져오지 않음 · 바꾸기' : `→ ${c.to.name} · 바꾸기`}
                </button>
                {c.to === undefined && <span class="dash-not-yet">아직 안 골랐어요</span>}
                {c.to?.kind === 'noplan' && s.pins.length > 0 && s.sheet.kind === 'plan' && (
                  <p class="notice">「{c.to.name}」에는 도면이 없어 핀 자리를 도면에서 볼 수 없어요. 옛 점검의 도면은 가져오지 않아요. 도면이 있어야 하면 먼저 휴대폰에서 지금 점검에 그 층 도면을 넣어 주세요.</p>
                )}
                {c.to && earlier(s) && earlier(s)!.sheetId !== c.to.id && (
                  <p class="notice">
                    앞서 「{view.sheets.find((x) => x.id === earlier(s)!.sheetId)?.name ?? ''}」에 가져온 이 층 사진·녹음·메모도 함께 「{c.to.name}」{toPlace(c.to.name).slice(c.to.name.length)} 옮겨요.
                  </p>
                )}
                {compare && (
                  <ComparePlans
                    old={{ id: s.sheet.id, name: `옛 점검 「${s.sheet.name}」`, plans: olds }}
                    next={{ id: c.to!.id, name: `지금 점검 「${c.to!.name}」`, plans: news }}
                    pins={s.pins}
                    keep={keepOf(s)}
                    onKeep={(v) => set(s.sheet.id, { keepPins: v })}
                  />
                )}
              </div>
            );
          })}
          <div class="dash-bar-space" />
          <div class="bottombar dash-bar">
            <div class="inner">
              <span class="hint num">{undecided.length ? `층을 안 고른 곳 ${undecided.length}개` : unseen.length ? '핀 자리가 같은지 골라 주세요' : `사진 ${count}장을 가져와요`}</span>
              <button class="btn btn-primary" type="button" disabled={undecided.length > 0 || unseen.length > 0 || take.length === 0} onClick={run}>
                가져오기
              </button>
            </div>
          </div>
        </>
      )}
      {pickFor && (
        <FloorPicker
          title={`옛 점검의 「${sources.find((s) => s.sheet.id === pickFor)?.sheet.name ?? ''}」은 어느 층인가요?`}
          floors={floors}
          extra={
            <button
              class="link"
              type="button"
              onClick={() => {
                set(pickFor, { to: null });
                setPickFor(null);
              }}
            >
              이 층은 가져오지 않기
            </button>
          }
          onClose={() => setPickFor(null)}
          onPick={(f) => {
            if (!floors.some((x) => x.id === f.id)) setMade([...made, f]);
            set(pickFor, { to: f, keepPins: undefined });
            setPickFor(null);
          }}
        />
      )}
    </section>
  );
}

/** 옛 점검에만 있고 가져오지 않는 것 — 휴지통에 넣기 전에 알려 준다 */
function extrasOf(v: ProjectView, left: LeftBehind): string[] {
  const used = new Set([...v.photos.map((p) => p.pinId), ...v.audios.map((a) => a.pinId)]);
  const empty = v.pins.filter((p) => !used.has(p.id) && !hasText(p)).length;
  const got = v.check?.items.filter((x) => x.got).length ?? 0;
  const plans = v.sheets.filter((x) => x.kind === 'plan').length;
  const trash = (v.trash?.pins.length ?? 0) + (v.trash?.photos.length ?? 0);
  return [
    plans ? `도면 ${plans}장` : '',
    v.docs?.length ? `올린 자료 ${v.docs.length}개` : '',
    v.prior?.items.length ? `지난번 지적 ${v.prior.items.length}줄` : '',
    Object.values(v.project?.building ?? {}).some(Boolean) || v.ledgerUploaded ? '건물 정보' : '',
    got ? `받은 서류 표시 ${got}개` : '',
    empty ? `사진도 글도 없는 빈 핀 ${empty}개` : '',
    trash ? `옛 점검에서 지운 것 ${trash}개` : '',
    left.tags ? `옛 점검에만 붙은 항목(사진 ${left.tags}장)` : '',
  ].filter(Boolean);
}

type Plans = ReturnType<typeof usePlanImages>;
/** 두 도면에 같은 핀을 찍어 나란히 보여 주고, 자리가 맞는지 사람이 고른다 */
function ComparePlans(props: { old: { id: string; name: string; plans: Plans }; next: { id: string; name: string; plans: Plans }; pins: WirePin[]; keep: boolean | undefined; onKeep(v: boolean): void }) {
  const { old, next, pins, keep } = props;
  useEffect(() => {
    void old.plans.load(old.id);
    void next.plans.load(next.id);
  }, [old.id, next.id]);
  return (
    <>
      <p class="small muted" style="margin:12px 0 8px">
        두 도면에서 핀 자리가 같은 곳인지 봐 주세요.
      </p>
      <div class="dash-compare">
        {[old, next].map((x, i) => {
          const p = x.plans.plans.get(x.id);
          return (
            <figure key={i}>
              <figcaption>{x.name}</figcaption>
              {p === 'error' ? (
                <p class="empty">도면을 불러오지 못했어요.</p>
              ) : p ? (
                <div class="dash-mini-plan">
                  <img src={p.src} alt="" />
                  {pins.map((pin) => (
                    <span key={pin.id} class="pin" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }}>
                      {pin.number}
                    </span>
                  ))}
                </div>
              ) : (
                <p class="empty">도면 불러오는 중…</p>
              )}
            </figure>
          );
        })}
      </div>
      <div class="dash-seg" role="group" aria-label="핀 자리">
        <button type="button" aria-pressed={keep === true} onClick={() => props.onKeep(true)}>
          같은 곳이에요 (핀 그대로)
        </button>
        <button type="button" aria-pressed={keep === false} onClick={() => props.onKeep(false)}>
          달라요 (사진만 그 층으로)
        </button>
      </div>
    </>
  );
}

function DoneView(props: { name: string; done: Done; onAgain(): void; onFloors(): void; onTrash(): void; onClose(): void }) {
  const { left, copied, moved, stayed, extras, waiting } = props.done;
  const clean = isClean(left);
  const rest = [left.photos ? `사진 ${left.photos}장` : '', left.audios ? `녹음 ${left.audios}개` : '', left.records ? `메모 ${left.records}개` : ''].filter(Boolean).join(', ');
  const why = [
    waiting ? `그중 ${waiting}개는 휴대폰에서 아직 안 올라왔어요.` : '',
    left.trashed ? `${left.trashed}개는 이 점검의 휴지통에 있어요. 화면 맨 아래 「휴지통」에서 되살리면 돼요.` : '',
    waiting || left.trashed ? '' : '가져오지 않기로 한 층이거나, 받다가 끊겼거나, 그사이 휴대폰에서 새로 쓴 것이에요.',
  ].filter(Boolean);
  return (
    <div data-testid="merge-result">
      <div class="box">
        <p>
          <strong>{clean ? `「${props.name}」의 사진·녹음·메모가 모두 이 점검에 있어요.` : copied ? `${copied}개를 가져왔어요.` : '새로 가져온 것이 없어요.'}</strong>
        </p>
        {rest && (
          <p style="color:var(--danger)">
            아직 옛 점검에만 있는 것: {rest}. {why.join(' ')}
          </p>
        )}
        {left.panos > 0 && <p style="color:var(--danger)">옛 점검의 360 자리 {left.panos}곳과 거기 넣은 360 사진은 가져오지 않아요. 옛 점검을 지우지 말고 그대로 두세요.</p>}
        {left.unseen > 0 && (
          <p style="color:var(--danger)">
            옛 점검에서 지운 기록 {left.unseen}개에, 지운 뒤 휴대폰이 새로 올린 것이 있어요. 옛 점검을 열어 화면 맨 아래 「휴지통」에서 되살려 보고, 필요하면 다시 가져오고 필요 없으면 다시 지워 주세요.
          </p>
        )}
        {moved > 0 && <p>앞서 가져온 것 {moved}개도 고른 자리로 옮겼어요.</p>}
        {stayed > 0 && <p>다른 층으로 옮겨 두신 사진 {stayed}장은 그 층에 그대로 두었어요.</p>}
        {extras.length > 0 && <p>가져오지 않은 것: {extras.join(', ')}. 필요하면 옛 점검을 열어 보세요.</p>}
      </div>
      <div class="dash-tools">
        {clean ? (
          <button class="btn btn-primary" type="button" onClick={props.onClose}>
            층별로 보기
          </button>
        ) : (
          <>
            <button class="btn btn-primary" type="button" onClick={props.onAgain}>
              다시 가져오기
            </button>
            <button class="btn btn-secondary" type="button" onClick={props.onFloors}>
              층 다시 고르기
            </button>
          </>
        )}
        {clean && (
          <button class="btn btn-danger" type="button" onClick={props.onTrash}>
            옛 점검 휴지통에 넣기
          </button>
        )}
      </div>
    </div>
  );
}
