/** 나가기 전에 봐 주세요(2026-12-16) — 점검 목록으로 나갈 때 한 번, 그 뒤에는 메뉴에서. */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PriorList } from '../shared/sync-model';
import { LEAVE_ITEMS, leaveGaps, loadLeave, saveLeave, type LeaveAnswer } from '../lib/leaveCheck';
import { api } from '../lib/sync/api';
import { isLoggedIn } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import type { ProjectView } from '../shared/sync-model';
import type { ProjectData } from '../lib/types';
import { FloorCover } from './FastCapture';

const SERVER_MS = 8000;
const canAskServer = () => !!SYNC && isLoggedIn() && navigator.onLine !== false;

export function LeaveCheck(props: {
  data: ProjectData;
  prior: PriorList | null;
  currentId: string;
  /** 이 항목을 찍으러(그 층 카메라로) */
  onShoot(itemId: string, sheetId: string): void;
  onPrior(): void;
  onBack(): void;
  onLeave(): void;
}) {
  const { data } = props;
  const pid = data.project.id;
  const [state, setState] = useState(() => loadLeave(pid));
  const [view, setView] = useState<ProjectView | null>(null);
  /** 다른 휴대폰이 올린 사진까지 셌는지 */
  const [server, setServer] = useState<'asking' | 'ok' | 'no'>(canAskServer() ? 'asking' : 'no');
  const [pickFor, setPickFor] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!canAskServer()) return;
    let alive = true;
    const timer = setTimeout(() => alive && setServer((s) => (s === 'asking' ? 'no' : s)), SERVER_MS);
    api.get(pid).then(
      (r) => {
        if (!alive) return;
        setView(r.view);
        setServer('ok');
      },
      () => alive && setServer('no'),
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [pid]);

  const { emptyFloors, emptyPrior } = leaveGaps(data.sheets, props.prior?.items ?? [], view ? [data, view] : [data]);
  /** 360 자리만 있는 층은 그렇게 적는다 — 360 사진은 나중에 사무실에서 넣으므로 휴대폰 사진이 있는지는 따로 봐야 한다 */
  const panoIds = new Map([...(data.panos ?? []), ...(view?.panos?.pins ?? [])].map((p) => [p.id, p.sheetId]));
  const panoOn = (id: string) => [...panoIds.values()].filter((s) => s === id).length;
  const total = props.prior?.items.length ?? 0;
  const answer = (id: string, a: LeaveAnswer) => {
    const answers = { ...state.answers };
    if (answers[id] === a) delete answers[id];
    else answers[id] = a;
    const next = { ...state, answers };
    setState(next);
    saveLeave(pid, next);
  };

  if (pickFor)
    return <FloorCover data={data} currentId={props.currentId} title="어느 층에서 찍나요?" onPick={(id) => props.onShoot(pickFor, id)} onBack={() => setPickFor(null)} />;
  return (
    <div class="cam-cover" role="dialog" aria-modal="true" aria-label="나가기 전에 봐 주세요" data-testid="leave-check">
      <div class="topbar">
        <button class="back" type="button" onClick={props.onBack}>
          ‹ 뒤로
        </button>
        <span class="title">{data.project.name}</span>
      </div>
      <div class="cover-body" ref={body}>
        <h1 style="margin-top:0">나가기 전에 봐 주세요</h1>
        <p class="cap" style="margin:0 0 8px" data-testid="leave-scope">
          {server === 'asking' ? '다른 휴대폰 사진을 세는 중…' : server === 'ok' ? '다른 휴대폰이 올린 사진까지 셌어요.' : '이 휴대폰 사진만 셌어요. 다른 분이 찍은 사진은 빠져 있을 수 있어요.'}
        </p>
        <div class="leave-row" data-testid="leave-floors">
          <strong>사진 없는 층</strong>
          <span class={emptyFloors.length ? 'miss' : ''}>{emptyFloors.length ? emptyFloors.map((s) => `${s.name}${panoOn(s.id) ? `(360 자리만 ${panoOn(s.id)}곳)` : ''}`).join(', ') : '없어요'}</span>
        </div>
        {total > 0 && (
          <div class="leave-row" data-testid="leave-prior">
            <strong>
              지난번 지적 {total}개 중 사진 없는 것 {emptyPrior.length}개
            </strong>
            {emptyPrior.length > 0 && (
              <button class="btn btn-secondary btn-sm" type="button" onClick={props.onPrior}>
                보기
              </button>
            )}
          </div>
        )}
        <h2>보고서에 꼭 필요한 열 가지</h2>
        {LEAVE_ITEMS.map((it) => (
          <div class="leave-item" key={it.id} role="group" aria-label={it.name} data-testid={`leave-${it.id}`}>
            <p>{it.name}</p>
            <div class="leave-btns">
              <button type="button" class="chip" aria-pressed={state.answers[it.id] === 'done'} onClick={() => answer(it.id, 'done')}>
                찍었어요
              </button>
              <button type="button" class="chip" onClick={() => (data.sheets.length > 1 ? setPickFor(it.id) : props.onShoot(it.id, props.currentId))}>
                지금 찍기
              </button>
              <button type="button" class="chip" aria-pressed={state.answers[it.id] === 'none'} onClick={() => answer(it.id, 'none')}>
                이 건물에 없음
              </button>
            </div>
          </div>
        ))}
      </div>
      <div class="cover-foot">
        <button
          class="btn btn-primary btn-block btn-big"
          type="button"
          onClick={() => {
            saveLeave(pid, { ...state, doneAt: Date.now() });
            props.onLeave();
          }}
        >
          다 확인했어요
        </button>
        <button class="link" type="button" onClick={props.onLeave}>
          나중에 보고 목록으로
        </button>
      </div>
    </div>
  );
}
