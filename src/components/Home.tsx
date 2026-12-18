/** 처음 화면: 점검 목록, 새 점검 만들기, 점검 파일 열기. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { inAppBrowserName, isIos, isPersisted, isStandalone, requestPersistentStorage, storageEstimate } from '../lib/browser';
import { createProject, deleteProject, listProjects, onDbChange, summarizeProject, type ProjectSummary } from '../lib/db';
import { formatBytes, formatDate, formatDateTime, todayIso } from '../lib/naming';
import { listPath } from '../lib/classify';
import { importProjectPackage } from '../lib/pkg';
import { isLoggedIn, onAuthChange } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import { forgetProject } from '../lib/sync/localdb';
import { forgetPriorDocs } from '../lib/sync/priorDocs';
import { deleteFromPhoneOnly, kick, onSyncChange, projectSyncSummary, summaryLine, type SyncSummary } from '../lib/sync/uploader';
import type { Project } from '../lib/types';
import { go, useRoute } from '../hooks';
import { findSimilar } from '../lib/similarProject';
import { serverProjectsToPull } from '../lib/sync/pull';
import { ServerPullSheet, pullAndOpen } from './ServerPull';
import { BottomSheet, Logo, SwitchButton, TopNav, confirmDialog, runBusy, toast } from './ui';

interface Row {
  project: Project;
  summary: ProjectSummary;
  /** 서버에 올라간 수(서버 설정이 있을 때만) */
  sync: SyncSummary | null;
}

export function Home(props: { updateReady: boolean; onUpdate(): void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [creating, setCreating] = useState(false);
  // 서버에서 점검 받기(2026-12-14) — 사무실에서 만든 점검을 휴대폰으로
  const [pulling, setPulling] = useState(false);
  // 현장 화면 메뉴 「이 점검 지우기」 → #/?del=<점검 id>
  const delId = useRoute().params.get('del');
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  // 저장 공간 보존(브라우저가 공간이 모자라도 지우지 않음) 결과 — 알 수 없으면 null
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [loggedIn, setLoggedIn] = useState(isLoggedIn);

  const load = async () => {
    const ps = await listProjects();
    setRows(await Promise.all(ps.map(async (project) => ({ project, summary: await summarizeProject(project.id), sync: SYNC ? await projectSyncSummary(project.id) : null }))));
    setUsage(await storageEstimate());
    setPersisted(await isPersisted());
  };
  useEffect(() => {
    load();
    const offs = [onDbChange(() => load()), onSyncChange(() => load()), onAuthChange((v) => setLoggedIn(v))];
    return () => offs.forEach((off) => off());
  }, []);

  const onImport = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await requestPersistentStorage();
    const res = await runBusy('점검 파일 여는 중', (progress) => importProjectPackage(file, (d, t) => progress('점검 파일 여는 중', d, t)));
    if (!res) return;
    const parts = [`핀 ${res.added.pins}개`, `사진 ${res.added.photos}장`, `녹음 ${res.added.audios}개`];
    const head = res.merged ? `「${res.projectName}」 점검에 합쳤어요 — 새 ${parts.join(', ')}` : `「${res.projectName}」 점검을 열었어요 — ${parts.join(', ')}`;
    const renum = res.renumbered ? `. 다른 기기와 번호가 겹친 핀 ${res.renumbered}개는 그 층 맨 뒤 번호로 옮겼어요` : '';
    const miss = res.missingInPackage ? `. 보낸 휴대폰에서 읽지 못해 빠진 파일이 ${res.missingInPackage}개 있어요` : '';
    toast(head + renum + miss, !!res.missingInPackage);
    go(`/p/${res.projectId}/office`);
  };

  const ios = isIos() && !isStandalone();
  const inApp = inAppBrowserName();
  // 서버에 들어가 있으면 「PC로 보낼 파일」 대신 올라간 수가 알려 준다
  const syncOn = !!SYNC && loggedIn;
  const pending = syncOn ? [] : (rows?.filter((r) => r.summary.pins + r.summary.photos > 0 && r.project.updatedAt > (r.project.lastExportedAt ?? 0)) ?? []);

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
      {props.updateReady && (
        <div class="update-bar" role="status">
          <span>새 버전이 있어요.</span>
          <button class="btn btn-secondary btn-sm" type="button" onClick={props.onUpdate}>
            새 버전으로 다시 열기
          </button>
        </div>
      )}
      <h1>현장 점검 기록</h1>
      <p class="lead">
        층마다 사진을 찍고, 중요한 곳은 도면에 핀을 찍어요. {syncOn ? '와이파이에 연결되면 사무소 서버로 저절로 올라가요.' : '기록은 이 기기 안에만 저장돼요.'}
      </p>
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
      <hr class="rule" />
      {rows === null ? (
        <p class="empty">불러오는 중…</p>
      ) : rows.length === 0 ? (
        <>
          <p class="empty">{syncOn ? '아직 이 휴대폰에 점검이 없어요. 사무실에서 만든 점검은 「서버에서 점검 받기」로 받으세요.' : '아직 점검이 없어요. 「새 점검 만들기」로 시작하세요.'}</p>
          {SYNC && !loggedIn && (
            <button class="btn btn-secondary btn-block" type="button" onClick={() => go('/login')}>
              들어가기
            </button>
          )}
        </>
      ) : (
        <ul class="list">
          {rows.map(({ project, summary, sync }) => {
            const unsent = !syncOn && summary.pins + summary.photos > 0 && project.updatedAt > (project.lastExportedAt ?? 0);
            return (
              <li key={project.id} data-testid="project-row">
                <button class="row-btn" type="button" onClick={() => go(`/p/${project.id}`)}>
                  <span class="main">
                    <span class="name">{project.name}</span>
                    <span class="sub num">
                      {formatDate(project.date)} · 층 {summary.sheets} · 핀 {summary.pins} · 사진 {summary.photos}장 · {formatBytes(summary.bytes)}
                    </span>
                    {syncOn && sync ? (
                      <span class={sync.allUp ? 'sub' : 'status'} data-testid="sync-line">
                        {summaryLine(sync)}
                      </span>
                    ) : unsent ? (
                      <span class="status">PC로 보낼 파일을 아직 안 만든 기록 있음</span>
                    ) : project.lastExportedAt ? (
                      <span class="sub">PC로 보낼 파일 만든 때 {formatDateTime(project.lastExportedAt)}</span>
                    ) : null}
                  </span>
                  <span class="go">열기 ›</span>
                </button>
                {SYNC && !loggedIn && (
                  <div style="padding:0 0 12px">
                    <button class="btn btn-secondary btn-sm" type="button" onClick={() => go('/login')}>
                      들어가기
                    </button>
                  </div>
                )}
                {syncOn && sync?.allUp && (
                  <div style="padding:0 0 12px">
                    <button class="btn btn-secondary btn-sm" type="button" onClick={() => phoneOnlyDelete(project, sync)}>
                      이 휴대폰에서만 지우기
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {rows && rows.length > 0 && <ManageList rows={rows} only={delId} syncOn={syncOn} />}
      <div style="margin-top:24px" class="btn-row">
        {syncOn && (
          <button class="btn btn-secondary" type="button" onClick={() => setPulling(true)}>
            서버에서 점검 받기
          </button>
        )}
        <button class="btn btn-secondary" type="button" onClick={() => fileRef.current?.click()}>
          점검 파일 열기
        </button>
      </div>
      <p class="field-note">
        {syncOn ? '「서버에서 점검 받기」는 사무실에서 만든 점검을 도면째 받아요. ' : ''}「점검 파일 열기」는 「PC로 보내기」로 만든 zip 파일을 열어 이 기기에서 기록을 보고 내려받게 해요.
      </p>
      <input ref={fileRef} type="file" accept=".zip,application/zip,application/x-zip-compressed" hidden onChange={onImport} data-testid="import-input" />
      {usage && rows && rows.length > 0 && usage.usage > 0 && (
        <p class="cap" style="margin-top:24px">
          이 기기에 저장된 기록 {formatBytes(usage.usage)}
          {usage.quota ? ` (쓸 수 있는 공간 약 ${formatBytes(usage.quota)})` : ''}
        </p>
      )}
      {rows && rows.length > 0 && persisted !== null && (
        <p class={persisted ? 'cap' : 'notice'} style={persisted ? 'margin-top:4px' : 'margin-top:12px'}>
          {persisted
            ? '저장 공간 보존: 켜짐 — 휴대폰 공간이 모자라도 브라우저가 기록을 지우지 않아요.'
            : '저장 공간 보존: 꺼짐 — 휴대폰 공간이 모자라면 브라우저가 기록을 지울 수 있어요. 크롬 메뉴(⋮) → 「홈 화면에 추가」로 설치해 쓰면 켜질 수 있어요. 그 전까지는 현장이 끝나면 바로 PC로 보내 주세요.'}
        </p>
      )}

      <div class="bottombar">
        <div class="inner">
          <button class="btn btn-primary" type="button" onClick={() => setCreating(true)}>
            새 점검 만들기
          </button>
        </div>
      </div>
      {creating && <CreateSheet onClose={() => setCreating(false)} />}
      {pulling && <ServerPullSheet onClose={() => setPulling(false)} />}
    </div>
  );
}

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
                  {sync ? summaryLine(sync) : '서버에 올라갔는지 확인하는 중'}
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
                    message: `${sync ? summaryLine(sync) : '서버에 올라갔는지 아직 모릅니다'}. 지금 지우면 안 올라간 사진${left ? ` ${left}장` : ''}과 기록은 어디에도 남지 않아요. 와이파이에 연결해 「모두 올라갔어요」가 뜬 뒤에 지우는 것이 안전해요.`,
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
                    message: `${changed && summary.pins + summary.photos > 0 ? '파일로 만든 뒤 바뀐 기록이 있어요! ' : ''}${lastFile} 사진 ${summary.photos}장·녹음 ${summary.audios}개를 포함한 기록이 모두 지워지고 되돌릴 수 없어요.`,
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

/** 비슷한 점검 하나(이 휴대폰에 있거나 서버에 있거나) */
interface Similar {
  id: string;
  name: string;
  date: string;
  here: boolean;
  photos?: number;
}
/** named = 이름까지 비슷함(아니면 점검일만 같음) */
type Found = Similar & { named: boolean };
const ASK_SERVER_MS = 6000;
/** 이 휴대폰과 서버(들어가 있고 인터넷이 될 때)에서 비슷한 점검을 찾는다. asked = 서버까지 봤는지 */
async function lookForSimilar(name: string, date: string): Promise<{ found: Found[]; asked: boolean }> {
  const here: Similar[] = (await listProjects()).map((p) => ({ id: p.id, name: p.name, date: p.date, here: true }));
  let there: Similar[] = [];
  let asked = !SYNC || !isLoggedIn();
  if (!asked && navigator.onLine !== false) {
    const list = await Promise.race([serverProjectsToPull().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ASK_SERVER_MS))]);
    if (list) {
      asked = true;
      there = list.map((p) => ({ id: p.id, name: p.name, date: p.date, here: false, photos: p.photos }));
    }
  }
  return { found: findSimilar([...here, ...there], name, date), asked };
}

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
      const r = await runBusy('비슷한 점검이 있는지 보는 중', () => lookForSimilar(name, date || todayIso()));
      if (r?.found.length) {
        setSimilar(r.found);
        return;
      }
      await create();
      if (r && !r.asked) toast('인터넷이 안 되어 서버에 같은 점검이 있는지는 보지 못했어요.');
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
                onClick={async () => {
                  if (!s.here) {
                    if (await pullAndOpen(s.id)) props.onClose();
                    return;
                  }
                  props.onClose();
                  go(`/p/${s.id}`);
                }}
              >
                <span class="main">
                  <span class="name">{s.name}</span>
                  <span class="sub">
                    {formatDate(s.date)} · {s.here ? '이 휴대폰에 있음' : `서버에 있음 · 사진 ${s.photos ?? 0}장`}
                  </span>
                </span>
                <span class="go">{s.here ? '열기 ›' : '받기 ›'}</span>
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
