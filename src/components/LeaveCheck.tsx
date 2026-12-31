/** 나가기 전 확인(2026-12-16) — 점검 목록으로 나갈 때 한 번, 그 뒤에는 메뉴에서. */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PriorList } from '../shared/sync-model';
import { LEAVE_ITEMS, leaveGaps, loadLeave, saveLeave, type LeaveAnswer } from '../lib/leaveCheck';
import { api } from '../lib/sync/api';
import { isLoggedIn } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import type { ProjectView } from '../shared/sync-model';
import type { ProjectData } from '../lib/types';
import { FloorCover } from './FastCapture';
import type { UpLine } from './FieldView';
import { useBackToClose } from './ui';

const SERVER_MS = 8000;
const canAskServer = () => !!SYNC && isLoggedIn() && navigator.onLine !== false;

/** 서버에 올라온 이 점검(다른 휴대폰이 올린 사진까지). server = 물어보는 중 · 받음 · 못 받음 */
export function useServerView(pid: string): { view: ProjectView | null; server: 'asking' | 'ok' | 'no' } {
  const [view, setView] = useState<ProjectView | null>(null);
  const [server, setServer] = useState<'asking' | 'ok' | 'no'>(canAskServer() ? 'asking' : 'no');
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
  return { view, server };
}

export function LeaveCheck(props: {
  data: ProjectData;
  prior: PriorList | null;
  currentId: string;
  /** 사진이 사무실로 올라갔는지(사진이 없으면 null) */
  up: UpLine | null;
  /** 이 항목을(null = 사진 없는 층을) 찍으러 그 층 카메라로 */
  onShoot(itemId: string | null, sheetId: string): void;
  onPrior(): void;
  onBack(): void;
  onLeave(): void;
}) {
  const { data } = props;
  const pid = data.project.id;
  const [state, setState] = useState(() => loadLeave(pid));
  const { view, server } = useServerView(pid);
  const [pickFor, setPickFor] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const { emptyFloors, emptyPrior } = leaveGaps(data.sheets, props.prior?.items ?? [], view ? [data, view] : [data]);
  /** 360 자리만 있는 층은 그렇게 적는다 — 360 사진은 나중에 사무실에서 넣으므로 휴대폰 사진이 있는지는 따로 봐야 한다 */
  const panoIds = new Map([...(data.panos ?? []), ...(view?.panos?.pins ?? [])].map((p) => [p.id, p.sheetId]));
  const panoOn = (id: string) => [...panoIds.values()].filter((s) => s === id).length;
  const total = props.prior?.items.length ?? 0;
  /** 아직 답하지 않은 것 — 남아 있으면 「다 확인했어요」 대신 그 줄로 데려간다(안 보고 넘기면 다시 안 뜨던 것, 2026-12-31) */
  const left = LEAVE_ITEMS.filter((it) => !state.answers[it.id]);
  // 층을 고르는 중이면 「뒤로」 = 확인 목록으로
  useBackToClose(!!pickFor, () => setPickFor(null));
  const toFirstLeft = () => {
    const el = body.current?.querySelector<HTMLElement>(`[data-testid="leave-${left[0].id}"]`);
    el?.scrollIntoView({ block: 'center' });
    el?.querySelector('button')?.focus({ preventScroll: true });
    // 이미 보이던 줄이면 눌러도 그대로인 것처럼 보인다 → 그 줄을 잠깐 짚어 준다
    el?.classList.remove('leave-here');
    void el?.offsetWidth;
    el?.classList.add('leave-here');
  };
  const answer = (id: string, a: LeaveAnswer) => {
    const answers = { ...state.answers };
    if (answers[id] === a) delete answers[id];
    else answers[id] = a;
    const next = { ...state, answers };
    setState(next);
    saveLeave(pid, next);
  };

  if (pickFor)
    return <FloorCover data={data} view={view} currentId={props.currentId} title="어느 층에서 찍나요?" onPick={(id) => props.onShoot(pickFor, id)} onBack={() => setPickFor(null)} />;
  return (
    <div class="cam-cover" role="dialog" aria-modal="true" aria-label="나가기 전 확인" data-testid="leave-check">
      <div class="topbar">
        <button class="back" type="button" onClick={props.onBack}>
          ‹ 뒤로
        </button>
        <span class="title">{data.project.name}</span>
      </div>
      <div class="cover-body" ref={body}>
        <h1 style="margin-top:8px">나가기 전 확인</h1>
        {/* 건물을 떠나기 전에 가장 알고 싶은 것 — 제목 위 작은 글이던 것을 첫 줄로(2026-12-31) */}
        {props.up && (
          <p class="leave-up" data-testid="leave-up">
            <strong class="num">
              {props.up.done && '✓ '}사진 {props.up.text}
            </strong>
            {!props.up.done && <span class="cap">{isLoggedIn() ? '와이파이에 연결하고 앱을 켜 두면 마저 올라가요' : '집 목록에서 「들어가기」를 누르면 올라가요'}</span>}
          </p>
        )}
        <p class="cap" style="margin:0 0 8px" data-testid="leave-scope">
          {server === 'asking' ? '다른 분 사진을 세는 중…' : server === 'ok' ? '아래 수는 다른 분이 올린 사진까지 센 거예요.' : '이 휴대폰 사진만 셌어요. 다른 분이 찍은 사진은 빠져 있을 수 있어요.'}
        </p>
        <div class="leave-row" data-testid="leave-floors">
          <strong>사진 없는 층{emptyFloors.length > 0 && <span class="num"> {emptyFloors.length}곳</span>}</strong>
          {emptyFloors.length === 0 ? (
            <span>없어요</span>
          ) : (
            <div class="leave-floors">
              {emptyFloors.map((s) => (
                <button key={s.id} type="button" class="chip" onClick={() => props.onShoot(null, s.id)}>
                  {s.name}
                  {panoOn(s.id) ? `(360 자리만 ${panoOn(s.id)}곳)` : ''} 찍기
                </button>
              ))}
            </div>
          )}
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
        <h2>
          꼭 찍어야 할 열 가지{left.length < LEAVE_ITEMS.length && left.length > 0 ? <span class="cap num"> {left.length}개 남음</span> : null}
        </h2>
        {LEAVE_ITEMS.map((it) => (
          <div class="leave-item" key={it.id} role="group" aria-label={it.name} data-testid={`leave-${it.id}`}>
            <p>{it.name}</p>
            <div class="leave-btns">
              <button type="button" class="chip" aria-pressed={state.answers[it.id] === 'done'} onClick={() => answer(it.id, 'done')}>
                찍었어요
              </button>
              <button type="button" class="chip" aria-pressed={state.answers[it.id] === 'none'} onClick={() => answer(it.id, 'none')}>
                이 건물에 없음
              </button>
              <button type="button" class="btn btn-secondary btn-sm" onClick={() => (data.sheets.length > 1 ? setPickFor(it.id) : props.onShoot(it.id, props.currentId))}>
                지금 찍기
              </button>
            </div>
          </div>
        ))}
      </div>
      <div class="cover-foot">
        <button
          class="btn btn-primary btn-block btn-big"
          type="button"
          data-testid="leave-done"
          onClick={() => {
            if (left.length) return toFirstLeft();
            saveLeave(pid, { ...state, doneAt: Date.now() });
            props.onLeave();
          }}
        >
          {left.length ? `남은 확인 ${left.length}개 보기` : '다 확인했어요'}
        </button>
        <button class="link" type="button" onClick={props.onLeave}>
          나중에 보고 목록으로
        </button>
      </div>
    </div>
  );
}
