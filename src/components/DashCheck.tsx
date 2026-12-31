/**
 * 사무실 화면 ③ 받을 서류 확인표(2026-12-11, 가볍게) — 서류마다 「받음 / 안 받음」 + 받은 날. 목록은 고칠 수 있다.
 * 「그 밖의 항목 이행 여부」 표·판정은 하지 않는다(세움터에 바로 입력 — 12-09 결정). 날짜는 서류를 받은 날.
 * 칸을 누르면 바로 저장. 빨리 여러 번 눌러도 차례로 보낸다(앞 저장이 끝난 뒤 마지막 모양을 보냄).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { newId } from '../lib/db';
import { todayYmd } from '../lib/prior';
import { api } from '../lib/sync/api';
import { StatusError } from '../lib/sync/http';
import { CHECK_MAX, CHECK_NAME_MAX, DEFAULT_CHECK, type CheckItem, type ProjectView } from '../shared/sync-model';
import { BottomSheet, toast } from './ui';

const LEDGER_ID = 'check-ledger00';

export function CheckPanel(props: { pid: string; view: ProjectView; onChanged(): void | Promise<void> }) {
  const server = props.view.check;
  const [items, setItems] = useState<CheckItem[]>(() => (server?.items ?? DEFAULT_CHECK).map((x) => ({ ...x })));
  const [editing, setEditing] = useState(false);
  const base = useRef(server?.at ?? 0);
  const saved = useRef<CheckItem[]>(items);
  const pending = useRef<CheckItem[] | null>(null);
  const running = useRef(false);

  // 다른 PC 가 바꾼 것을 다시 불러왔으면(저장 중이 아닐 때) 따라간다. 서버 저장 시각은 늘 커지므로 **더 새것만** —
  // 저장 전에 출발한 새로 고침이 늦게 와서 방금 누른 체크를 되돌리지 않게(2026-12-11 2차 검토)
  useEffect(() => {
    if (running.current || !server || server.at <= base.current) return;
    base.current = server.at;
    saved.current = server.items;
    setItems(server.items.map((x) => ({ ...x })));
  }, [server?.at]);

  const flush = async () => {
    running.current = true;
    try {
      while (pending.current) {
        const send = pending.current;
        pending.current = null;
        try {
          const r = await api.putCheck(props.pid, send, base.current);
          base.current = r.at;
          saved.current = send;
        } catch (e) {
          pending.current = null;
          if (e instanceof StatusError && e.status === 409) {
            const v = await api.get(props.pid).catch(() => null);
            if (v) {
              const latest = v.view.check;
              base.current = latest?.at ?? 0;
              saved.current = latest?.items ?? DEFAULT_CHECK.map((x) => ({ ...x }));
              toast('다른 PC에서 먼저 바꿔서 다시 불러왔어요. 한 번 더 눌러 주세요.', true);
            } else toast('다른 PC에서 먼저 바꿨는데 다시 불러오지 못했어요. 인터넷 연결을 확인하고 화면을 새로 고쳐 주세요.', true);
            setItems(saved.current.map((x) => ({ ...x })));
          } else {
            setItems(saved.current.map((x) => ({ ...x })));
            toast('저장하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.', true);
          }
          break;
        }
      }
    } finally {
      running.current = false;
    }
  };

  const save = (next: CheckItem[]) => {
    setItems(next);
    pending.current = next;
    if (!running.current) void flush();
  };
  const setItem = (id: string, patch: Partial<CheckItem>) => save(items.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const got = items.filter((x) => x.got).length;
  const hasLedger = !!props.view.project?.ledger;
  return (
    <details class="box dash-fold" data-testid="check-panel">
      <summary>
        <span class="dash-fold-title">
          <span class="dash-wide-only">건물에서 </span>받을 서류
        </span>
        <span class="cap num" data-testid="check-count">
          {items.length}개 중 {got}개 받음
        </span>
      </summary>
      <ul class="dash-checks">
        {items.map((it) => (
          <li key={it.id} data-testid="check-row">
            <label class="dash-check-row">
              <input type="checkbox" checked={it.got} onChange={(e) => setItem(it.id, e.currentTarget.checked ? { got: true, date: it.date || todayYmd() } : { got: false, date: '' })} />
              <span>{it.name}</span>
            </label>
            {it.got ? (
              <label class="dash-check-date">
                <span>받은 날</span>
                <input class="input" type="date" value={it.date} onChange={(e) => setItem(it.id, { date: e.currentTarget.value })} />
              </label>
            ) : (
              it.id === LEDGER_ID && hasLedger && <span class="cap">위 「건물 정보」에 건축물대장이 올라와 있어요</span>
            )}
          </li>
        ))}
      </ul>
      <button class="link" type="button" style="margin-top:8px" onClick={() => setEditing(true)}>
        목록 고치기
      </button>
      {editing && (
        <CheckListEditor
          items={items}
          onClose={() => setEditing(false)}
          onSave={(next) => {
            setEditing(false);
            save(next);
            toast('받을 서류 목록을 고쳤어요.');
          }}
        />
      )}
    </details>
  );
}

function CheckListEditor(props: { items: CheckItem[]; onClose(): void; onSave(items: CheckItem[]): void }) {
  const [rows, setRows] = useState<CheckItem[]>(() => props.items.map((x) => ({ ...x })));
  return (
    <BottomSheet title="받을 서류 목록 고치기" onClose={props.onClose} closeLabel="그만두기">
      <p class="small" style="margin-top:0">
        이 점검에서 받을 서류 이름이에요. 빼거나 더할 수 있어요({CHECK_MAX}개까지).
      </p>
      {rows.map((r, i) => (
        <div class="dash-check-edit" key={r.id}>
          <label class="field">
            <span>{i + 1}. 서류 이름</span>
            <input class="input" value={r.name} maxLength={CHECK_NAME_MAX} onInput={(e) => setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, name: e.currentTarget.value } : x)))} />
          </label>
          <button class="link danger" type="button" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
            이 줄 빼기
          </button>
        </div>
      ))}
      <div class="btn-row" style="margin-top:12px">
        <button class="btn btn-secondary" type="button" disabled={rows.length >= CHECK_MAX} onClick={() => setRows((rs) => [...rs, { id: newId(), name: '', got: false, date: '' }])}>
          한 줄 더하기
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => setRows(DEFAULT_CHECK.map((x) => ({ ...x, ...(rows.find((r) => r.id === x.id) ?? {}) })))}>
          처음 목록으로
        </button>
      </div>
      <div class="btn-row" style="margin-top:16px">
        <button class="btn btn-primary" type="button" onClick={() => props.onSave(rows.map((r) => ({ ...r, name: r.name.trim() })).filter((r) => r.name))}>
          저장
        </button>
      </div>
    </BottomSheet>
  );
}
