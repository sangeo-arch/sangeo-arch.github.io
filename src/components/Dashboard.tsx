/**
 * 사무실 PC 화면(같은 앱 주소, 들어가면 봄) — 점검 목록 · 층별로 보기(DashFloor) · 사진에 세움터 항목 붙이기 · 세움터 순서로 받기 · 건물 정보·서류.
 * 서버에서 받은 사진·녹음은 메모리에만 둔다(받기 주소는 15분, 저장 안 함). 직접 받은 파일만 내려받기 폴더에 남는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { go } from '../hooks';
import { copyTable } from '../lib/browser';
import { isPhoneFloorPin } from '../lib/floorPin';
import { extFromMime, formatDate } from '../lib/naming';
import { officeFloors, orderEntries, photoPlaces, photoTitles, type OrderEntry, type PinGroup } from '../lib/officePhotos';
import { recordText } from '../lib/record';
import { groupBySeumteo, seumteoFileName } from '../lib/seumteo';
import { docPageName } from '../lib/docs';
import { priorItemCodes } from '../lib/priorDocs';
import { api, fetchFile } from '../lib/sync/api';
import { isLoggedIn, logout, onAuthChange } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import { AuthError, NetError, StatusError } from '../lib/sync/http';
import { EMPTY_FILTER, NO_DATE, applyFilter, countWithout, facet, filterQuery, isFiltered, keepNumber, listPath, parseFilter, rememberListQuery, type DashFilter, type FacetOption, shortAddress } from '../lib/classify';
import {
  STAGES,
  stageLabel,
  stageOf,
  tagCode,
  type FileKind,
  type ProjectListItem,
  type ProjectView,
  type Stage,
  type WirePin,
} from '../shared/sync-model';
import { Logo, SwitchButton, TopNav, UpdateBar, confirmDialog, isTouchOnly, runBusy, toast } from './ui';
import { BuildingPanel } from './DashBuilding';
import { ListTrash, ProjectTrash, trashPhoto, trashPhotos, trashPin } from './DashTrash';
import { DocUploadButton, DocsSection } from './DashDocs';
import { SuggestTags } from './SuggestTags';
import { TagPicker } from './TagPicker';
import { FloorTab, Thumb } from './DashFloor';
import { AudioPlay, BigPhoto, FloorNav, afterTrash, eul, keepFirst, keepSeen, type BigItem } from './DashParts';
import { PriorPanel } from './DashPrior';
import { RegisterSheet, SetupPage, setupPath } from './DashRegister';
import { CheckPanel } from './DashCheck';
import { fetchUrls, pageThumbFile, patchTags, saveBlob, thumbFile, ukey, type UrlMap } from './dashUtil';
import './dashboard.css';

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: T };

const NOT_FOUND = '이 점검을 찾지 못했어요. 지운 점검이면 점검 목록의 「휴지통」에서 되살릴 수 있어요.';

function loadError(e: unknown): string {
  if (e instanceof AuthError) return '로그인이 풀렸어요. 다시 들어가 주세요.';
  if (e instanceof NetError) return '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 「다시 불러오기」를 눌러 주세요.';
  if (e instanceof StatusError && e.status === 404) return NOT_FOUND;
  return '불러오지 못했어요. 「다시 불러오기」를 눌러 주세요.';
}

function useLoggedIn(): boolean {
  const [v, setV] = useState(isLoggedIn);
  useEffect(() => {
    // 화면을 그린 뒤 듣기 시작하기 전에 로그인이 끝났을 수 있다 → 한 번 더 본다(놓치면 들어갔는데도 「들어가기」가 남는다)
    setV(isLoggedIn());
    return onAuthChange(setV);
  }, []);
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
      <h1>점검 목록</h1>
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

/** 「사진 48장」 · 아직 다 안 올라왔으면 「사진 48장 중 36장 올라옴」 */
const photoCountText = (c: { photos: number; photosUp: number }) => (!c.photos ? '사진 없음' : c.photosUp >= c.photos ? `사진 ${c.photos}장` : `사진 ${c.photos}장 중 ${c.photosUp}장 올라옴`);

// ── P1 점검 목록 ─────────────────────────────────────────
export function DashList(props: { query: string; updateReady: boolean; onUpdate(): void }) {
  const loggedIn = useLoggedIn();
  const [load, setLoad] = useState<Load<ProjectListItem[]>>({ state: 'loading' });
  const [f, setF] = useState<DashFilter>(() => parseFilter(new URLSearchParams(props.query)));
  const [showTrash, setShowTrash] = useState(false);
  const slim = useSlim();
  const [registering, setRegistering] = useState(false);
  // 연도·지역·용도 칸은 찾을 때만 편다(점검이 첫 화면에 보이게). 걸러 둔 값이 있으면 늘 보인다
  const [moreOpen, setMoreOpen] = useState(false);
  const more = moreOpen || !!(f.year || f.month || f.region || f.use);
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
  const trash = (
    <button class="link" type="button" aria-expanded={showTrash} aria-controls="list-trash" onClick={() => setShowTrash(!showTrash)}>
      {showTrash ? '휴지통 닫기' : '휴지통'}
    </button>
  );
  return (
    <div class="page wide dash">
      <header class="topbar topbar-nav">
        <Logo />
        <TopNav>
          {/* 휴대폰에서는 제목 줄에 — 셋을 한 줄에 놓으면 머리가 두 줄이 된다 */}
          {!slim && trash}
          {/* 휴대폰에는 로그아웃 없음(현장 앱과 같은 로그인 — 나가면 사진 올리기도 멈춤) */}
          {!touchOnly && (
            <button class="link" type="button" onClick={onLogout}>
              로그아웃(이 PC만)
            </button>
          )}
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </header>
      {props.updateReady && <UpdateBar onUpdate={props.onUpdate} />}
      <div class="dash-title">
        <h1>점검 목록</h1>
        {slim && trash}
        {/* 집 등록은 PC 에서만(2026-12-31 사장님 「휴대폰에서는 집 등록 못함 대시보드에서만 하도록」) */}
        {!touchOnly && (
          <button class="btn btn-primary" type="button" onClick={() => setRegistering(true)}>
            집 등록하기
          </button>
        )}
      </div>
      <p class="lead">{touchOnly ? '집 등록은 사무실 PC에서 해요.' : '여기에 등록한 집이 휴대폰 첫 화면에 나와요.'}</p>
      {registering && <RegisterSheet onClose={() => setRegistering(false)} />}
      {showTrash && (
        <div id="list-trash">
          <ListTrash onChanged={reload} />
        </div>
      )}
      <input class="input" type="search" aria-label="건물 이름·주소로 찾기" value={f.q} placeholder="건물 이름·주소로 찾기" onInput={(e) => setFilter({ q: e.currentTarget.value })} />
      {load.state === 'ok' && all.length > 0 && <ListFilters all={all} f={f} more={more} onChange={setFilter} />}
      {load.state === 'ok' && all.length > 0 && (
        <p class="dash-count" data-testid="dash-count" aria-live="polite">
          {filtered && (
            <>
              <strong class="num">{rows.length}건</strong>
              <span class="num"> · 전체 {all.length}건</span>
            </>
          )}
          {!more && (
            <button class="link" type="button" aria-expanded={false} onClick={() => setMoreOpen(true)}>
              연도·지역·용도로 찾기
            </button>
          )}
          {filtered && (
            <button class="link" type="button" onClick={() => setF(EMPTY_FILTER)}>
              거르기 모두 풀기
            </button>
          )}
        </p>
      )}
      {load.state === 'loading' && <p class="empty">불러오는 중…</p>}
      {load.state === 'error' && <Retry message={load.message} onRetry={reload} />}
      {load.state === 'ok' && rows.length === 0 && <p class="empty">{all.length === 0 ? `아직 등록한 집이 없어요.${touchOnly ? '' : ' 「집 등록하기」로 시작하세요.'}` : f.q.trim() && !isFiltered({ ...f, q: '' }) ? '그 이름·주소의 건물이 없어요.' : '고른 조건에 맞는 점검이 없어요.'}</p>}
      {rows.length > 0 && (
        <ul class="list" style="margin-top:8px">
          {rows.map((p) => (
            <li key={p.id} data-testid="dash-row">
              <button class="row-btn" type="button" onClick={() => go(`/d/${encodeURIComponent(p.id)}`)}>
                <span class="main">
                  <span class="dash-row-top">
                    <span class="name">{p.name || '(이름 없음)'}</span>
                    <span class={`dash-row-stage ${stageOf(p.stage)}`} data-testid="row-stage">
                      {stageLabel(stageOf(p.stage))}
                    </span>
                  </span>
                  <span class="sub num">
                    {formatDate(p.date)} · {photoCountText(p)}
                  </span>
                  {(p.address || p.use) && <span class="sub">{[keepNumber(shortAddress(p.address ?? '')), p.use].filter(Boolean).join(' · ')}</span>}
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

/** 목록 거르기 줄: 진행 상태 단추 + (more) 연도·월·지역·건물 용도 고르기 칸(값마다 고르면 몇 건인지) */
function ListFilters(props: { all: ProjectListItem[]; f: DashFilter; more: boolean; onChange(p: Partial<DashFilter>): void }) {
  const { all, f, onChange } = props;
  return (
    <div class="dash-filters">
      <div class="dash-seg" role="group" aria-label="진행 상태" data-testid="stage-filter">
        <button type="button" aria-pressed={!f.stage} onClick={() => onChange({ stage: '' })}>
          전체 <span class="cnt num">{countWithout(all, f, 'stage')}건</span>
        </button>
        {facet(all, f, 'stage').map((o) => (
          <button key={o.value} type="button" aria-pressed={f.stage === o.value} onClick={() => onChange({ stage: o.value as Stage })}>
            {o.label} <span class="cnt num">{o.count}건</span>
          </button>
        ))}
      </div>
      {props.more && <div class="dash-selects">
        <Pick id="year" label="연도" none="모든 연도" value={f.year} options={facet(all, f, 'year')} onChange={(v) => onChange({ year: v, month: '' })} />
        {f.year && f.year !== NO_DATE && <Pick id="month" label="월" none="모든 달" value={f.month} options={facet(all, f, 'month')} onChange={(v) => onChange({ month: v })} />}
        <Pick id="region" label="지역" none="모든 지역" value={f.region} options={facet(all, f, 'region')} onChange={(v) => onChange({ region: v })} />
        <Pick id="use" label="건물 용도" none="모든 용도" value={f.use} options={facet(all, f, 'use')} onChange={(v) => onChange({ use: v })} />
      </div>}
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

/** 점검 화면 머리: 진행 상태 고르기 칸(사무실에서만 바꿈). 늘 보이던 큰 단추 세 개는 탭과 헷갈리고 휴대폰 한 화면을 차지해 한 줄로(2026-12-31) */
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
    <label class="dash-stage">
      <span>진행 상태</span>
      <select class="select" data-testid="stage-picker" value={saving ?? props.stage} disabled={!!saving} onChange={(e) => void pick(e.currentTarget.value as Stage)}>
        {STAGES.map((s) => (
          <option key={s.key} value={s.key}>
            {saving === s.key ? '바꾸는 중…' : s.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function copyText(text: string) {
  try {
    await copyTable(`<span>${escapeHtml(text)}</span>`, text);
    toast('설명을 복사했어요. 세움터에 붙여 넣으세요.');
    return true;
  } catch {
    toast('복사하지 못했어요. 설명 글을 직접 골라 복사해 주세요.', true);
    return false;
  }
}

type DashTab = 'floor' | 'tag' | 'order' | 'info';
/** 이름을 두 도막으로 — 휴대폰에서는 두 줄로 접어 탭 네 개를 한 줄에 놓는다 */
const TABS: { key: DashTab; label: [string, string] }[] = [
  { key: 'floor', label: ['층별로 ', '보기'] },
  { key: 'tag', label: ['사진에 항목 ', '붙이기'] },
  { key: 'order', label: ['세움터 순서로 ', '받기'] },
  { key: 'info', label: ['건물 ', '정보·서류'] },
];

/** 머리를 줄이는 화면: 휴대폰과 눕힌 휴대폰. `dashboard.css` 맨 아래 「휴대폰 머리」와 같은 조건이어야 한다 */
const SLIM = '(max-width: 699px), (orientation: landscape) and (max-height: 540px)';
function useSlim(): boolean {
  const [on, setOn] = useState(() => window.matchMedia(SLIM).matches);
  useEffect(() => {
    const m = window.matchMedia(SLIM);
    const sync = () => setOn(m.matches);
    sync();
    m.addEventListener('change', sync);
    return () => m.removeEventListener('change', sync);
  }, []);
  return on;
}

// ── 점검 하나 ────────────────────────────────────────────
export function DashProject(props: { pid: string }) {
  const loggedIn = useLoggedIn();
  const { pid } = props;
  const [load, setLoad] = useState<Load<ProjectView>>({ state: 'loading' });
  const [urls, setUrls] = useState<UrlMap>(new Map());
  const urlsRef = useRef<UrlMap>(new Map());
  const urlsAt = useRef(0);
  const [tab, setTab] = useState<DashTab>('floor');
  /** 방금 올린 서류 — 「사진에 항목 붙이기」로 옮겨 가 그 쪽을 골라 둔다 */
  const [fresh, setFresh] = useState<{ pages: string[]; doc: string } | null>(null);
  const slim = useSlim();
  /** 층별로 보기 안의 안쪽 화면(사진 넣기·360)이 열려 있는지 — 휴대폰에서는 그동안 탭과 진행 상태를 접는다 */
  const [inner, setInner] = useState(false);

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
  /** 점검 목록과 같은 수로 — 목록은 서버가 세어 360 원본도 들어 있다 */
  const n360 = view?.panos?.photos.length ?? 0;
  const untagged = view?.photos.filter((p) => p.tags.length === 0).length ?? 0;
  const sum = { photos: (view?.counts.photos ?? 0) + n360, photosUp: (view?.counts.photosUp ?? 0) + (view?.panos?.photos ?? []).filter((p) => p.uploaded).length };
  return (
    <div class={`page wide dash${inner && tab === 'floor' ? ' dash-inner' : ''}`}>
      <div class="topbar topbar-nav">
        <button class="back" type="button" aria-label={slim ? '점검 목록으로' : undefined} onClick={() => go(listPath())}>
          ‹ {slim ? '목록' : '점검 목록'}
        </button>
        {/* 휴대폰: 이름을 이 줄에 넣어 일하는 칸을 위로(2027-01-01 사장님 승인) */}
        {slim && view?.project && <h1 class="title">{view.project.name || '(이름 없음)'}</h1>}
        <TopNav>
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </div>
      {load.state === 'loading' && <p class="empty">불러오는 중…</p>}
      {load.state === 'error' && <Retry message={load.message} onRetry={() => refresh()} />}
      {view && !view.project && <p class="empty">{NOT_FOUND}</p>}
      {view?.project && (
        <>
          <div class="dash-head">
            <div>
              {!slim && <h1>{view.project.name || '(이름 없음)'}</h1>}
              {slim ? (
                <p class="dash-sub num">
                  <span>{formatDate(view.project.date)}</span> <span>{photoCountText(sum)}</span>
                </p>
              ) : (
                <p class="dash-sub num">
                  {formatDate(view.project.date)}
                  {' · '}
                  {photoCountText(sum)}
                  {sum.photos > 0 && sum.photosUp >= sum.photos && ' 모두 올라옴'}
                  {n360 > 0 && ` (360\u00a0사진 ${n360}장\u00a0포함)`}
                  {untagged > 0 && (
                    <>
                      {' · '}
                      <span data-testid="head-left">항목 없는 사진 {untagged}장</span>
                    </>
                  )}
                </p>
              )}
            </div>
            <StagePicker
              pid={pid}
              stage={stageOf(view.project.stage)}
              onChanged={(s) =>
                setLoad((l) => (l.state === 'ok' && l.data.project ? { state: 'ok', data: { ...l.data, project: { ...l.data.project, stage: s, stageAt: Date.now() } } } : l))
              }
            />
          </div>
          <div class="tabs dash-tabs" role="tablist" style="padding-left:0;padding-right:0">
            {TABS.map((t) => (
              <button
                key={t.key}
                class="tab"
                role="tab"
                type="button"
                aria-selected={tab === t.key}
                onClick={() => {
                  setTab(t.key);
                  setFresh(null);
                  // 다른 탭에서 바꾼 것·그사이 올라온 사진이 보이게
                  if (t.key !== tab) refresh({ quiet: true });
                }}
              >
                <span>
                  <span>{t.label[0]}</span>
                  <wbr />
                  <span>{t.label[1]}</span>
                </span>
              </button>
            ))}
          </div>
          {tab === 'floor' && <FloorTab pid={pid} view={view} urls={urls} onInner={setInner} onChanged={() => refresh({ quiet: true })} />}
          {tab === 'tag' && <TagTab pid={pid} view={view} urls={urls} fresh={fresh} onChanged={() => refresh({ quiet: true })} />}
          {tab === 'order' && <OrderTab pid={pid} view={view} urls={urls} onTag={() => setTab('tag')} />}
          {tab === 'info' && (
            <div style="margin-top:16px">
              {view.docs !== undefined && (
                <section class="dash-setup-link">
                  <DocUploadButton
                    pid={pid}
                    docs={view.docs}
                    trashDocs={view.trash?.docs ?? []}
                    onUploaded={async (pages, doc) => {
                      // 다시 읽는 동안 다른 칸을 열어 적다가 화면이 넘어가 글이 사라지지 않게 막아 둔다
                      await runBusy('올린 자료 여는 중', () => refresh({ quiet: true }));
                      setFresh({ pages, doc });
                      setTab('tag');
                    }}
                  />
                  <p class="small muted">검사 합격증·청소 영수증 같은 서류를 넣어요. 올리면 바로 항목을 붙일 수 있어요.</p>
                  {view.docs.length > 0 && (
                    <button class="link" type="button" data-testid="docs-open" onClick={() => (setFresh({ pages: [], doc: view.docs![0].id }), setTab('tag'))}>
                      올린 자료 {view.docs.length}개 보기
                    </button>
                  )}
                </section>
              )}
              <BuildingPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />
              {/* 지난번 지적·받을 서류는 이 칸을 아는 서버(2026-12-11~)일 때만 */}
              {view.prior !== undefined && <PriorPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />}
              {view.check !== undefined && <CheckPanel pid={pid} view={view} onChanged={() => refresh({ quiet: true })} />}
              {/* 드물게 쓰는 것이라 아래로(2026-12-31) */}
              {!isTouchOnly() && (
                <section class="dash-setup-link">
                  <button class="btn btn-secondary" type="button" onClick={() => go(setupPath(pid))}>
                    집 이름·도면 고치기
                  </button>
                  <p class="small muted">집 이름·점검일·층 이름을 고치고 도면을 더 넣어요. 휴대폰에서 이 집을 다시 열면 저절로 들어가요.</p>
                </section>
              )}
            </div>
          )}
          <ProjectTrash pid={pid} view={view} sheetName={new Map(view.sheets.map((s) => [s.id, s.name]))} whole={tab === 'info'} onChanged={() => refresh({ quiet: true })} />
        </>
      )}
    </div>
  );
}

// ── 집 등록: 도면 넣기 ───────────────────────────────────
export function DashSetup(props: { pid: string }) {
  const loggedIn = useLoggedIn();
  const { pid } = props;
  const [load, setLoad] = useState<Load<ProjectView>>({ state: 'loading' });
  const reload = useCallback(async (): Promise<ProjectView | null> => {
    try {
      const view = (await api.get(pid)).view;
      setLoad({ state: 'ok', data: view });
      return view;
    } catch (e) {
      // 이미 보이던 화면은 그대로 두고 알리기만
      setLoad((l) => (l.state === 'ok' ? l : { state: 'error', message: loadError(e) }));
      return null;
    }
  }, [pid]);
  // 주소를 바로 열거나 PC 에서 보낸 주소를 눌러도 휴대폰에서는 고치지 못한다
  const touchOnly = useMemo(isTouchOnly, []);
  useEffect(() => {
    if (loggedIn && !touchOnly) void reload();
  }, [loggedIn, reload]);
  if (!SYNC || !loggedIn) return <Gate back={setupPath(pid)} />;
  return (
    <div class="page dash dash-setup">
      <div class="topbar topbar-nav">
        <button class="back" type="button" onClick={() => go(listPath())}>
          ‹ 점검 목록
        </button>
        <TopNav>
          <SwitchButton to="field" onClick={() => go('/')} />
        </TopNav>
      </div>
      {touchOnly ? (
        <p class="empty">집 등록과 도면 넣기는 사무실 PC에서 해요.</p>
      ) : (
        load.state === 'loading' && <p class="empty">불러오는 중…</p>
      )}
      {load.state === 'error' && <Retry message={load.message} onRetry={() => void reload()} />}
      {load.state === 'ok' && (load.data.project ? <SetupPage pid={pid} view={load.data} reload={reload} /> : <p class="empty">{NOT_FOUND}</p>)}
    </div>
  );
}

// ── P2 사진에 항목 붙이기 ────────────────────────────────
function TagTab(props: { pid: string; view: ProjectView; urls: UrlMap; fresh: { pages: string[]; doc: string } | null; onChanged(): void | Promise<void> }) {
  const { pid, view, urls } = props;
  const docs = view.docs ?? [];
  const floors = useMemo(() => officeFloors(view), [view]);
  const names = useMemo(() => photoPlaces(view, floors), [view, floors]);
  const titles = useMemo(() => photoTitles(floors), [floors]);
  const priorCodes = useMemo(() => new Set((view.prior?.items ?? []).flatMap(priorItemCodes)), [view.prior]);
  // 방금 올린 쪽은 골라 둔 채로 연다 → 아래 「항목 붙이기」 한 번으로 붙임
  const [selected, setSelected] = useState<Set<string>>(() => new Set(props.fresh?.pages));
  useEffect(() => {
    if (props.fresh) document.getElementById(`doc-${props.fresh.doc}`)?.scrollIntoView({ block: 'start' });
  }, []);
  /** 고른 층만 보기('' = 모든 층) */
  const [floorId, setFloorId] = useState(() => {
    // 앞 층을 다 붙였으면 아직 남은 첫 층부터 연다 — 다시 들어올 때마다 끝난 층을 지나 내려가지 않게(2026-12-31)
    const on = floors.filter((f) => f.photos.length > 0);
    const left = on.find((f) => f.photos.some((p) => p.tags.length === 0));
    return !props.fresh && left && left !== on[0] ? left.sheet.id : '';
  });
  const [onlyUntagged, setOnlyUntagged] = useState(false);
  const [picking, setPicking] = useState(false);
  const [viewing, setViewing] = useState<BigItem | null>(null);
  // 화면에서 사라진 사진·쪽은 고른 것에서도 뺀다
  useEffect(() => {
    const ids = new Set([...view.photos.map((p) => p.id), ...docs.flatMap((d) => d.pages.map((p) => p.id))]);
    setSelected((s) => new Set([...s].filter((id) => ids.has(id))));
  }, [view]);

  const toggle = (...ids: string[]) =>
    setSelected((s) => {
      const n = new Set(s);
      const add = !ids.every((id) => n.has(id));
      for (const id of ids) if (add) n.add(id); else n.delete(id);
      return n;
    });

  const removeTag = async (id: string, tag: string) => {
    const ok = await confirmDialog({ title: `이 사진에서 「${tag}」${eul(tag)} 뺄까요?`, message: '사진은 그대로 있어요. 항목만 빠져요.', confirmLabel: '이 항목 빼기' });
    if (!ok) return;
    const done = await runBusy('항목 빼는 중', async () => {
      await patchTags(pid, { remove: [{ photoId: id, tag }] });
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
      await patchTags(pid, { remove: ops });
      return true;
    });
    if (done) {
      toast('항목을 뺐어요.');
      props.onChanged();
    }
  };

  const pickedPhotos = view.photos.filter((p) => selected.has(p.id)).map((p) => p.id);
  const trashPicked = async () => {
    const pages = selected.size - pickedPhotos.length;
    const unseen = pickedPhotos.filter((id) => !onScreen.has(id)).length;
    if (await trashPhotos(pid, pickedPhotos, `${unseen ? `다른 층 등 지금 화면에 안 보이는 사진 ${unseen}장도 함께 지워요. ` : ''}${pages ? `고른 자료 ${pages}쪽은 그대로 있어요. ` : ''}`)) props.onChanged();
  };

  const shownOf = (g: PinGroup) => g.photos.filter((p) => !onlyUntagged || p.tags.length === 0);
  // 층 목록의 숫자 = 아직 항목이 없는 사진. 기록이 있는 층만
  const navFloors = floors.filter((f) => f.groups.some((g) => g.photos.length > 0 || g.audios.length > 0));
  const leftOn = (f: (typeof floors)[number]) => f.photos.filter((p) => p.tags.length === 0).length;
  const leftText = (n: number) => (n ? `${n}장 남음` : '다 붙임');
  const only = navFloors.some((f) => f.sheet.id === floorId) ? floorId : '';
  const sections = floors
    .filter((f) => !only || f.sheet.id === only)
    .map((f) => ({ sheet: f.sheet, groups: f.groups.filter((g) => shownOf(g).length > 0 || (!onlyUntagged && g.audios.length > 0)) }))
    .filter((x) => x.groups.length > 0);
  /** 고른 것 가운데 지금 화면에 안 보이는 것 — 다른 층 사진에 모르고 항목을 붙이거나 지우지 않게 알린다 */
  const onScreen = new Set([...sections.flatMap((x) => x.groups.flatMap((g) => shownOf(g).map((p) => p.id))), ...docs.flatMap((d) => d.pages.filter((p) => !onlyUntagged || p.tags.length === 0).map((p) => p.id))]);
  const hidden = [...selected].filter((id) => !onScreen.has(id)).length;
  /** 크게 보기에서 넘겨 볼 차례: 화면에 보이는 사진 차례, 자료는 그 자료의 쪽 차례 */
  const viewDoc = viewing?.kind === 'page' ? docs.find((d) => d.pages.some((p) => p.id === viewing.id)) : undefined;
  const strip: BigItem[] = viewDoc
    ? viewDoc.pages.map((p, n) => ({ kind: 'page' as const, id: p.id, name: docPageName(viewDoc.title, n + 1, extFromMime(p.mime, '')), up: p.uploaded })).filter((x) => x.up)
    : sections.flatMap((x) => x.groups.flatMap((g) => shownOf(g).filter((p) => p.uploaded).map((p) => ({ kind: 'photo' as const, id: p.id, name: names.get(p.id)?.name ?? '', title: titles.get(p.id) }))));
  /** 이 층을 다 붙였으면 다음에 갈 층 */
  const nowAt = navFloors.findIndex((f) => f.sheet.id === only);
  const nextLeft = only && leftOn(navFloors[nowAt]) === 0 ? [...navFloors.slice(nowAt + 1), ...navFloors.slice(0, nowAt)].find((f) => leftOn(f) > 0) : undefined;
  const docsShown = docs.some((d) => d.pages.some((p) => !onlyUntagged || p.tags.length === 0));

  return (
    <>
      <p class="lead dash-tag-lead">{selected.size ? '이제 아래 「항목\u00a0붙이기」를 누르세요.' : '사진을 누르면 아래에 「항목\u00a0붙이기」가 나와요.'}</p>
      <div class="dash-tools dash-tag-tools">
        <label class="dash-filter">
          <input type="checkbox" checked={onlyUntagged} onChange={(e) => setOnlyUntagged(e.currentTarget.checked)} />
          <span>
            {only ? '이 층에서 항목 없는 사진만' : '항목 없는 사진만'} 보기 <span class="cap num">({floors.filter((f) => !only || f.sheet.id === only).reduce((n, f) => n + leftOn(f), 0)}장)</span>
          </span>
        </label>
        {docsShown && (
          <a class="link" href="#dash-docs" onClick={(e) => (e.preventDefault(), document.getElementById('dash-docs')?.scrollIntoView({ block: 'start' }))}>
            사무실에서 올린 자료 {docs.length}개 보기
          </a>
        )}
      </div>
      <div class={navFloors.length > 1 ? 'dash-tag-cols' : ''}>
      {navFloors.length > 1 && (
        <FloorNav
          testid="tag-floors"
          items={[{ id: '', name: '모든 층', note: leftText(navFloors.reduce((n, f) => n + leftOn(f), 0)) }, ...navFloors.map((f) => ({ id: f.sheet.id, name: f.sheet.name || '(이름 없음)', note: leftText(leftOn(f)) }))]}
          value={only}
          onPick={setFloorId}
        />
      )}
      <div>
      {sections.length === 0 && (only || !docsShown) && <p class="empty">{onlyUntagged ? `${only ? '이 층에는 ' : ''}항목을 더 붙일 사진이 없어요.` : '아직 올라온 사진이 없어요. 휴대폰에서 찍으면 여기에 보여요.'}</p>}
      {sections.map(({ sheet, groups }) => (
        <section key={sheet.id}>
          <h2 class={only ? 'dash-wide-only' : ''}>{sheet.name}</h2>
          <div class="dash-pins">
          {groups.map((g) => {
            const { pin, audios: auds } = g;
            const text = recordText(pin);
            // 휴지통에 간 사진도 번호를 차지한다(지워도 뒤 사진 번호가 받을 이름과 같게)
            const nth = (id: string) => Number(names.get(id)?.name.match(/_(\d+)\.[^.]*$/)?.[1] ?? 0);
            const priorOn = !!pin.prior?.tags.length && view.photos.some((p) => p.pinId === pin.id && pin.prior!.tags.some((t) => p.tags.includes(t)));
            // 「층 정보 없는 사진」 칸은 층 id 를 바꿔 보여 주므로, 휴대폰 층 사진 묶음인지는 서버의 원래 기록으로 본다
            // (바뀐 것으로 보면 묶음째 숨겨 그 뒤 휴대폰이 올린 사진까지 안 보인다 — 2026-12-18 재검토)
            const rawPin = view.pins.find((p) => p.id === pin.id) ?? pin;
            const floorGroup = isPhoneFloorPin(rawPin);
            return (
              <div class="dash-pin" key={pin.id} data-testid="dash-pin">
                <div class="dash-pin-head">
                  <h3>{g.title}</h3>
                  <span class="link-row">
                    {shownOf(g).length > 1 && (
                      <button class="link" type="button" onClick={(e) => (toggle(...shownOf(g).map((p) => p.id)), keepFirst(e.currentTarget))}>
                        {shownOf(g).every((p) => selected.has(p.id)) ? '여기만 취소' : '모두 고르기'}
                      </button>
                    )}
                  </span>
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
                  {shownOf(g).map((p) => {
                    const f = thumbFile(p);
                    const src = f ? urls.get(ukey(f.kind, f.id)) : null;
                    const sel = selected.has(p.id);
                    return (
                      <div class="dash-photo" key={p.id} data-testid="dash-photo">
                        <button class="thumb" type="button" aria-pressed={sel} aria-label={`${g.placed ? `${g.label}번` : g.title} 사진 ${nth(p.id)} ${sel ? '고름' : '고르기'}`} onClick={(e) => (toggle(p.id), keepSeen(e.currentTarget))}>
                          <Thumb src={src} uploaded={p.uploaded} />
                          <span class="n num">{nth(p.id)}</span>
                          {sel && <span class="dash-check">고름</span>}
                        </button>
                        <div class="link-row">
                          <button class="link" type="button" disabled={!p.uploaded} onClick={() => setViewing({ kind: 'photo', id: p.id, name: names.get(p.id)?.name ?? '', title: titles.get(p.id) })}>
                            크게 보기
                          </button>
                        </div>
                        {p.tags.length === 0 && <p class="dash-no-tag">항목 없음</p>}
                        {p.tags.length > 0 && (
                          <div class="dash-tags">
                            {p.tags.map((t) => (
                              <button key={t} class="dash-tag" type="button" title="눌러서 이 항목 빼기" onClick={() => removeTag(p.id, t)}>
                                {t}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {/* 제안은 사진을 본 다음에 — 위에 있으면 보기도 전에 고르게 되고, 옆 핀과 사진 줄이 어긋난다(2026-12-31) */}
                <SuggestTags pid={pid} pin={pin} floorName={sheet.name} photos={g.photos} onChanged={props.onChanged} />
                {/* 기록째 지우기는 그 기록 사진을 모두 골랐을 때(또는 사진이 없을 때)만, 다른 단추와 떨어진 맨 아래에(2026-12-31) */}
                {!floorGroup && g.photos.every((p) => selected.has(p.id)) && (
                  <button
                    class="link danger dash-pin-del"
                    type="button"
                    onClick={async () => {
                      if (await trashPin(pid, rawPin, g.photos)) props.onChanged();
                    }}
                  >
                    {g.placed ? g.title.split(' · ')[0] : '이 기록'}
                    {' 지우기'}{g.photos.length > 0 && ` (사진 ${g.photos.length}장도 함께)`}
                  </button>
                )}
              </div>
            );
          })}
          </div>
        </section>
      ))}
      {nextLeft && (
        <button class="btn btn-secondary dash-next-floor" type="button" data-testid="next-floor" onClick={() => (setFloorId(nextLeft.sheet.id), window.scrollTo(0, 0))}>
          다음: {nextLeft.sheet.name} <span class="num">({leftOn(nextLeft)}장 남음)</span>
        </button>
      )}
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
      </div>
      </div>
      {selected.size > 0 && (
        <>
        <div class="dash-bar-space" />
        <div class="bottombar dash-bar one-row">
          <div class="inner">
            <span class="hint num">
              사진 {selected.size}장 골랐어요{hidden > 0 && ` (안 보이는 ${hidden}장 포함)`}
            </span>
            <button class="link" type="button" onClick={() => setSelected(new Set())}>
              모두 취소
            </button>
            {/* 지우기는 큰 단추에서 떨어진 글자 단추로. 휴대폰에서는 윗줄 오른쪽 끝이 늘 「모두 취소」, 지우기는 아랫줄 왼쪽(2026-12-31 채점) */}
            {pickedPhotos.length > 0 && (
              <button class="link danger" type="button" data-testid="trash-selected" onClick={trashPicked}>
                사진 {pickedPhotos.length}장 지우기
              </button>
            )}
            <button class="btn btn-primary" type="button" onClick={() => setPicking(true)}>
              항목 붙이기
            </button>
          </div>
        </div>
        </>
      )}
      {picking && (
        <TagPicker
          pid={pid}
          view={view}
          urls={urls}
          ids={[...selected]}
          hidden={hidden}
          onDone={() => {
            setSelected(new Set());
            return props.onChanged();
          }}
          onChanged={props.onChanged}
          onClose={() => setPicking(false)}
        />
      )}
      {viewing && (
        <BigPhoto
          pid={pid}
          at={viewing}
          list={strip}
          onAt={setViewing}
          onTrash={
            viewing.kind === 'photo'
              ? async (x) => {
                  const photo = view.photos.find((p) => p.id === x.id);
                  if (!photo || !(await trashPhoto(pid, photo, '이'))) return;
                  setViewing(afterTrash(strip, x.id));
                  props.onChanged();
                }
              : undefined
          }
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

// ── P3 세움터 순서로 받기 ─────────────────────────────────
const orderDoneKey = (pid: string) => `order-done:${pid}`;
function loadOrderDone(pid: string): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(orderDoneKey(pid)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveOrderDone(pid: string, keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(orderDoneKey(pid), JSON.stringify([...keys]));
  } catch {
    /* 못 적어도 복사와 받기는 된다 */
  }
}

function OrderTab(props: { pid: string; view: ProjectView; urls: UrlMap; onTag(): void }) {
  const { pid, view, urls } = props;
  const groups = useMemo(() => groupBySeumteo(orderEntries(view)), [view]);
  /** 어디서 찍은 사진인지(「1층 · 핀 1」) — 설명에는 층이 안 들어가 같은 이름의 자리를 가릴 수 없다. 복사하는 글에는 넣지 않는다 */
  const fromOf = useMemo(() => new Map(officeFloors(view).flatMap((f) => f.groups.flatMap((g) => g.photos.map((p) => [p.id, `${f.sheet.name} · ${g.title.split(' · ')[0]}`] as const)))), [view]);
  /** 이미 복사한 설명·받은 항목 — 세움터를 오가다 돌아와도 어디까지 했는지 보이게 이 PC에 적어 둔다 */
  const [done, setDone] = useState<ReadonlySet<string>>(() => loadOrderDone(pid));
  const mark = (key: string) =>
    setDone((s) => {
      // 창을 두 개 열어 두고 해도 서로 덮지 않게 적어 둔 것과 합친다
      const n = new Set([...loadOrderDone(pid), ...s, key]);
      saveOrderDone(pid, n);
      return n;
    });
  // 설명이나 사진이 바뀌면 다시 해야 하므로 그것까지 넣어 적는다
  const copyKey = (code: string, x: OrderEntry) => `${code} ${x.id} ${x.caption}`;
  const gotKey = (code: string, entries: readonly OrderEntry[]) => `받음 ${code} ${entries.map((x) => `${x.id} ${x.caption}`).join('|')}`;
  const left = view.photos.filter((p) => p.tags.length === 0).length;

  const download = async (code: string, entries: OrderEntry[]) => {
    const ready = entries.map((x, i) => ({ x, name: seumteoFileName(code, x.caption, i + 1, x.ext) })).filter((r) => r.x.uploaded);
    // 사진은 한 장씩 따로 받아진다 — 브라우저가 묻는 것은 두 장째부터라, 그때만 알린다
    if (ready.length > 1) toast('「여러 파일 다운로드」를 물으면 「허용」을 눌러 주세요.');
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
    if (!skipped) mark(gotKey(code, entries));
    toast(skipped ? `사진 ${res}장을 받았어요. 아직 안 올라온 사진 ${skipped}장은 빠졌어요.` : `사진 ${res}장을 받았어요.`, skipped > 0);
  };

  const doneLine = (g: (typeof groups)[number]) => {
    const n = g.photos.filter((x) => done.has(copyKey(g.item.code, x))).length;
    return n && (n === g.photos.length ? `✓ 설명 ${n}장 모두 복사함` : `설명 ${g.photos.length}장 중 ${n}장 복사함`);
  };
  const gotAll = (g: (typeof groups)[number]) => done.has(gotKey(g.item.code, g.photos));
  /** 사진도 받고 설명도 모두 복사한 항목 */
  const finished = (g: (typeof groups)[number]) => gotAll(g) && g.photos.every((x) => done.has(copyKey(g.item.code, x)));
  const ends = groups.filter(finished).length;

  if (groups.length === 0)
    return (
      <div class="empty">
        <p style="margin:0 0 16px">아직 항목을 붙인 사진이 없어요. 항목을 붙이면 여기에 세움터 순서로 모여요.</p>
        <button class="btn btn-primary" type="button" onClick={props.onTag}>
          사진에 항목 붙이기
        </button>
      </div>
    );
  return (
    <>
      <p class="lead" style="margin-top:12px">
        설명은 복사해 세움터에 붙이고, 사진은 항목마다 받으세요. 한 것에는 ✓ 표시가 이 {isTouchOnly() ? '휴대폰' : 'PC'}에 남아요.
      </p>
      {left > 0 && (
        <div class="dash-group dash-left" data-testid="order-left">
          <p>
            사진 {view.photos.length}장 가운데 <strong class="num">{left}장</strong>은 항목이 없어 여기에 빠져 있어요.
          </p>
          <button class="btn btn-primary" type="button" onClick={props.onTag}>
            항목 붙이러 가기
          </button>
        </div>
      )}
      {/* 하다가 세움터에 다녀와도 어디까지 했는지 맨 위에서 보이게. 적는 곳은 이 브라우저뿐이다 */}
      <p class="dash-order-sum num" data-testid="order-sum">
        항목 {groups.length}개 중 <strong>{ends}개 끝냄</strong>
      </p>
      {groups.map((g) => (
        <section key={g.item.code} data-testid="order-item">
          <div class="dash-item-head">
            <h2>
              {finished(g) && <span class="dash-end">✓ 끝냄</span>}
              {g.item.code} {g.item.name} <span class="cap num">사진 {g.photos.length}장</span>
            </h2>
            <button class={`btn btn-secondary${gotAll(g) ? ' did' : ''}`} type="button" title={gotAll(g) ? '누르면 다시 받아요' : undefined} onClick={() => download(g.item.code, g.photos)}>
              {gotAll(g) ? '✓ 사진 받음' : '사진 받기'}
            </button>
          </div>
          {!!doneLine(g) && (
            <p class="dash-order-done num" data-testid="order-done">
              {doneLine(g)}
            </p>
          )}
          <ol class="dash-order">
            {g.photos.map((x, i) => {
              const src = x.thumb ? urls.get(ukey(x.thumb.kind, x.thumb.id)) : null;
              return (
                <li key={x.id} data-testid={x.kind === 'page' ? 'order-page' : 'order-photo'}>
                  {src ? <img src={src} alt="" loading="lazy" /> : <span class="noimg cap">{x.uploaded ? '' : '아직 안 올라옴'}</span>}
                  <div style="min-width:0">
                    {fromOf.has(x.id) && !x.caption.startsWith(fromOf.get(x.id)!.replace(' · ', ' ')) && <p class="dash-from">{fromOf.get(x.id)}</p>}
                    <p class="dash-caption">{x.caption}</p>
                    <p class="dash-file">{seumteoFileName(g.item.code, x.caption, i + 1, x.ext)}</p>
                  </div>
                  <button class={`btn btn-secondary btn-sm${done.has(copyKey(g.item.code, x)) ? ' did' : ''}`} type="button" title={done.has(copyKey(g.item.code, x)) ? '누르면 다시 복사해요' : undefined} onClick={async () => (await copyText(x.caption)) && mark(copyKey(g.item.code, x))}>
                    {done.has(copyKey(g.item.code, x)) ? '✓ 복사함' : '설명 복사'}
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
