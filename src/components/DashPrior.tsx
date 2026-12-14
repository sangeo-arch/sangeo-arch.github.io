/**
 * 사무실 화면 ② 지난번 지적(2026-12-11) — 점검마다 「세움터 항목 + 한 줄」 목록을 손으로 적는다.
 * 휴대폰 현장 앱은 이 목록을 「지난번 지적」으로 보여 주고, 누르면 그 항목이 붙은 채로 기록을 시작한다(현장에서 항목을 고르지 않음).
 * 두 PC 가 동시에 고치면 늦게 저장한 쪽이 409 → 쓴 글은 그대로 두고 지금 저장된 목록을 보여 준 뒤 다시 저장하게 한다.
 */
import { useState } from 'preact/hooks';
import { newId } from '../lib/db';
import { parsePriorLines } from '../lib/prior';
import { api } from '../lib/sync/api';
import { NetError, StatusError } from '../lib/sync/http';
import { PRIOR_MAX, SEUMTEO_GROUPS, TEXT_MAX, cleanLine, tagCode, tagOf, type PriorItem, type ProjectView } from '../shared/sync-model';
import { BottomSheet, runBusy, toast } from './ui';

const lineText = (it: { tags: string[]; text: string }) => [it.tags.map(tagCode).join(', '), it.text].filter(Boolean).join(' · ');

export function PriorPanel(props: { pid: string; view: ProjectView; onChanged(): void | Promise<void> }) {
  const items = props.view.prior?.items ?? [];
  const [editing, setEditing] = useState(false);
  const count = (id: string) => props.view.pins.filter((p) => p.prior?.id === id).length;
  return (
    <details class="box dash-fold" data-testid="prior-panel">
      <summary>
        <span class="dash-fold-title">지난번 지적</span>
        <span class="cap num">{items.length ? `${items.length}개` : '없음'}</span>
      </summary>
      {items.length === 0 ? (
        <p class="small muted">지난 점검에서 지적한 것을 적어 두면 휴대폰 현장 앱에 「지난번 지적」으로 보여요. 현장에서 누르면 그 항목이 붙은 채로 기록을 시작해요.</p>
      ) : (
        <ul class="dash-lines">
          {items.map((it) => (
            <li key={it.id} data-testid="prior-line">
              <span>{lineText(it)}</span>
              <span class="cap num">현장 기록 {count(it.id)}개</span>
            </li>
          ))}
        </ul>
      )}
      <p class="small muted" style="margin:8px 0 0">
        지난 보고서 사진은 「서류·사진 올리기」에서 제목을 「지난 점검 3.1.1 …」처럼 항목 번호로 시작해 올리면 휴대폰 「지난번 지적」의 그 항목에 보여요(세움터 순서로 받기에는 안 들어가요).
      </p>
      <button class="btn btn-secondary" type="button" data-testid="prior-edit" style="margin-top:8px" onClick={() => setEditing(true)}>
        {items.length ? '지난번 지적 고치기' : '지난번 지적 적기'}
      </button>
      {editing && (
        <PriorEditor
          pid={props.pid}
          init={items}
          base={props.view.prior?.at ?? 0}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            props.onChanged();
          }}
          onStale={() => props.onChanged()}
        />
      )}
    </details>
  );
}

interface Row {
  id: string;
  /** 빈 글자 = 아직 안 고른 칸 */
  tags: string[];
  text: string;
}
const toRows = (items: readonly PriorItem[]): Row[] => items.map((it) => ({ id: it.id, tags: it.tags.length ? [...it.tags] : [''], text: it.text }));
const emptyRow = (): Row => ({ id: newId(), tags: [''], text: '' });

function PriorEditor(props: { pid: string; init: readonly PriorItem[]; base: number; onClose(): void; onSaved(): void; onStale(): void }) {
  const [rows, setRows] = useState<Row[]>(() => (props.init.length ? toRows(props.init) : [emptyRow()]));
  const [base, setBase] = useState(props.base);
  const [paste, setPaste] = useState<string | null>(null);
  const [stale, setStale] = useState<PriorItem[] | 'failed' | null>(null);
  const setRow = (id: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const addPasted = () => {
    const lines = parsePriorLines(paste ?? '');
    if (!lines.length) return toast('넣을 줄이 없어요. 한 줄에 지적 하나씩 붙여 넣어 주세요.', true);
    const kept = rows.filter((r) => r.text.trim() || r.tags.some(Boolean));
    const room = PRIOR_MAX - kept.length;
    const add = lines.slice(0, Math.max(0, room)).map((l) => ({ id: newId(), tags: l.tags.length ? l.tags : [''], text: l.text }));
    setRows([...kept, ...add]);
    setPaste(null);
    toast(`${add.length}줄을 넣었어요. 항목 번호가 맞는지 보고 「저장」을 눌러 주세요.${lines.length > add.length ? ` (${PRIOR_MAX}줄까지라 ${lines.length - add.length}줄은 빠졌어요)` : ''}`);
  };

  const save = async () => {
    const items: PriorItem[] = rows
      .map((r) => ({ id: r.id, tags: [...new Set(r.tags.filter(Boolean))], text: cleanLine(r.text, TEXT_MAX.priorText) }))
      .filter((r) => r.text || r.tags.length);
    let conflict = false;
    const ok = await runBusy('저장하는 중', async () => {
      try {
        await api.putPrior(props.pid, items, base);
        return true;
      } catch (e) {
        if (e instanceof StatusError && e.status === 409) {
          conflict = true;
          return false;
        }
        throw e instanceof NetError ? new Error('서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 「저장」을 눌러 주세요.') : e;
      }
    });
    if (ok) {
      toast(items.length ? `지난번 지적 ${items.length}개를 저장했어요. 휴대폰 현장 앱에 보여요.` : '지난번 지적을 비웠어요.');
      props.onSaved();
      return;
    }
    if (!conflict) return;
    // 다른 PC 가 먼저 고침 — 쓴 글은 그대로 두고, 지금 저장된 목록을 보여 준다. 다시 「저장」하면 이 글로 바뀐다
    const v = await api.get(props.pid).catch(() => null);
    if (!v) {
      // 다시 불러오지도 못함 — 저장 시각(base)은 그대로 두어 다음 「저장」도 겹침을 알아챈다
      setStale('failed');
      return;
    }
    const latest = v.view.prior ?? null;
    setBase(latest?.at ?? 0);
    setStale(latest?.items ?? []);
    props.onStale();
  };

  return (
    <BottomSheet title="지난번 지적" onClose={props.onClose} closeLabel="그만두기">
      <p class="small" style="margin-top:0">
        한 줄에 지적 하나씩. 세움터 항목을 고르면 현장에서 그 줄을 눌러 시작한 기록의 사진에 그 항목이 붙어요.
      </p>
      {stale && (
        <div class="notice" style="margin:0 0 12px" role="alert">
          {stale === 'failed' ? (
            '다른 PC에서 지난번 지적을 먼저 고쳤는데, 지금 저장된 목록을 불러오지 못했어요. 쓰신 내용은 아래에 그대로 있어요. 인터넷 연결을 확인하고 다시 「저장」을 눌러 주세요.'
          ) : (
            <>
              다른 PC에서 지난번 지적을 먼저 고쳤어요. 쓰신 내용은 아래에 그대로 있어요. 지금 저장된 목록을 보고, 이대로 바꾸려면 다시 「저장」을 눌러 주세요.
              <ul class="dash-lines" style="margin-top:8px">
                {stale.length ? stale.map((it) => <li key={it.id}>{lineText(it)}</li>) : <li>(비어 있음)</li>}
              </ul>
            </>
          )}
        </div>
      )}
      {rows.map((r, i) => (
        <div class="dash-prior-row" key={r.id} data-testid="prior-row">
          <label class="field">
            <span>{i + 1}. 지적 내용</span>
            <input class="input" value={r.text} maxLength={TEXT_MAX.priorText} placeholder="예: 정화조 청소 기록 없음" onInput={(e) => setRow(r.id, { text: e.currentTarget.value })} />
          </label>
          {r.tags.map((t, k) => (
            <label class="field" key={k}>
              <span>세움터 항목{r.tags.length > 1 ? ` ${k + 1}` : ''}</span>
              <select
                class="select"
                value={t}
                onChange={(e) => {
                  const next = [...r.tags];
                  next[k] = e.currentTarget.value;
                  setRow(r.id, { tags: next });
                }}
              >
                <option value="">(항목 없음)</option>
                {SEUMTEO_GROUPS.map((g) => (
                  <optgroup key={g.code} label={`${g.code} ${g.name}`}>
                    {g.items.map((it) => (
                      <option key={it.code} value={tagOf(it)}>
                        {it.code} {it.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
                {/* 지금 목록에 없는 예전 항목도 그대로 보이게 */}
                {t && !SEUMTEO_GROUPS.some((g) => g.items.some((it) => tagOf(it) === t)) && <option value={t}>{t}</option>}
              </select>
            </label>
          ))}
          <div class="link-row">
            {r.tags.length < TEXT_MAX.priorTags && (
              <button class="link" type="button" onClick={() => setRow(r.id, { tags: [...r.tags, ''] })}>
                항목 하나 더
              </button>
            )}
            <button class="link danger" type="button" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.id !== r.id) : [emptyRow()]))}>
              이 줄 지우기
            </button>
          </div>
        </div>
      ))}
      <div class="btn-row" style="margin-top:12px">
        <button class="btn btn-secondary" type="button" disabled={rows.length >= PRIOR_MAX} onClick={() => setRows((rs) => [...rs, emptyRow()])}>
          한 줄 더하기
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => setPaste(paste === null ? '' : null)}>
          {paste === null ? '여러 줄 한꺼번에 넣기' : '한꺼번에 넣기 닫기'}
        </button>
      </div>
      {paste !== null && (
        <div style="margin-top:12px">
          <label class="field">
            <span>여기에 붙여 넣기(한 줄에 하나, 「3.2.2」 같은 항목 번호가 있으면 저절로 골라요)</span>
            <textarea class="input" rows={6} value={paste} data-testid="prior-paste" onInput={(e) => setPaste(e.currentTarget.value)} />
          </label>
          <button class="btn btn-secondary" type="button" onClick={addPasted}>
            줄로 나누어 넣기
          </button>
        </div>
      )}
      <div class="btn-row" style="margin-top:16px">
        <button class="btn btn-primary" type="button" data-testid="prior-save" onClick={save}>
          저장
        </button>
      </div>
    </BottomSheet>
  );
}
