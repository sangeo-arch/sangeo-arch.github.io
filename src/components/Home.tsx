/**
 * 처음 화면 = 찾기 + 집 목록(2026-12-21 사장님 「세팅되어 있는 점검 집 리스트가 바로 나오면」「집 등록은 대시보드에서만」).
 * 들어가 있으면 서버(사무실 화면)에 등록된 집이 모두 나오고, 누르면 도면을 받아 바로 현장 화면이 열린다.
 * 자주 안 쓰는 것(점검 파일 열기·지우기·저장 공간)은 「그 밖의 기능」에. 「새 점검 만들기」는 서버가 없는 빌드(build: none, npm run dev)에만 있다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { inAppBrowserName, isIos, isPersisted, isStandalone, requestPersistentStorage, storageEstimate } from '../lib/browser';
import { createProject, deleteProject, listProjects, onDbChange, summarizeProject, type ProjectSummary } from '../lib/db';
import { formatBytes, formatDate, formatDateTime, todayIso } from '../lib/naming';
import { keepNumber, listPath, shortAddress } from '../lib/classify';
import { importProjectPackage } from '../lib/pkg';
import { isLoggedIn, onAuthChange } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import { forgetProject } from '../lib/sync/localdb';
import { forgetPriorDocs } from '../lib/sync/priorDocs';
import { deleteFromPhoneOnly, kick, onSyncChange, projectSyncSummary, summaryLine, type SyncSummary } from '../lib/sync/uploader';
import type { Project } from '../lib/types';
import { go, useRoute } from '../hooks';
import { findSimilar } from '../lib/similarProject';
import { serverProjects } from '../lib/sync/pull';
import { AuthError } from '../lib/sync/http';
import { joinHouses, resumeFirst, searchHouses } from '../lib/houses';
import type { ProjectListItem } from '../shared/sync-model';
import { pullAndOpen } from './ServerPull';
import { BottomSheet, Logo, SwitchButton, TopNav, UpdateBar, confirmDialog, isTouchOnly, runBusy, toast } from './ui';

interface Row {
  project: Project;
  summary: ProjectSummary;
  /** 서버에 올라간 수(서버 설정이 있을 때만) */
  sync: SyncSummary | null;
}

/** 서버의 집 목록. wait = 아직 답을 기다림, offline = 못 물어봄(마지막으로 본 목록을 보인다) */
interface ServerList {
  state: 'wait' | 'ok' | 'offline';
  list: ProjectListItem[];
}
/** 앱이 열려 있는 동안만 기억(현장 화면에서 돌아올 때 목록이 바로 나오게). 휴대폰에 저장하지 않는다 — 고객 집 목록이 남지 않게 */
let remembered: ProjectListItem[] | null = null;
/** 서버 답을 이만큼 기다린 뒤에는 휴대폰에 있는 집부터 보인다 */
const WAIT_SERVER_MS = 4000;

/** 목록이 바뀐 뒤 이만큼은 누름을 받지 않는다(줄이 밀려 다른 집이 열리지 않게) */
const SETTLE_MS = 500;

function useServerList(on: boolean): ServerList & { asking: boolean; ask(): void } {
  const [s, setS] = useState<ServerList>(() => (remembered ? { state: 'ok', list: remembered } : { state: 'wait', list: [] }));
  const [asking, setAsking] = useState(false);
  const busy = useRef(false);
  const ask = async () => {
    if (busy.current) return;
    busy.current = true;
    setAsking(true);
    try {
      const list = await serverProjects();
      // 묻는 사이에 로그아웃했으면 기억하지 않는다
      if (!isLoggedIn()) return;
      remembered = list;
      setS({ state: 'ok', list });
    } catch (e) {
      if (!(e instanceof AuthError)) console.warn('집 목록', e);
      setS({ state: 'offline', list: remembered ?? [] });
    } finally {
      busy.current = false;
      setAsking(false);
    }
  };
  useEffect(() => {
    if (!on) {
      remembered = null;
      setS({ state: 'wait', list: [] });
      return;
    }
    void ask();
    // 답이 늦으면 휴대폰에 있는 집부터(늦게 온 답은 그때 더한다)
    const timer = setTimeout(() => setS((c) => (c.state === 'wait' ? { ...c, state: 'offline' } : c)), WAIT_SERVER_MS);
    const again = () => void (document.visibilityState === 'visible' && ask());
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
    };
  }, [on]);
  return { ...s, asking, ask: () => void ask() };
}

export function Home(props: { updateReady: boolean; onUpdate(): void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [creating, setCreating] = useState(false);
  // 현장 화면 메뉴 「이 점검 지우기」 → #/?del=<점검 id>
  const delId = useRoute().params.get('del');
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  // 저장 공간 보존(브라우저가 공간이 모자라도 지우지 않음) 결과 — 알 수 없으면 null
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [loggedIn, setLoggedIn] = useState(isLoggedIn);
  const syncOn = !!SYNC && loggedIn;
  const server = useServerList(syncOn);
  const [q, setQ] = useState('');
  const [more, setMore] = useState(!!delId);
  useEffect(() => {
    if (delId) setMore(true);
  }, [delId]);
  // 오늘 찍던 집이 맨 위(「이어 찍기」)
  const houses = useMemo(() => resumeFirst(joinHouses(rows ?? [], syncOn ? server.list : []), (h) => !!h.local?.summary.lastFloor), [rows, server.list, syncOn]);
  const shown = searchHouses(houses, q);
  const today = todayIso();
  /** 오늘 갈 집이 하나뿐이면 그 집의 「받기」만 채운다(한 화면에 주 단추 하나) */
  const oneToday = houses.filter((h) => h.date === today).length === 1;
  /** 아직 도면을 안 받은 집이 보이면, 안내는 목록 바로 위 한 줄로 모은다 */
  const toGet = syncOn && shown.some((h) => !h.local);
  const lead = syncOn ? `${toGet ? '' : '점검할 집을 누르세요. '}${rows?.some((r) => r.sync && !r.sync.allUp && hasRecord(r.summary)) ? '찍은 사진은 와이파이에 연결되면 저절로 올라가요.' : ''}` : SYNC ? `아래 「들어가기」를 누르면 점검할 집이 나와요. 들어가면 찍은 사진이 사무실로 저절로 올라가요.` : '층마다 사진을 찍고, 중요한 곳은 도면에 핀을 찍어요. 기록은 이 기기 안에만 저장돼요.';
  const waiting = rows === null || (syncOn && server.state === 'wait');
  // 늦게 온 서버 답이 위에 줄을 끼워 넣는 순간 누르면 다른 집이 열려 사진이 엉뚱한 건물로 간다 → 줄이 바뀐 직후의 누름은 받지 않는다
  const order = waiting ? '' : houses.map((h) => h.id).join();
  const settled = useRef({ order: '', at: 0 });
  if (settled.current.order !== order) settled.current = { order, at: settled.current.order ? performance.now() + SETTLE_MS : 0 };
  const open = (id: string, here: boolean) => {
    if (performance.now() < settled.current.at) return;
    if (here) go(`/p/${id}`);
    else void pullAndOpen(id);
  };

  const load = async () => {
    const ps = await listProjects();
    setRows(await Promise.all(ps.map(async (project) => ({ project, summary: await summarizeProject(project.id), sync: SYNC ? await projectSyncSummary(project.id) : null }))));
    setUsage(await storageEstimate());
    setPersisted(await isPersisted());
  };
  useEffect(() => {
    load();
    const offs = [onDbChange(() => load()), onSyncChange(() => load()), onAuthChange((v) => setLoggedIn(v))];
    setLoggedIn(isLoggedIn()); // 듣기 시작하기 전에 로그인이 끝났을 수 있다
    return () => offs.forEach((off) => off());
  }, []);

  // 집 등록은 사무실 PC 에서만 → 휴대폰에서 점검 파일로 없는 집이 새로 생기지 않게(있는 집에 합치기는 그대로)
  const newOnPhone = (id: string) =>
    !SYNC || !isTouchOnly() || server.list.some((p) => p.id === id)
      ? null
      : server.state === 'ok'
        ? '사무실에 등록되지 않은 집이에요. 이 파일은 사무실 PC에서 열어 주세요.'
        : '사무실에 등록된 집인지 확인하지 못했어요. 로그인하고 인터넷이 될 때 다시 열어 주세요.';
  const onImport = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await requestPersistentStorage();
    const res = await runBusy('점검 파일 여는 중', (progress) => importProjectPackage(file, (d, t) => progress('점검 파일 여는 중', d, t), newOnPhone));
    if (!res) return;
    const parts = [`핀 ${res.added.pins}개`, ...(res.added.panos ? [`360 자리 ${res.added.panos}곳`] : []), `사진 ${res.added.photos}장`, `녹음 ${res.added.audios}개`];
    const head = res.merged ? `「${res.projectName}」 점검에 합쳤어요 — 새 ${parts.join(', ')}` : `「${res.projectName}」 점검을 열었어요 — ${parts.join(', ')}`;
    const renum = res.renumbered ? `. 다른 기기와 번호가 겹친 핀 ${res.renumbered}개는 그 층 맨 뒤 번호로 옮겼어요` : '';
    const miss = res.missingInPackage ? `. 보낸 휴대폰에서 읽지 못해 빠진 파일이 ${res.missingInPackage}개 있어요` : '';
    toast(head + renum + miss, !!res.missingInPackage);
    go(`/p/${res.projectId}/office`);
  };

  const ios = isIos() && !isStandalone();
  const inApp = inAppBrowserName();
  // 서버에 들어가 있으면 「PC로 보낼 파일」 대신 올라간 수가 알려 준다
  const pending = syncOn ? [] : (rows?.filter((r) => r.summary.pins + r.summary.panos + r.summary.photos > 0 && r.project.updatedAt > (r.project.lastExportedAt ?? 0)) ?? []);

  return (
    <div class="page">
      <header class="topbar topbar-nav" style="padding-left:0;padding-right:0">
        <Logo />
        {syncOn && (
          <TopNav>
            <SwitchButton to="office" onClick={() => go(listPath())} />
          </TopNav>
        )}
      </header>
      {props.updateReady && <UpdateBar onUpdate={props.onUpdate} />}
      <h1 style={lead ? undefined : 'margin-bottom:16px'}>현장 점검 기록</h1>
      {lead && <p class="lead">{lead}</p>}
      {inApp ? (
        <p class="notice" style="margin-bottom:16px">
          지금은 {inApp} 안의 브라우저예요. 여기서 남긴 기록은 크롬·사파리에서 보이지 않고 지워질 수 있어요. 오른쪽 위(또는 아래) 메뉴에서 「다른 브라우저로 열기」를 눌러 주세요.
        </p>
      ) : (
        ios && (
          <p class="notice" style="margin-bottom:16px">
            아이폰은 사파리 아래 공유 단추 → 「홈 화면에 추가」로 설치해서 써 주세요. 그래야 기록이 지워지지 않아요.
          </p>
        )
      )}
      {pending.length > 0 && (
        <div class="box" style="margin-bottom:16px">
          <p>
            <strong>PC로 보낼 파일을 아직 만들지 않은 점검이 {pending.length}건 있어요.</strong> 앱에서 찍은 사진은 갤러리에 따로 저장되지 않으니, 현장이 끝나면
            꼭 「PC로 보내기」를 해 주세요.
          </p>
        </div>
      )}
      {(syncOn || houses.length > 0) && (
        <div class="home-search">
          <input class="input" type="search" aria-label="건물 이름·주소로 찾기" value={q} placeholder="건물 이름·주소로 찾기" onInput={(e) => setQ(e.currentTarget.value)} />
        </div>
      )}
      {syncOn && server.state === 'offline' && (
        <div class="notice home-offline" role="status">
          <span>{server.list.length ? '인터넷이 안 돼요. 마지막으로 본 목록이에요.' : '아직 집 목록을 다 불러오지 못했어요. 이 휴대폰에 받아 둔 집만 보여요.'}</span>
          <button class="link" type="button" disabled={server.asking} onClick={server.ask}>
            {server.asking ? '불러오는 중…' : '다시 불러오기'}
          </button>
        </div>
      )}
      {waiting ? (
        <p class="empty">집 목록 불러오는 중…</p>
      ) : shown.length === 0 && !houses.length && !syncOn && SYNC ? null : shown.length === 0 ? (
        <p class="empty">
          {houses.length
            ? syncOn && server.state !== 'ok'
              ? `지금 보이는 목록에는 「${q.trim()}」 집이 없어요. 인터넷이 되는 곳에서 「다시 불러오기」를 눌러 주세요.`
              : `「${q.trim()}」 집이 없어요. 이름이나 주소를 한두 글자만 적어 보세요.${syncOn ? ' 없는 집은 사무실 PC에서 등록해요.' : ''}`
            : syncOn
              ? server.state === 'ok'
                ? '아직 등록한 집이 없어요. 집은 사무실 PC에서 등록해요.'
                : '이 휴대폰에 받아 둔 집이 없어요. 인터넷이 되는 곳에서 「다시 불러오기」를 눌러 주세요. 급하면 휴대폰 카메라로 먼저 찍어 두세요. 나중에 사무실 화면의 「휴대폰 사진 넣기」로 넣을 수 있어요.'
              : '아직 점검이 없어요. 「새 점검 만들기」로 시작하세요.'}
        </p>
      ) : (
        <>
        {toGet && <p class="home-first">점검할 집을 누르세요. 처음에는 인터넷이 되는 곳에서 눌러 도면을 받아 두세요.</p>}
        <ul class="list">
          {shown.map(({ id, name, date, address, local }) => {
            const { project, summary, sync } = local ?? {};
            const has = !!summary && hasRecord(summary);
            const unsent = !syncOn && has && project!.updatedAt > (project!.lastExportedAt ?? 0);
            return (
              <li key={id} data-testid="project-row">
                <button class="row-btn" type="button" onClick={() => open(id, !!local)}>
                  <span class="main">
                    <span class="name">{name}</span>
                    <span class="sub num">
                      {!summary?.lastFloor && date === today && <strong class="today">오늘</strong>}
                      {!summary?.lastFloor && date === today && address ? ' · ' : ''}
                      {[!summary?.lastFloor && date !== today && formatDate(date), keepNumber(shortAddress(address))].filter(Boolean).join(' · ') || (date !== today || summary?.lastFloor ? formatDate(date) : '')}
                    </span>
                    {has && (
                      <span class="sub num">
                        핀 {summary!.pins}{summary!.panos ? ` · 360 자리 ${summary!.panos}` : ''} · 사진 {summary!.photos}장
                        {syncOn && sync?.allUp && (
                          <>
                            {' · '}
                            <span data-testid="sync-line">{summaryLine(sync)}</span>
                          </>
                        )}
                      </span>
                    )}
                    {syncOn && sync ? (
                      // 받기만 한 집에 「사진 0장 중 0장 올라감」은 무슨 말인지 알 수 없었다(2026-12-31)
                      !has && !sync.filesLeft ? (
                        <span class="sub" data-testid="sync-line">
                          이 휴대폰에는 아직 사진이 없어요
                        </span>
                      ) : !(has && sync.allUp) && (
                        <span class={sync.allUp ? 'sub' : 'status'} data-testid="sync-line">
                          {summaryLine(sync)}
                        </span>
                      )
                    ) : unsent ? (
                      <span class="status">{SYNC ? '「들어가기」를 누르면 사진이 올라가요' : 'PC로 보낼 파일을 아직 안 만든 기록 있음'}</span>
                    ) : project?.lastExportedAt ? (
                      <span class="sub">PC로 보낼 파일 만든 때 {formatDateTime(project.lastExportedAt)}</span>
                    ) : null}
                  </span>
                  <span class={`go${local ? '' : ' get'}${!local && date === today && oneToday ? ' now' : ''}`}>
                    {!local ? '받기' : summary?.lastFloor ? '이어 찍기' : '열기'} ›{summary?.lastFloor && <span class="go-floor">{summary.lastFloor}부터</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        </>
      )}
      <button class="link home-more" type="button" aria-expanded={more} onClick={() => setMore(!more)}>
        그 밖의 기능 {more ? '▴' : '▾'}
      </button>
      {more && (
        <div data-testid="home-more">
          {rows && rows.length > 0 && <ManageList rows={rows} only={delId} syncOn={syncOn} />}
          <button class="btn btn-secondary btn-sm" style="margin-top:16px" type="button" onClick={() => fileRef.current?.click()}>
            점검 파일 열기
          </button>
          <p class="field-note">「PC로 보내기」로 만든 파일을 열어 이 기기에서 기록을 보고 내려받게 해요.</p>
          {usage && rows && rows.length > 0 && usage.usage > 0 && (
            <p class="cap" style="margin-top:16px">
              이 기기에 저장된 기록 {formatBytes(usage.usage)}
              {usage.quota ? ` (쓸 수 있는 공간 약 ${formatBytes(usage.quota)})` : ''}
            </p>
          )}
          {persisted && rows && rows.length > 0 && <p class="cap">휴대폰 공간이 모자라도 이 앱의 기록은 저절로 지워지지 않아요.</p>}
        </div>
      )}
      <input ref={fileRef} type="file" accept=".zip,application/zip,application/x-zip-compressed" hidden onChange={onImport} data-testid="import-input" />
      {rows && rows.length > 0 && persisted === false && (
        <p class="notice" style="margin-top:12px">
          휴대폰 공간이 모자라면 기록이 지워질 수 있어요. 크롬 메뉴(⋮) → 「홈 화면에 추가」로 설치해 쓰면 막는 데 도움이 돼요. 그 전까지는 현장이 끝나면{' '}
          {syncOn ? '와이파이에서 「모두 올라갔어요」가 뜨는지 봐 주세요.' : '바로 PC로 보내 주세요.'}
        </p>
      )}

      {!syncOn && (
        <div class="bottombar">
          <div class="inner">
            {SYNC ? (
              <button class="btn btn-primary" type="button" onClick={() => go('/login')}>
                들어가기
              </button>
            ) : (
              <button class="btn btn-primary" type="button" onClick={() => setCreating(true)}>
                새 점검 만들기
              </button>
            )}
          </div>
        </div>
      )}
      {creating && <CreateSheet onClose={() => setCreating(false)} />}
    </div>
  );
}

/** 이 휴대폰에 남긴 기록(핀·360 자리·사진)이 하나라도 있는지 */
const hasRecord = (s: Row['summary']) => s.pins + s.panos + s.photos > 0;
/** 받기만 하고 아직 적은 것이 없는 집에 「메모·위치가 아직 안 올라감」이라 하지 않게 */
const syncText = (s: Row['summary'], sync: SyncSummary) => (!hasRecord(s) && !sync.filesLeft ? '이 휴대폰에는 아직 사진이 없어요' : summaryLine(sync));

/** 확인 창을 보는 사이 기록이 바뀌어 지우지 않았을 때 */
const CHANGED_WHILE_ASKING = '확인하는 사이 새 기록이 저장돼서 지우지 않았어요. 숫자를 다시 보고 지워 주세요.';

/**
 * 점검 지우기(이 기기에서). only = 현장 화면 메뉴 「이 점검 지우기」로 온 점검 하나만.
 * 서버를 쓰면: 모두 올라간 점검은 서버에 다시 확인하는 「이 휴대폰에서만 지우기」, 덜 올라간 점검은
 * 「무엇이 사라지는지」를 숫자로 보여 주고 따로 체크해야 지운다(2026-12-09 검토: 안 올라간 사진을 그냥 지우는 길 막기).
 */
function ManageList({ rows, only, syncOn }: { rows: Row[]; only: string | null; syncOn: boolean }) {
  const [open, setOpen] = useState(!!only);
  useEffect(() => {
    if (only) setOpen(true);
  }, [only]);
  if (!open)
    return (
      <button class="btn btn-secondary btn-sm" style="margin-top:16px" type="button" onClick={() => setOpen(true)}>
        점검 지우기
      </button>
    );
  const shown = only && rows.some((r) => r.project.id === only) ? rows.filter((r) => r.project.id === only) : rows;
  return (
    <div style="margin-top:16px" id="manage">
      <h2>이 기기에서 지우기</h2>
      <p class="small muted">
        {syncOn ? '서버에 모두 올라간 점검은 「이 휴대폰에서만 지우기」로 안전하게 지워요(서버·사무실 PC에는 그대로 남아요).' : 'PC로 보낸 뒤 휴대폰 공간을 비울 때 써요. 지우면 되돌릴 수 없어요.'}
      </p>
      <ul class="list">
        {shown.map(({ project, summary, sync }) => (
          <li key={project.id} style="display:flex;align-items:center;gap:12px;padding:8px 0;flex-wrap:wrap">
            <span style="flex:1;min-width:160px">
              {project.name} <span class="cap">{formatDate(project.date)}</span>
              {syncOn && !sync?.allUp && (
                <span class="status" style="display:block">
                  {sync ? syncText(summary, sync) : '서버에 올라갔는지 확인하는 중'}
                </span>
              )}
            </span>
            {syncOn && sync?.allUp ? (
              <button
                class="btn btn-secondary btn-sm"
                type="button"
                onClick={async () => {
                  await phoneOnlyDelete(project, sync);
                  if (only) go('/');
                }}
              >
                이 휴대폰에서만 지우기
              </button>
            ) : syncOn ? (
              <button
                class="btn btn-danger btn-sm"
                type="button"
                onClick={async () => {
                  const left = sync ? sync.photos - sync.photosUp : summary.photos;
                  const ok = await confirmDialog({
                    title: `「${project.name}」은 아직 서버에 다 올라가지 않았어요`,
                    message: `${sync ? syncText(summary, sync) : '서버에 올라갔는지 아직 몰라요'}. 지금 지우면 안 올라간 사진${left ? ` ${left}장` : ''}과 기록은 어디에도 남지 않아요. 와이파이에 연결해 「모두 올라갔어요」가 뜬 뒤에 지우는 것이 안전해요.`,
                    requireCheck: `안 올라간 사진·기록이 사라져도 괜찮아요(되돌릴 수 없어요).`,
                    confirmLabel: '그래도 지우기',
                    danger: true,
                  });
                  if (!ok) return;
                  // 확인 창을 보는 사이 새로 저장된 사진·기록이 있으면 지우지 않는다(본 숫자와 지우는 것이 같게)
                  if (!(await deleteProject(project.id, { ifUpdatedAt: project.updatedAt }))) return toast(CHANGED_WHILE_ASKING, true);
                  await forgetProject(project.id);
                  await forgetPriorDocs(project.id);
                  toast('지웠어요');
                  if (only) go('/');
                }}
              >
                지우기
              </button>
            ) : (
              <button
                class="btn btn-danger btn-sm"
                type="button"
                onClick={async () => {
                  const changed = project.updatedAt > (project.lastExportedAt ?? 0);
                  const lastFile = project.lastExportedAt ? `마지막으로 파일을 만든 때: ${formatDateTime(project.lastExportedAt)}.` : '아직 PC로 보낼 파일을 만든 적이 없어요.';
                  const ok = await confirmDialog({
                    title: `「${project.name}」 점검을 이 기기에서 지울까요?`,
                    message: `${changed && summary.pins + summary.panos + summary.photos > 0 ? '파일로 만든 뒤 바뀐 기록이 있어요! ' : ''}${lastFile} 사진 ${summary.photos}장·녹음 ${summary.audios}개를 포함한 기록이 모두 지워지고 되돌릴 수 없어요.`,
                    requireCheck: `PC에서 이 점검 파일을 열어 사진 ${summary.photos}장이 모두 있는 것을 확인했어요.`,
                    confirmLabel: '이 기기에서 지우기',
                    danger: true,
                  });
                  if (ok) {
                    if (!(await deleteProject(project.id, { ifUpdatedAt: project.updatedAt }))) return toast(CHANGED_WHILE_ASKING, true);
                    await forgetProject(project.id);
                    await forgetPriorDocs(project.id);
                    toast('지웠어요');
                    if (only) go('/');
                  }
                }}
              >
                지우기
              </button>
            )}
          </li>
        ))}
      </ul>
      <button
        class="link"
        type="button"
        onClick={() => {
          setOpen(false);
          if (only) go('/');
        }}
      >
        접기
      </button>
    </div>
  );
}

/** H4: 서버에 다시 물어 빠진 파일이 0 일 때만 이 휴대폰에서 지운다(서버 자료는 그대로) */
async function phoneOnlyDelete(project: Project, sync: SyncSummary): Promise<void> {
  const ok = await confirmDialog({
    title: `「${project.name}」 점검을 이 휴대폰에서만 지울까요?`,
    message: `서버에 사진 ${sync.photos}장이 모두 있는지 다시 확인한 뒤 이 휴대폰에서만 지워요. 서버 자료는 그대로 남고, 사무실 PC에서 계속 볼 수 있어요.`,
    confirmLabel: '이 휴대폰에서만 지우기',
  });
  if (!ok) return;
  const r = await runBusy('서버에 확인하는 중', () => deleteFromPhoneOnly(project.id));
  if (!r) return;
  if (r.deleted) toast('이 휴대폰에서 지웠어요. 서버에는 그대로 있어요.');
  else if (r.reason === 'missing') {
    toast(`서버에 빠진 파일이 ${r.count}개 있어 지우지 않았어요. 그것부터 올릴게요. 「모두 올라갔어요」가 다시 뜨면 눌러 주세요.`, true);
    kick(true);
  } else if (r.reason === 'offline') toast('서버에 확인하지 못해 지우지 않았어요. 인터넷 연결을 확인하고 다시 눌러 주세요.', true);
  else if (r.reason === 'logged-out') toast('로그인이 풀려 지우지 않았어요. 「들어가기」를 눌러 다시 들어가 주세요.', true);
  else toast('아직 올라가지 않은 기록이 있어 지우지 않았어요.', true);
}

/** named = 이름까지 비슷함(아니면 점검일만 같음) */
type Found = Pick<Project, 'id' | 'name' | 'date'> & { named: boolean };

/** 서버가 없는 빌드에서만 쓴다(있으면 집 등록은 사무실 화면 — DashRegister) */
function CreateSheet(props: { onClose(): void }) {
  const [name, setName] = useState('');
  const [date, setDate] = useState(todayIso());
  const [error, setError] = useState('');
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('건물 이름을 적어 주세요.');
      return;
    }
    requestPersistentStorage();
    if (busy.current) return;
    busy.current = true;
    try {
      const found = findSimilar(await listProjects(), name, date || todayIso());
      if (found.length) {
        setSimilar(found);
        return;
      }
      await create();
    } finally {
      busy.current = false;
    }
  };
  const busy = useRef(false);
  const [similar, setSimilar] = useState<Found[] | null>(null);
  const create = async () => {
    const p = await createProject(name, date || todayIso());
    props.onClose();
    go(`/p/${p.id}/sheets`);
  };
  const rows = (list: Found[], testId: string, lead: string) =>
    list.length > 0 && (
      <>
        <p class="small muted" style="margin:0">{lead}</p>
        <ul class="list" data-testid={testId} style="margin-bottom:16px">
          {list.map((s) => (
            <li key={s.id}>
              <button
                class="row-btn"
                type="button"
                onClick={() => {
                  props.onClose();
                  go(`/p/${s.id}`);
                }}
              >
                <span class="main">
                  <span class="name">{s.name}</span>
                  <span class="sub">{formatDate(s.date)}</span>
                </span>
                <span class="go">열기 ›</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  if (similar)
    return (
      <BottomSheet title="이 점검인가요?" onClose={props.onClose} closeLabel="그만두기">
        {rows(
          similar.filter((s) => s.named),
          'similar-list',
          '비슷한 점검이 이미 있어요. 같은 건물이면 눌러서 그 점검에 이어 찍어 주세요.',
        )}
        {rows(
          similar.filter((s) => !s.named),
          'same-day-list',
          '이름은 다르지만 점검일이 같은 점검이에요. 같은 건물일 때만 누르세요.',
        )}
        <button
          class="btn btn-secondary btn-block"
          type="button"
          style="margin-top:16px"
          onClick={async () => {
            if (busy.current) return;
            busy.current = true;
            await create().finally(() => (busy.current = false));
          }}
        >
          아니요, 새로 만들기
        </button>
      </BottomSheet>
    );
  return (
    <BottomSheet title="새 점검 만들기" onClose={props.onClose} closeLabel="그만두기">
      <form onSubmit={submit}>
        <label class="field">
          <span>건물 이름</span>
          <input
            class="input"
            value={name}
            placeholder="예: 한빛빌딩"
            autoFocus
            onInput={(e) => {
              setName(e.currentTarget.value);
              setError('');
            }}
          />
        </label>
        {error && <p class="field-error">{error}</p>}
        <label class="field">
          <span>점검일</span>
          <input class="input" type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
        </label>
        <button class="btn btn-primary btn-block" style="margin-top:24px" type="submit">
          만들고 도면 넣기
        </button>
      </form>
    </BottomSheet>
  );
}
