/**
 * 사무실 PC 화면(같은 앱 주소, 들어가면 봄) — P1 점검 목록 · P2 사진에 세움터 항목 붙이기 · P3 세움터 순서로 받기 · P4 녹음 듣기.
 * 서버에서 받은 사진·녹음은 메모리에만 둔다(받기 주소는 15분, 저장 안 함). 직접 받은 파일만 내려받기 폴더에 남는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { go } from '../hooks';
import { copyTable } from '../lib/browser';
import { extFromMime, formatDate, formatDuration, photoFileName } from '../lib/naming';
import { fileLocation, locationLabel, recordText } from '../lib/record';
import { docCaption, groupBySeumteo, photoExt, seumteoCaption, seumteoFileName } from '../lib/seumteo';
import { docPageName } from '../lib/docs';
import { isPriorDoc, priorItemCodes } from '../lib/priorDocs';
import { api, fetchFile } from '../lib/sync/api';
import { isLoggedIn, logout, onAuthChange } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import { AuthError, NetError } from '../lib/sync/http';
import { EMPTY_FILTER, NO_DATE, applyFilter, countWithout, facet, filterQuery, isFiltered, listPath, parseFilter, rememberListQuery, type DashFilter, type FacetOption } from '../lib/classify';
import {
  SEUMTEO_GROUPS,
  STAGES,
  TAGS_MAX,
  byTaken,
  stageLabel,
  stageOf,
  tagCode,
  tagOf,
  type FileKind,
  type ProjectListItem,
  type ProjectView,
  type SeumteoItem,
  type Stage,
  type ViewAudio,
  type ViewDoc,
  type ViewDocPage,
  type ViewPhoto,
  type WirePin,
} from '../shared/sync-model';
import { BottomSheet, Logo, SwitchButton, TopNav, confirmDialog, isTouchOnly, runBusy, toast } from './ui';
import { BuildingPanel } from './DashBuilding';
import { ListTrash, ProjectTrash, trashPhoto, trashPin } from './DashTrash';
import { DocUploadButton, DocsSection } from './DashDocs';
import { PriorPanel } from './DashPrior';
import { CheckPanel } from './DashCheck';
import { fetchUrls, pageThumbFile, saveBlob, thumbFile, ukey, type UrlMap } from './dashUtil';
import './dashboard.css';

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: T };

function loadError(e: unknown): string {
  if (e instanceof AuthError) return '로그인이 풀렸어요. 다시 들어가 주세요.';
  if (e instanceof NetError) return '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 「다시 불러오기」를 눌러 주세요.';
  return '불러오지 못했어요. 「다시 불러오기」를 눌러 주세요.';
}

function useLoggedIn(): boolean {
  const [v, setV] = useState(isLoggedIn);
  useEffect(() => onAuthChange(setV), []);
  return v;
}

/** 서버가 없거나 들어가지 않았을 때 */
function Gate(props: { back: string }) {
  return (
    <div class="page dash">
      <header class="topbar topbar-nav">
        <Logo />
        <TopNav>
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </header>
      <h1>올라간 점검</h1>
      {SYNC ? (
        <>
          <p class="lead">사무소 아이디로 들어가면 휴대폰에서 올린 점검을 볼 수 있어요.</p>
          <button class="btn btn-primary btn-block" type="button" onClick={() => go(`/login?back=${encodeURIComponent(props.back)}`)}>
            들어가기
          </button>
        </>
      ) : (
        <p class="lead">이 앱에는 서버가 설정되어 있지 않아요.</p>
      )}
    </div>
  );
}

function Retry(props: { message: string; onRetry(): void }) {
  return (
    <div class="box" style="margin:16px 0">
      <p style="margin:0 0 12px">{props.message}</p>
      <button class="btn btn-secondary" type="button" onClick={props.onRetry}>
        다시 불러오기
      </button>
    </div>
  );
}

/**
 * 이 PC 에서 방금 바꾼 진행 상태. 실제 서버의 목록 색인(PLIST)은 조금 늦게 바뀌어 「‹ 점검 목록」으로 돌아오면
 * 잠깐 예전 상태가 보일 수 있다 → 목록이 같은 값을 줄 때까지(최대 30초) 이 값을 보인다.
 */
const recentStage = new Map<string, { stage: Stage; at: number }>();
function withRecentStage(p: ProjectListItem): ProjectListItem {
  const r = recentStage.get(p.id);
  if (!r) return p;
  if (stageOf(p.stage) === r.stage || Date.now() - r.at > 30_000) {
    recentStage.delete(p.id);
    return p;
  }
  return { ...p, stage: r.stage };
}

// ── P1 점검 목록 ─────────────────────────────────────────
export function DashList(props: { query: string }) {
  const loggedIn = useLoggedIn();
  const [load, setLoad] = useState<Load<ProjectListItem[]>>({ state: 'loading' });
  const [f, setF] = useState<DashFilter>(() => parseFilter(new URLSearchParams(props.query)));
  const [showTrash, setShowTrash] = useState(false);
  const touchOnly = useMemo(isTouchOnly, []);
  // 뒤로 가기 등으로 주소의 거르기 값이 바뀌면 따라간다
  useEffect(() => {
    const next = parseFilter(new URLSearchParams(props.query));
    setF((cur) => (filterQuery(cur) === filterQuery(next) ? cur : next));
  }, [props.query]);
  // 거르기 값을 주소에 남긴다(기록이 쌓이지 않게 바꿔 쓰기) + 「‹ 점검 목록」용으로 기억
  useEffect(() => {
    const qs = filterQuery(f);
    const want = `#/d${qs ? `?${qs}` : ''}`;
    // 목록 주소일 때만 바꿔 쓴다(그사이 점검을 눌러 주소가 #/d/{점검} 으로 바뀌었으면 건드리지 않음)
    if (/^#\/d(\?|$)/.test(location.hash) && location.hash !== want) history.replaceState(history.state, '', want);
    rememberListQuery(qs);
  }, [f]);
  const setFilter = (patch: Partial<DashFilter>) => setF((cur) => ({ ...cur, ...patch }));
  const reload = useCallback(async () => {
    setLoad({ state: 'loading' });
    try {
      setLoad({ state: 'ok', data: (await api.list()).projects.map(withRecentStage) });
    } catch (e) {
      setLoad({ state: 'error', message: loadError(e) });
    }
  }, []);
  useEffect(() => {
    if (loggedIn) reload();
  }, [loggedIn, reload]);
  if (!SYNC || !loggedIn) return <Gate back="/d" />;
  const all = load.state === 'ok' ? load.data : [];
  const rows = applyFilter(all, f);
  const filtered = isFiltered(f);
  const onLogout = async () => {
    const ok = await confirmDialog({
      title: '이 PC에서 로그아웃할까요?',
      message: '이 PC에서만 나가요. 다른 PC와 휴대폰은 그대로 들어가 있어요.',
      confirmLabel: '로그아웃',
      cancelLabel: '그대로 두기',
    });
    if (!ok) return;
    await logout();
    toast('이 PC에서 로그아웃했어요.');
    go('/');
  };
  return (
    <div class="page wide dash">
      <header class="topbar topbar-nav">
        <Logo />
        <TopNav>
          <button class="link" type="button" aria-expanded={showTrash} aria-controls="list-trash" onClick={() => setShowTrash(!showTrash)}>
            {showTrash ? '휴지통 닫기' : '휴지통'}
          </button>
          {/* 휴대폰에는 로그아웃 없음(현장 앱과 같은 로그인 — 나가면 사진 올리기도 멈춤) */}
          {!touchOnly && (
            <button class="link" type="button" onClick={onLogout}>
              로그아웃(이 PC만)
            </button>
          )}
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </header>
      <h1>올라간 점검</h1>
      <p class="lead">휴대폰에서 올린 점검이에요. 점검일 최근 순.</p>
      {showTrash && (
        <div id="list-trash">
          <ListTrash onChanged={reload} />
        </div>
      )}
      <label class="field">
        <span>건물 이름·주소로 찾기</span>
        <input class="input" type="search" value={f.q} placeholder="예: 한빛, 세종대로" onInput={(e) => setFilter({ q: e.currentTarget.value })} />
      </label>
      {load.state === 'ok' && all.length > 0 && <ListFilters all={all} f={f} onChange={setFilter} />}
      {load.state === 'ok' && all.length > 0 && (
        <p class="dash-count" data-testid="dash-count" aria-live="polite">
          <strong class="num">{rows.length}건</strong>
          {filtered && <span class="num"> · 전체 {all.length}건</span>}
          {filtered && (
            <button class="link" type="button" onClick={() => setF(EMPTY_FILTER)}>
              거르기 모두 풀기
            </button>
          )}
        </p>
      )}
      {load.state === 'loading' && <p class="empty">불러오는 중…</p>}
      {load.state === 'error' && <Retry message={load.message} onRetry={reload} />}
      {load.state === 'ok' && rows.length === 0 && <p class="empty">{all.length === 0 ? '아직 올라간 점검이 없어요.' : f.q.trim() && !isFiltered({ ...f, q: '' }) ? '그 이름·주소의 건물이 없어요.' : '고른 조건에 맞는 점검이 없어요.'}</p>}
      {rows.length > 0 && (
        <ul class="list" style="margin-top:8px">
          {rows.map((p) => (
            <li key={p.id} data-testid="dash-row">
              <button class="row-btn" type="button" onClick={() => go(`/d/${encodeURIComponent(p.id)}`)}>
                <span class="main">
                  <span class="name">{p.name || '(이름 없음)'}</span>
                  <span class="sub num">
                    {formatDate(p.date)} · 사진 {p.photosUp}/{p.photos} · <span data-testid="row-stage">{stageLabel(stageOf(p.stage))}</span>
                  </span>
                  {(p.address || p.use) && <span class="sub">{[p.address, p.use].filter(Boolean).join(' · ')}</span>}
                </span>
                <span class="go">열기 ›</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 목록 거르기 줄: 진행 상태 단추 + 연도·월·지역·건물 용도 고르기 칸(값마다 고르면 몇 건인지) */
function ListFilters(props: { all: ProjectListItem[]; f: DashFilter; onChange(p: Partial<DashFilter>): void }) {
  const { all, f, onChange } = props;
  return (
    <div class="dash-filters">
      <span class="dash-filter-label" id="stage-filter-label">
        진행 상태
      </span>
      <div class="dash-seg" role="group" aria-labelledby="stage-filter-label" data-testid="stage-filter">
        <button type="button" aria-pressed={!f.stage} onClick={() => onChange({ stage: '' })}>
          전체 <span class="cnt num">{countWithout(all, f, 'stage')}건</span>
        </button>
        {facet(all, f, 'stage').map((o) => (
          <button key={o.value} type="button" aria-pressed={f.stage === o.value} onClick={() => onChange({ stage: o.value as Stage })}>
            {o.label} <span class="cnt num">{o.count}건</span>
          </button>
        ))}
      </div>
      <div class="dash-selects">
        <Pick id="year" label="연도" none="모든 연도" value={f.year} options={facet(all, f, 'year')} onChange={(v) => onChange({ year: v, month: '' })} />
        {f.year && f.year !== NO_DATE && <Pick id="month" label="월" none="모든 달" value={f.month} options={facet(all, f, 'month')} onChange={(v) => onChange({ month: v })} />}
        <Pick id="region" label="지역" none="모든 지역" value={f.region} options={facet(all, f, 'region')} onChange={(v) => onChange({ region: v })} />
        <Pick id="use" label="건물 용도" none="모든 용도" value={f.use} options={facet(all, f, 'use')} onChange={(v) => onChange({ use: v })} />
      </div>
    </div>
  );
}

function Pick(props: { id: string; label: string; none: string; value: string; options: FacetOption[]; onChange(v: string): void }) {
  return (
    <label class="field">
      <span>{props.label}</span>
      <select class="select" data-testid={`pick-${props.id}`} value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)}>
        <option value="">{props.none}</option>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.count}건)
          </option>
        ))}
      </select>
    </label>
  );
}

/** 점검 화면 머리: 진행 상태 단추 3개(사무실에서만 바꿈) */
function StagePicker(props: { pid: string; stage: Stage; onChanged(s: Stage): void }) {
  const [saving, setSaving] = useState<Stage | null>(null);
  const pick = async (s: Stage) => {
    if (s === props.stage || saving) return;
    setSaving(s);
    try {
      await api.stage(props.pid, s);
      recentStage.set(props.pid, { stage: s, at: Date.now() });
      props.onChanged(s);
      toast(`「${stageLabel(s)}」 상태로 바꿨어요.`);
    } catch (e) {
      toast(e instanceof AuthError ? '로그인이 풀렸어요. 다시 들어가 주세요.' : e instanceof NetError ? '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.' : '바꾸지 못했어요. 다시 눌러 주세요.', true);
    } finally {
      setSaving(null);
    }
  };
  return (
    <div class="dash-stage">
      <span class="dash-stage-label" id="stage-label">
        진행 상태
      </span>
      <div class="dash-seg" role="group" aria-labelledby="stage-label" data-testid="stage-picker">
        {STAGES.map((s) => (
          <button key={s.key} type="button" aria-pressed={props.stage === s.key} disabled={!!saving} onClick={() => pick(s.key)}>
            {saving === s.key ? '바꾸는 중…' : s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function copyText(text: string) {
  try {
    await copyTable(`<span>${escapeHtml(text)}</span>`, text);
    toast('설명을 복사했어요. 세움터에 붙여 넣으세요.');
  } catch {
    toast('복사하지 못했어요. 설명 글을 직접 골라 복사해 주세요.', true);
  }
}

// ── 점검 하나 ────────────────────────────────────────────
export function DashProject(props: { pid: string }) {
  const loggedIn = useLoggedIn();
  const { pid } = props;
  const [load, setLoad] = useState<Load<ProjectView>>({ state: 'loading' });
  const [urls, setUrls] = useState<UrlMap>(new Map());
  const urlsRef = useRef<UrlMap>(new Map());
  const urlsAt = useRef(0);
  const [tab, setTab] = useState<'tag' | 'order'>('tag');

  const refresh = useCallback(
    async (opts: { quiet?: boolean; urls?: boolean } = {}) => {
      if (!opts.quiet) setLoad({ state: 'loading' });
      try {
        const view = (await api.get(pid)).view;
        setLoad({ state: 'ok', data: view });
        // 받기 주소는 15분이라 10분이 지났으면 모두, 아니면 새로 생긴 사진 것만 새로 받는다
        const need = [...view.photos.map(thumbFile), ...(view.docs ?? []).flatMap((d) => d.pages.map(pageThumbFile))].filter((f): f is { kind: FileKind; id: string } => !!f);
        const full = opts.urls || Date.now() - urlsAt.current > 10 * 60_000;
        const cur = urlsRef.current;
        const want = full ? need : need.filter((f) => !cur.has(ukey(f.kind, f.id)));
        if (want.length) {
          const m = await fetchUrls(pid, want).catch(() => null);
          if (m) {
            const next = full ? m : new Map([...cur, ...m]);
            if (full) urlsAt.current = Date.now();
            urlsRef.current = next;
            setUrls(next);
          }
        }
      } catch (e) {
        if (!opts.quiet) setLoad({ state: 'error', message: loadError(e) });
        else toast(loadError(e), true);
      }
    },
    [pid],
  );
  useEffect(() => {
    if (loggedIn) refresh({ urls: true });
  }, [loggedIn, refresh]);

  if (!SYNC || !loggedIn) return <Gate back={`/d/${encodeURIComponent(pid)}`} />;
  const view = load.state === 'ok' ? load.data : null;
  return (
    <div class="page wide dash">
      <div class="topbar topbar-nav">
        <button class="back" type="button" onClick={() => go(listPath())}>
          ‹ 점검 목록
        </button>
        <TopNav>
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </div>
      {load.state === 'loading' && <p class="empty">불러오는 중…</p>}
      {load.state === 'error' && <Retry message={load.message} onRetry={() => refresh()} />}
      {view && !view.project && <p class="empty">서버에 없는 점검이에요.</p>}
      {view?.project && (
        <>
          <h1>{view.project.name || '(이름 없음)'}</h1>
          <p class="dash-sub num">
            {formatDate(view.project.date)} · 사진 {view.counts.photosUp}/{view.counts.photos}
          </p>
          <StagePicker
            pid={pid}
            stage={stageOf(view.project.stage)}
            onChanged={(s) =>
              setLoad((l) => (l.state === 'ok' && l.data.project ? { state: 'ok', data: { ...l.data, project: { ...l.data.project, stage: s, stageAt: Date.now() } } } : l))
            }
          />
          <BuildingPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />
          {/* 지난번 지적·받을 서류는 이 칸을 아는 서버(2026-12-11~)일 때만 */}
          {view.prior !== undefined && <PriorPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />}
          {view.check !== undefined && <CheckPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />}
          <div class="tabs" role="tablist" style="padding-left:0;padding-right:0">
            <button class="tab" role="tab" type="button" aria-selected={tab === 'tag'} onClick={() => setTab('tag')}>
              사진에 항목 붙이기
            </button>
            <button
              class="tab"
              role="tab"
              type="button"
              aria-selected={tab === 'order'}
              onClick={() => {
                setTab('order');
                refresh({ quiet: true });
              }}
            >
              세움터 순서로 받기
            </button>
          </div>
          {tab === 'tag' ? <TagTab pid={pid} view={view} urls={urls} onChanged={() => refresh({ quiet: true })} /> : <OrderTab pid={pid} view={view} urls={urls} />}
          <ProjectTrash pid={pid} view={view} sheetName={new Map(view.sheets.map((s) => [s.id, s.name]))} onChanged={() => refresh({ quiet: true })} />
        </>
      )}
    </div>
  );
}

interface Ctx {
  sheetName: Map<string, string>;
  pinOf: Map<string, WirePin>;
  /** 그 기록 안에서 몇 번째 사진인지(1부터) */
  indexInPin: Map<string, number>;
}
function useCtx(view: ProjectView): Ctx {
  return useMemo(() => {
    const sheetName = new Map(view.sheets.map((s) => [s.id, s.name]));
    const pinOf = new Map(view.pins.map((p) => [p.id, p]));
    const indexInPin = new Map<string, number>();
    const seen = new Map<string, number>();
    // 휴지통에 간 사진도 번호를 차지한다(지워도 뒤 사진 번호·파일 이름이 휴대폰·PC 표와 같게)
    for (const ph of [...view.photos, ...(view.trash?.photos ?? [])].sort(byTaken)) {
      const n = (seen.get(ph.pinId) ?? 0) + 1;
      seen.set(ph.pinId, n);
      indexInPin.set(ph.id, n);
    }
    return { sheetName, pinOf, indexInPin };
  }, [view]);
}

/** 크게 볼 때·받을 때 이름: 1층_03_남자화장실천장_1.jpg (지금 앱의 사진 이름 규칙) */
function plainName(ctx: Ctx, p: ViewPhoto): string {
  const pin = ctx.pinOf.get(p.pinId);
  return photoFileName(ctx.sheetName.get(pin?.sheetId ?? '') ?? '', pin?.number ?? 0, pin ? fileLocation(pin) : '', ctx.indexInPin.get(p.id) ?? 1, photoExt(p));
}

// ── P2 사진에 항목 붙이기 ────────────────────────────────
type Viewing = { kind: 'photo' | 'page'; id: string; name: string };

function TagTab(props: { pid: string; view: ProjectView; urls: UrlMap; onChanged(): void | Promise<void> }) {
  const { pid, view, urls } = props;
  const ctx = useCtx(view);
  const docs = view.docs ?? [];
  const priorCodes = useMemo(() => new Set((view.prior?.items ?? []).flatMap(priorItemCodes)), [view.prior]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [onlyUntagged, setOnlyUntagged] = useState(false);
  const [picking, setPicking] = useState(false);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  // 화면에서 사라진 사진·쪽은 고른 것에서도 뺀다
  useEffect(() => {
    const ids = new Set([...view.photos.map((p) => p.id), ...docs.flatMap((d) => d.pages.map((p) => p.id))]);
    setSelected((s) => new Set([...s].filter((id) => ids.has(id))));
  }, [view]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const patch = async (body: { add?: { photoId: string; tag: string }[]; remove?: { photoId: string; tag: string }[] }) => {
    const list = [...(body.add ?? []).map((x) => ({ ...x, op: 'add' as const })), ...(body.remove ?? []).map((x) => ({ ...x, op: 'remove' as const }))];
    for (let i = 0; i < list.length; i += TAGS_MAX) {
      const part = list.slice(i, i + TAGS_MAX);
      await api.tags(pid, {
        add: part.filter((x) => x.op === 'add').map(({ photoId, tag }) => ({ photoId, tag })),
        remove: part.filter((x) => x.op === 'remove').map(({ photoId, tag }) => ({ photoId, tag })),
      });
    }
  };

  const addItem = async (item: SeumteoItem) => {
    const tag = tagOf(item);
    const ids = [...selected];
    setPicking(false);
    const ok = await runBusy('항목 붙이는 중', async () => {
      await patch({ add: ids.map((photoId) => ({ photoId, tag })) });
      return true;
    });
    if (!ok) return;
    toast(`사진 ${ids.length}장에 「${tag}」을 붙였어요.`);
    setSelected(new Set());
    props.onChanged();
  };

  const removeTag = async (id: string, tag: string) => {
    const ok = await confirmDialog({ title: `이 사진에서 「${tag}」을 뺄까요?`, message: '사진은 그대로 있어요. 항목만 빠져요.', confirmLabel: '이 항목 빼기' });
    if (!ok) return;
    const done = await runBusy('항목 빼는 중', async () => {
      await patch({ remove: [{ photoId: id, tag }] });
      return true;
    });
    if (done) {
      toast('항목을 뺐어요.');
      props.onChanged();
    }
  };

  /** 「지난번 지적」에서 시작한 기록: 따라온 항목을 그 기록 사진 모두에서 한 번에 빼기 */
  const removePriorTags = async (pin: WirePin) => {
    const tags = pin.prior?.tags ?? [];
    const ops = view.photos.filter((p) => p.pinId === pin.id).flatMap((p) => tags.filter((t) => p.tags.includes(t)).map((tag) => ({ photoId: p.id, tag })));
    if (!ops.length) return;
    const n = new Set(ops.map((o) => o.photoId)).size;
    const ok = await confirmDialog({
      title: `이 기록 사진 ${n}장에서 지난번 지적 항목을 뺄까요?`,
      message: `${tags.join(', ')} — 사진은 그대로 있어요. 항목만 빠져요.`,
      confirmLabel: '항목 빼기',
    });
    if (!ok) return;
    const done = await runBusy('항목 빼는 중', async () => {
      await patch({ remove: ops });
      return true;
    });
    if (done) {
      toast('항목을 뺐어요.');
      props.onChanged();
    }
  };

  const onUploaded = async (pageIds: string[], firstDocId: string) => {
    await props.onChanged();
    // 올린 쪽을 골라 둔다 → 아래 「항목 붙이기」 한 번으로 붙임
    setSelected(new Set(pageIds));
    setOnlyUntagged(false);
    requestAnimationFrame(() => document.getElementById(`doc-${firstDocId}`)?.scrollIntoView({ block: 'start' }));
  };

  const photosOf = (pinId: string) => view.photos.filter((p) => p.pinId === pinId && (!onlyUntagged || p.tags.length === 0));
  const audiosOf = (pinId: string) => view.audios.filter((a) => a.pinId === pinId);
  const sections = view.sheets
    .map((s) => ({ sheet: s, pins: view.pins.filter((p) => p.sheetId === s.id && (photosOf(p.id).length > 0 || (!onlyUntagged && audiosOf(p.id).length > 0))) }))
    .filter((x) => x.pins.length > 0);
  const docsShown = docs.some((d) => d.pages.some((p) => !onlyUntagged || p.tags.length === 0));

  return (
    <>
      <div class="dash-tools">
        {view.docs !== undefined && <DocUploadButton pid={pid} docs={docs} trashDocs={view.trash?.docs ?? []} onUploaded={onUploaded} />}
        {docsShown && (
          <a class="link" href="#dash-docs" onClick={(e) => (e.preventDefault(), document.getElementById('dash-docs')?.scrollIntoView({ block: 'start' }))}>
            사무실에서 올린 자료 {docs.length}개 보기 ↓
          </a>
        )}
      </div>
      <p class="lead" style="margin-top:12px">
        사진을 눌러 고른 뒤 아래 「항목 붙이기」를 누르세요. 사진 아래 항목 이름을 누르면 뺄 수 있어요.
      </p>
      <label class="dash-filter">
        <input type="checkbox" checked={onlyUntagged} onChange={(e) => setOnlyUntagged(e.currentTarget.checked)} />
        항목 없는 사진만
      </label>
      {sections.length === 0 && !docsShown && <p class="empty">{onlyUntagged ? '항목 없는 사진이 없어요.' : '아직 올라온 기록이 없어요.'}</p>}
      {sections.map(({ sheet, pins }) => (
        <section key={sheet.id}>
          <h2>{sheet.name}</h2>
          {pins.map((pin) => {
            const text = recordText(pin);
            const auds = audiosOf(pin.id);
            const priorOn = !!pin.prior?.tags.length && view.photos.some((p) => p.pinId === pin.id && pin.prior!.tags.some((t) => p.tags.includes(t)));
            return (
              <div class="dash-pin" key={pin.id} data-testid="dash-pin">
                <div class="dash-pin-head">
                  <h3>
                    {pin.number}. {locationLabel(pin) || '(위치 이름 없음)'}
                  </h3>
                  <button
                    class="link danger"
                    type="button"
                    onClick={async () => {
                      if (await trashPin(pid, pin, view.photos.filter((p) => p.pinId === pin.id).length)) props.onChanged();
                    }}
                  >
                    이 기록 지우기
                  </button>
                </div>
                {pin.prior && (
                  <p class="dash-prior" data-testid="pin-prior">
                    <span class="dash-prior-label">지난번 지적</span> {[pin.prior.tags.map(tagCode).join(', '), pin.prior.text].filter(Boolean).join(' · ')}
                    {priorOn && (
                      <button class="link" type="button" onClick={() => removePriorTags(pin)}>
                        이 기록 사진에서 항목 빼기
                      </button>
                    )}
                  </p>
                )}
                {text && <p class="dash-memo">{text}</p>}
                {auds.length > 0 && (
                  <div class="dash-audio">
                    {auds.map((a, i) => (
                      <AudioPlay key={a.id} pid={pid} audio={a} index={i + 1} />
                    ))}
                  </div>
                )}
                <div class="thumbs dash-thumbs">
                  {photosOf(pin.id).map((p) => {
                    const f = thumbFile(p);
                    const src = f ? urls.get(ukey(f.kind, f.id)) : null;
                    const sel = selected.has(p.id);
                    return (
                      <div class="dash-photo" key={p.id} data-testid="dash-photo">
                        <button class="thumb" type="button" aria-pressed={sel} aria-label={`${pin.number}번 사진 ${ctx.indexInPin.get(p.id)} ${sel ? '고름' : '고르기'}`} onClick={() => toggle(p.id)}>
                          {src ? <img src={src} alt="" loading="lazy" /> : <span class="cap">{p.uploaded ? '불러오는 중…' : '아직 안 올라옴'}</span>}
                          <span class="n num">{ctx.indexInPin.get(p.id)}</span>
                          {sel && <span class="dash-check">고름</span>}
                        </button>
                        {p.tags.length > 0 && (
                          <div class="dash-tags">
                            {p.tags.map((t) => (
                              <button key={t} class="dash-tag" type="button" title="눌러서 이 항목 빼기" onClick={() => removeTag(p.id, t)}>
                                {t}
                              </button>
                            ))}
                          </div>
                        )}
                        <div class="link-row">
                          <button class="link" type="button" disabled={!p.uploaded} onClick={() => setViewing({ kind: 'photo', id: p.id, name: plainName(ctx, p) })}>
                            크게 보기
                          </button>
                          <button
                            class="link danger"
                            type="button"
                            onClick={async () => {
                              if (await trashPhoto(pid, p, `${pin.number}번 기록의 ${ctx.indexInPin.get(p.id)}번째`)) props.onChanged();
                            }}
                          >
                            지우기
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
      ))}
      <DocsSection
        pid={pid}
        docs={docs}
        urls={urls}
        selected={selected}
        onlyUntagged={onlyUntagged}
        onToggle={toggle}
        onRemoveTag={removeTag}
        onView={(d, p, n) => setViewing({ kind: 'page', id: p.id, name: docPageName(d.title, n, extFromMime(p.mime, '')) })}
        onChanged={() => void props.onChanged()}
        priorCodes={priorCodes}
      />
      {selected.size > 0 && (
        <div class="bottombar">
          <div class="inner">
            <span class="hint num">사진 {selected.size}장 골랐어요</span>
            <button class="btn btn-secondary" type="button" onClick={() => setSelected(new Set())}>
              고르기 취소
            </button>
            <button class="btn btn-primary" type="button" onClick={() => setPicking(true)}>
              항목 붙이기
            </button>
          </div>
        </div>
      )}
      {picking && (
        <BottomSheet title={`항목 붙이기 — ${selected.size}장`} onClose={() => setPicking(false)} closeLabel="그만두기">
          <div class="dash-groups">
            {SEUMTEO_GROUPS.map((g) => (
              <section key={g.code}>
                <h3>
                  {g.code} {g.name}
                </h3>
                <div class="dash-items">
                  {g.items.map((it) => (
                    <button key={it.code} class="btn btn-secondary" type="button" onClick={() => addItem(it)}>
                      {it.code} {it.name}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </BottomSheet>
      )}
      {viewing && <BigPhoto pid={pid} kind={viewing.kind} id={viewing.id} name={viewing.name} onClose={() => setViewing(null)} />}
    </>
  );
}

/** 크게 보기(원본) — 여기서 이 사진 하나 받기. 현장 사진(photo)·올린 자료의 쪽(page) */
function BigPhoto(props: { pid: string; kind: 'photo' | 'page'; id: string; name: string; onClose(): void }) {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    (async () => {
      try {
        const u = (await api.urls(props.pid, [{ kind: props.kind, id: props.id }])).urls[0]?.url;
        if (!u) throw new Error('none');
        const b = await fetchFile(u);
        if (!alive) return;
        made = URL.createObjectURL(b);
        setBlob(b);
        setUrl(made);
      } catch {
        if (alive) setError('사진을 받지 못했어요. 닫고 다시 해 주세요.');
      }
    })();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKey);
      if (made) URL.revokeObjectURL(made);
    };
  }, [props.kind, props.id]);
  return (
    <div class="viewer" role="dialog" aria-modal="true" aria-label="사진 크게 보기">
      <div class="vbar">
        <span class="name">{props.name}</span>
        <button type="button" disabled={!blob} onClick={() => blob && saveBlob(blob, props.name)}>
          이 사진 받기
        </button>
        <button type="button" onClick={props.onClose}>
          닫기
        </button>
      </div>
      <div class="vimg">{url ? <img src={url} alt={props.name} /> : <p style="color:#f8f7f2">{error || '불러오는 중…'}</p>}</div>
    </div>
  );
}

// ── P4 녹음 듣기 ─────────────────────────────────────────
function AudioPlay(props: { pid: string; audio: ViewAudio; index: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);
  const label = `녹음 ${props.index} 듣기${props.audio.durationMs ? ` (${formatDuration(props.audio.durationMs)})` : ''}`;
  if (!props.audio.uploaded)
    return (
      <button class="btn btn-secondary btn-sm" type="button" disabled>
        녹음 {props.index} — 아직 안 올라옴
      </button>
    );
  if (src) return <audio controls autoPlay src={src} aria-label={`녹음 ${props.index}`} />;
  return (
    <button
      class="btn btn-secondary btn-sm"
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const u = (await api.urls(props.pid, [{ kind: 'audio', id: props.audio.id }])).urls[0]?.url;
          if (!u) throw new Error('none');
          setSrc(URL.createObjectURL(await fetchFile(u)));
        } catch {
          toast('녹음을 받지 못했어요. 다시 눌러 주세요.', true);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? '받는 중…' : label}
    </button>
  );
}

// ── P3 세움터 순서로 받기 ─────────────────────────────────
/** 세움터 순서에 들어갈 한 장 — 현장 사진 먼저(찍은 순서), 그다음 사무실에서 올린 자료의 쪽(올린 순서) */
interface OrderEntry {
  kind: 'photo' | 'page';
  id: string;
  tags: string[];
  caption: string;
  ext: string;
  uploaded: boolean;
  thumb: { kind: FileKind; id: string } | null;
}

function orderEntries(view: ProjectView, ctx: Ctx): OrderEntry[] {
  const photos = view.photos.map((p): OrderEntry => {
    const pin = ctx.pinOf.get(p.pinId);
    return { kind: 'photo', id: p.id, tags: p.tags, caption: pin ? seumteoCaption(pin, ctx.sheetName.get(pin.sheetId) ?? '') : '', ext: photoExt(p), uploaded: p.uploaded, thumb: thumbFile(p) };
  });
  // 「지난 점검 …」 자료(지난 보고서 사진)는 올해 사진이 아니므로 넣지 않는다(항목을 붙여도) — lib/priorDocs.ts
  const pages = (view.docs ?? []).filter((d: ViewDoc) => !isPriorDoc(d.title)).flatMap((d: ViewDoc) =>
    d.pages.map((p: ViewDocPage): OrderEntry => ({ kind: 'page', id: p.id, tags: p.tags, caption: docCaption(d), ext: extFromMime(p.mime, ''), uploaded: p.uploaded, thumb: pageThumbFile(p) })),
  );
  return [...photos, ...pages];
}

function OrderTab(props: { pid: string; view: ProjectView; urls: UrlMap }) {
  const { pid, view, urls } = props;
  const ctx = useCtx(view);
  const groups = useMemo(() => groupBySeumteo(orderEntries(view, ctx)), [view, ctx]);

  const download = async (code: string, entries: OrderEntry[]) => {
    const ready = entries.map((x, i) => ({ x, name: seumteoFileName(code, x.caption, i + 1, x.ext) })).filter((r) => r.x.uploaded);
    const res = await runBusy('사진 받는 중', async (progress) => {
      const u = await fetchUrls(
        pid,
        ready.map((r) => ({ kind: r.x.kind, id: r.x.id })),
      );
      let n = 0;
      for (const r of ready) {
        progress('사진 받는 중', n, ready.length);
        const url = u.get(ukey(r.x.kind, r.x.id));
        if (!url) continue;
        saveBlob(await fetchFile(url), r.name);
        n++;
        // 브라우저가 한꺼번에 받기를 막지 않게 조금씩
        await new Promise((res) => setTimeout(res, 250));
      }
      return n;
    });
    if (res === undefined) return;
    const skipped = entries.length - res;
    toast(skipped ? `사진 ${res}장을 받았어요. 아직 안 올라온 사진 ${skipped}장은 빠졌어요.` : `사진 ${res}장을 받았어요.`, skipped > 0);
  };

  if (groups.length === 0) return <p class="empty">아직 항목을 붙인 사진이 없어요. 「사진에 항목 붙이기」에서 붙여 주세요.</p>;
  return (
    <>
      <p class="lead" style="margin-top:12px">
        세움터 항목 순서예요. 설명을 복사해 세움터에 붙이고, 사진은 항목마다 받으세요. 사무실에서 올린 자료는 현장 사진 뒤에 와요.
      </p>
      {groups.map((g) => (
        <section key={g.item.code} data-testid="order-item">
          <div class="dash-item-head">
            <h2>
              {g.item.code} {g.item.name} <span class="cap num">사진 {g.photos.length}장</span>
            </h2>
            <button class="btn btn-secondary" type="button" onClick={() => download(g.item.code, g.photos)}>
              사진 받기
            </button>
          </div>
          <ol class="dash-order">
            {g.photos.map((x, i) => {
              const src = x.thumb ? urls.get(ukey(x.thumb.kind, x.thumb.id)) : null;
              return (
                <li key={x.id} data-testid={x.kind === 'page' ? 'order-page' : 'order-photo'}>
                  {src ? <img src={src} alt="" loading="lazy" /> : <span class="noimg cap">{x.uploaded ? '' : '아직 안 올라옴'}</span>}
                  <div style="min-width:0">
                    <p class="dash-caption">{x.caption}</p>
                    <p class="dash-file">{seumteoFileName(g.item.code, x.caption, i + 1, x.ext)}</p>
                  </div>
                  <button class="btn btn-secondary btn-sm" type="button" onClick={() => copyText(x.caption)}>
                    설명 복사
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </>
  );
}
