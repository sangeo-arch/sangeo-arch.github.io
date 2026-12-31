/**
 * 사무실 화면 「집 등록하기」(2026-12-21 사장님 「집 등록은 대시보드에서만」).
 * 이름·점검일·주소를 적으면 → 「도면 넣기」 화면. 등록한 집은 휴대폰 첫 화면 목록에 바로 나온다.
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { go } from '../hooks';
import { newId } from '../lib/db';
import { needsFloorName } from '../lib/floorTitle';
import { formatDate, todayIso } from '../lib/naming';
import { wireProjectOf } from '../lib/officePhotos';
import { addPlace, addPlans, canRemoveFloor, isOfficeFloor, newOfficeFloorId, registerProject, removeFloor, renameFloor, renameProject } from '../lib/officeRegister';
import { officeClient } from '../lib/officeUpload';
import { isInOrder, nameItems, readFloorNames, readPlanFiles } from '../lib/planFiles';
import { findSimilar } from '../lib/similarProject';
import { api } from '../lib/sync/api';
import type { ProjectListItem, ProjectView, ViewSheet, WireProject } from '../shared/sync-model';
import { friendly, usePlanImages } from './DashParts';
import { BottomSheet, confirmDialog, runBusy, toast } from './ui';

const dashPath = (pid: string) => `/d/${encodeURIComponent(pid)}`;
export const setupPath = (pid: string) => `${dashPath(pid)}/setup`;

/** 이름·점검일(·주소) 칸 — 등록과 고치기가 같이 쓴다 */
function HouseForm(props: { name: string; date: string; address?: string; submit: string; onSubmit(v: { name: string; date: string; address: string }): void }) {
  const [name, setName] = useState(props.name);
  const [date, setDate] = useState(props.date);
  const [address, setAddress] = useState(props.address ?? '');
  const [error, setError] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return setError('건물 이름을 적어 주세요.');
        props.onSubmit({ name: name.trim(), date: date || todayIso(), address: address.trim() });
      }}
    >
      <label class="field">
        <span>건물 이름</span>
        <input class="input" autoFocus maxLength={100} value={name} placeholder="예: 한빛빌딩" onInput={(e) => (setName(e.currentTarget.value), setError(''))} />
      </label>
      {error && <p class="field-error">{error}</p>}
      <label class="field">
        <span>점검일</span>
        <input class="input" type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
      </label>
      {props.address !== undefined && (
        <label class="field">
          <span>주소 (안 적어도 돼요)</span>
          <input class="input" maxLength={200} value={address} placeholder="예: 서울특별시 중구 세종대로 1" onInput={(e) => setAddress(e.currentTarget.value)} />
        </label>
      )}
      <button class="btn btn-primary btn-block" style="margin-top:24px" type="submit">
        {props.submit}
      </button>
    </form>
  );
}

type Found = ProjectListItem & { named: boolean };

/** 점검 목록의 「집 등록하기」 창 */
export function RegisterSheet(props: { onClose(): void }) {
  // 끊겨서 다시 눌러도 같은 집이 되게 번호는 창을 열 때 하나만 정한다
  const pid = useRef(newId());
  const busy = useRef(false);
  const [form, setForm] = useState({ name: '', date: todayIso(), address: '' });
  const [similar, setSimilar] = useState<Found[] | null>(null);

  const once = async (fn: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    await fn().finally(() => (busy.current = false));
  };
  const create = async (v: typeof form) => {
    const ok = await runBusy('집 등록하는 중', () =>
      friendly(async () => {
        await registerProject({ id: pid.current, name: v.name, date: v.date }, officeClient, Date.now());
        return true;
      }),
    );
    if (!ok) return;
    // 주소는 「건물 정보」의 도로명주소 칸으로(나중에 건축물대장을 올리면 그 값으로 바뀐다). 못 적어도 집은 등록된 것
    if (v.address) await api.building(pid.current, { building: { roadAddress: v.address } }).catch(() => toast('주소를 저장하지 못했어요. 「건물 정보·서류」에서 다시 적어 주세요.', true));
    props.onClose();
    go(setupPath(pid.current));
  };
  const submit = (v: typeof form) =>
    once(async () => {
      setForm(v);
      const list = await runBusy('비슷한 집이 있는지 보는 중', () => friendly(async () => (await api.list()).projects));
      if (!list) return;
      const found = findSimilar(list.filter((p) => p.id !== pid.current), v.name, v.date);
      if (found.length) setSimilar(found);
      else await create(v);
    });

  if (similar)
    return (
      <BottomSheet title="이 집인가요?" onClose={props.onClose} closeLabel="그만두기">
        <p class="small muted" style="margin:0">
          이름이나 점검일이 비슷한 집이 이미 있어요. 같은 집이면 눌러서 여세요.
        </p>
        <ul class="list" data-testid="similar-list" style="margin-bottom:16px">
          {similar.map((s) => (
            <li key={s.id}>
              <button class="row-btn" type="button" onClick={() => (props.onClose(), go(dashPath(s.id)))}>
                <span class="main">
                  <span class="name">{s.name}</span>
                  <span class="sub">{[formatDate(s.date), s.address, s.named ? '' : '점검일만 같아요'].filter(Boolean).join(' · ')}</span>
                </span>
                <span class="go">열기 ›</span>
              </button>
            </li>
          ))}
        </ul>
        <button class="btn btn-secondary btn-block" type="button" onClick={() => once(() => create(form))}>
          아니요, 새로 등록하기
        </button>
      </BottomSheet>
    );
  return (
    <BottomSheet title="집 등록하기" onClose={props.onClose} closeLabel="그만두기">
      <HouseForm {...form} submit="등록하고 도면 넣기" onSubmit={submit} />
    </BottomSheet>
  );
}

const PLACES = ['외부', '옥상', '세대 내부', '기타'];

/** 「도면 넣기」 화면(#/d/{점검}/setup) — 도면·도면 없는 곳·층 이름·집 이름 */
export function SetupPage(props: { pid: string; view: ProjectView; reload(): Promise<ProjectView | null> }) {
  const { pid, view } = props;
  const sp = view.project!;
  const floors = view.sheets;
  const fileRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [big, setBig] = useState<ViewSheet | null>(null);
  // 넣을 때 층 이름을 못 읽은 도면(이름을 적으면 빠진다)
  const [unsure, setUnsure] = useState<ReadonlySet<string>>(new Set());
  const { plans, load } = usePlanImages(pid);
  const running = useRef<Promise<unknown> | null>(null);
  // 저장하지 못한 이름 칸을 서버 이름으로 되돌리는 번호
  const [undo, setUndo] = useState(0);

  // 도면 그림은 한 장씩 차례로(큰 그림 여러 장을 한꺼번에 받지 않게)
  const wanted = floors.filter((s) => s.kind === 'plan' && s.uploaded).map((s) => s.id);
  const loading = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    for (const id of wanted) loading.current = loading.current.then(() => load(id));
  }, [wanted.join()]);

  const fresh = useCallback(async (): Promise<ProjectView> => {
    const now = (await api.get(pid)).view;
    if (!now.project) throw new Error('서버에서 이 집을 찾지 못했어요.');
    return now;
  }, [pid]);
  /**
   * 서버의 지금 내용으로 고치고 다시 읽는다. 겹쳐 누르면 뒤엣것은 하지 않는다 —
   * wait 면 앞엣것이 끝난 뒤에 한다(층 이름 여러 칸을 잇달아 고칠 때 적은 이름이 조용히 버려지지 않게).
   */
  const change = useCallback(
    async <T,>(label: string, fn: (project: WireProject, now: ProjectView, progress: Parameters<Parameters<typeof runBusy>[1]>[0]) => Promise<T>, wait = false): Promise<{ out: T; view: ProjectView | null } | undefined> => {
      if (running.current && !wait) return undefined;
      while (running.current) await running.current;
      const job = (async () => {
        const r = await runBusy(label, (progress) =>
          friendly(async () => {
            const now = await fresh();
            return { out: await fn(wireProjectOf(now.project!), now, progress) };
          }),
        );
        const next = await props.reload();
        return r && { out: r.out, view: next };
      })();
      running.current = job.catch(() => {});
      try {
        return await job;
      } finally {
        running.current = null;
      }
    },
    [fresh, props.reload],
  );

  const onFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const r = await change('도면 넣는 중', async (project, now, progress) => {
      const items = await readPlanFiles(files, newOfficeFloorId, progress);
      if (!items.length) return null;
      await readFloorNames(items, progress);
      const named = nameItems(items, now.sheets.map((s) => s.name));
      let done = 0;
      progress('도면 올리는 중', 0, named.length);
      const res = await addPlans(
        project,
        async () => (await fresh()).sheets,
        named.map(({ it, name }) => ({ id: it.id, name, blob: it.blob, mime: it.mime, width: it.width, height: it.height })),
        officeClient,
        Date.now,
        () => progress('도면 올리는 중', ++done, named.length),
      );
      setUnsure((u) => new Set([...u, ...items.filter((it) => !it.floor).map((it) => it.id)]));
      return res;
    });
    if (!r) return;
    if (!r.out) return toast('도면으로 쓸 그림(PNG·JPG)이나 PDF를 골라 주세요.', true);
    const { added, failed } = r.out;
    if (failed.length) toast(`도면 ${failed.length}장을 올리지 못했어요(${failed.slice(0, 3).join(', ')}). PDF나 PNG·JPG 파일이 맞는지 보고 그 파일만 다시 골라 주세요.`, true);
    else toast(`도면 ${added}장을 넣었어요. 층 이름이 맞는지 봐 주세요.`);
  };

  const place = async (base: string) => {
    const r = await change('더하는 중', (project, now) => addPlace(project, now.sheets, base, officeClient, Date.now()));
    if (r) toast(`「${r.out}」 칸을 더했어요.`);
  };

  const rename = async (s: ViewSheet, raw: string) => {
    const name = raw.trim().replace(/\s+/g, ' ');
    if (name === s.name) return;
    if (!name) return setUndo((n) => n + 1);
    const r = await change('층 이름 저장하는 중', (project, now) => renameFloor(project, now.sheets, s.id, name, officeClient, Date.now(), !isInOrder(now.sheets.filter((f) => f.id !== s.id))), true);
    // 저장하지 못했으면(까닭은 알림에) 칸도 서버 이름으로 — 적은 이름이 저장된 것처럼 남아 있지 않게
    if (!r) return setUndo((n) => n + 1);
    // 이 PC 시계가 늦으면 서버가 예전 이름을 남길 수 있다 → 다시 읽은 값으로 확인한다
    if (r.view && r.view.sheets.find((f) => f.id === s.id)?.name !== name) return setUndo((n) => n + 1), toast('층 이름이 바뀌지 않았어요. 이 PC의 시계가 맞는지 보고 다시 적어 주세요.', true);
    setUnsure((u) => new Set([...u].filter((id) => id !== s.id)));
    toast(`층 이름을 저장했어요 — 「${name}」`);
  };

  const remove = async (s: ViewSheet) => {
    const used = `휴대폰에서 이미 쓴 층(「${s.name}」)은 뺄 수 없어요. 층이 틀렸으면 이름을 고쳐 주세요.`;
    if (!canRemoveFloor(view, s.id)) return toast(used, true);
    const ok = await confirmDialog({
      title: `「${s.name}」 층을 뺄까요?`,
      message: '아직 사진이 없는 층이에요. 이미 이 집을 연 휴대폰에는 이 층이 그대로 보일 수 있어요.',
      confirmLabel: '층 빼기',
      danger: true,
    });
    if (!ok) return;
    const r = await change('층 빼는 중', async (project, now) => {
      if (!canRemoveFloor(now, s.id)) return false;
      await removeFloor(project, s.id, officeClient, Date.now());
      return true;
    });
    if (!r) return;
    if (!r.out) return toast(used, true);
    if (r.view?.sheets.some((f) => f.id === s.id)) toast('층이 빠지지 않았어요. 그사이 휴대폰에서 기록이 올라왔을 수 있어요.', true);
    else toast(`「${s.name}」 층을 뺐어요.`);
  };

  const saveHouse = async (v: { name: string; date: string }) => {
    const r = await change('저장하는 중', (project) => renameProject(project, v, officeClient, Date.now()));
    if (!r) return;
    setEditing(false);
    toast('저장했어요.');
  };

  const nameless = floors.filter((s) => s.kind === 'plan' && (needsFloorName(s.name) || unsure.has(s.id)));
  const bigPlan = big && plans.get(big.id);
  return (
    <>
      <h1>{sp.name || '(이름 없음)'}</h1>
      <p class="dash-sub num">
        점검일 {formatDate(sp.date)}{' '}
        <button class="link" type="button" onClick={() => setEditing(true)}>
          이름·점검일 고치기
        </button>
      </p>
      <div class="setup-two">
      <section>
      <h2>도면 넣기</h2>
      <p class="lead">층별 평면도 PDF나 그림을 한꺼번에 골라 주세요. 층 이름은 도면에서 읽어 채우고, 못 읽은 것만 적으면 돼요.</p>
      <button class={`btn ${floors.length ? 'btn-secondary' : 'btn-primary'} btn-block`} type="button" onClick={() => fileRef.current?.click()}>
        도면 파일 고르기
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" multiple hidden onChange={onFiles} data-testid="office-sheet-input" />
      </section>
      <section>
      <h2>도면 없는 곳</h2>
      <p class="small muted" style="margin:0 0 8px">외부·옥상처럼 도면 없이 사진만 찍을 곳이에요.</p>
      <div class="chips">
        {PLACES.map((n) => (
          <button key={n} type="button" class="chip" onClick={() => place(n)}>
            + {n}
            {floors.some((f) => f.name === n) && ' 하나 더'}
          </button>
        ))}
      </div>
      </section>
      </div>

      {floors.length > 0 && (
        <>
          <h2>층 {floors.length}개</h2>
          {nameless.length > 0 && (
            <p class="notice" data-testid="check-names" style="margin:0 0 8px">
              층 이름을 적어야 할 도면이 {nameless.length}장 있어요.
            </p>
          )}
          <ul class="list setup-list">
            {floors.map((s) => {
              const plan = plans.get(s.id);
              return (
                <li key={s.id} class="setup-row" data-testid="setup-row">
                  {s.kind === 'noplan' ? (
                    <span class="sheet-ph">도면 없음</span>
                  ) : plan && plan !== 'error' ? (
                    <button class="setup-plan" type="button" aria-label={`${s.name} 도면 크게 보기`} onClick={() => setBig(s)}>
                      <img src={plan.src} alt="" />
                    </button>
                  ) : (
                    <span class="sheet-ph">{plan === 'error' ? '못 불러옴' : s.uploaded ? '불러오는 중…' : '아직 안 올라옴'}</span>
                  )}
                  <div class="setup-name">
                    {/* 서버 이름이 바뀌거나 저장에 실패하면(undo) 칸을 서버 이름으로 */}
                    <input key={`${undo}:${s.name}`} class={`input${nameless.includes(s) ? ' check-name' : ''}`} aria-label="층 이름" maxLength={40} defaultValue={s.name} onChange={(e) => void rename(s, e.currentTarget.value)} />
                    {nameless.includes(s) && <span class="check-name-note">층 이름을 적어 주세요.</span>}
                    {s.kind !== 'noplan' && plan && plan !== 'error' && (
                      <button class="link" type="button" onClick={() => setBig(s)}>
                        도면 크게 보기
                      </button>
                    )}
                  </div>
                  {isOfficeFloor(s.id) && (
                    <button class="link danger" type="button" onClick={() => remove(s)}>
                      빼기
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div class="bottombar">
        <div class="inner">
          {floors.length ? (
            <button class="btn btn-primary" type="button" onClick={() => go(dashPath(pid))}>
              다 넣었어요
            </button>
          ) : (
            <button class="btn btn-secondary btn-block" type="button" onClick={() => go(dashPath(pid))}>
              도면은 나중에 넣기
            </button>
          )}
        </div>
      </div>
      {editing && (
        <BottomSheet title="이름·점검일 고치기" onClose={() => setEditing(false)} closeLabel="그만두기">
          <HouseForm name={sp.name} date={sp.date} submit="저장하기" onSubmit={saveHouse} />
        </BottomSheet>
      )}
      {big && bigPlan && bigPlan !== 'error' && (
        <BottomSheet title={big.name} onClose={() => setBig(null)} closeLabel="닫기">
          <img src={bigPlan.src} alt={`${big.name} 도면`} style="width:100%;height:auto;background:#fff;border:1px solid var(--line)" />
        </BottomSheet>
      )}
    </>
  );
}
