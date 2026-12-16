/**
 * 처음 화면 「서버에서 점검 받기」(2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」).
 * 서버에 있고 이 기기에 없는 점검을 골라 도면째 받는다 → 바로 현장 화면. 다른 기기의 기록·사진은 받지 않는다.
 */
import { useEffect, useState } from 'preact/hooks';
import type { ProjectListItem } from '../shared/sync-model';
import { requestPersistentStorage } from '../lib/browser';
import { formatDate } from '../lib/naming';
import { AuthError, NetError, StatusError } from '../lib/sync/http';
import { pullProject, serverProjectsToPull } from '../lib/sync/pull';
import { go } from '../hooks';
import { BottomSheet, errorText, runBusy, toast } from './ui';

export function pullErrorText(e: unknown): string {
  if (e instanceof AuthError) return '로그인이 풀렸어요. 「들어가기」로 다시 들어간 뒤 받아 주세요.';
  if (e instanceof NetError) return '서버에 연결하지 못했어요. 인터넷(와이파이·데이터)이 되는 곳에서 다시 받아 주세요.';
  // 도면 파일 받기(저장소) 실패 — 받기 주소가 만료됐거나 연결이 느림
  if (e instanceof StatusError && e.code === 'download') return '도면 파일을 받지 못했어요. 와이파이에서 다시 받아 주세요.';
  if (e instanceof StatusError && e.status === 404) return '서버에서 이 점검을 찾지 못했어요.';
  if (e instanceof StatusError) return '서버가 지금 답하지 않아요. 잠시 뒤 다시 받아 주세요.';
  return errorText(e);
}

/** 서버의 점검을 이 휴대폰으로 받아 현장 화면을 연다. 받았으면 true */
export async function pullAndOpen(id: string): Promise<boolean> {
  // 받기만 쓰는 휴대폰도 기록 저장소를 「지우지 않는 공간」으로(안 올라간 사진이 공간 부족으로 지워지지 않게 — 2026-12-14 검토)
  await requestPersistentStorage();
  let failed = '';
  const res = await runBusy('점검 받는 중', async (progress) => {
    try {
      return await pullProject(id, (d, t) => progress('도면 받는 중', d, t));
    } catch (e) {
      console.error(e);
      failed = pullErrorText(e);
      return undefined;
    }
  });
  if (!res) {
    toast(failed || '받지 못했어요. 다시 해 주세요.', true);
    return false;
  }
  const noplan = res.sheets - res.plans;
  toast(`「${res.name}」 점검을 받았어요 — 도면 ${res.plans}장${noplan ? `, 도면 없는 곳 ${noplan}곳` : ''}`);
  go(`/p/${res.projectId}`);
  return true;
}

export function ServerPullSheet(props: { onClose(): void }) {
  const [list, setList] = useState<ProjectListItem[] | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    setError('');
    setList(null);
    try {
      setList(await serverProjectsToPull());
    } catch (e) {
      console.error(e);
      setError(pullErrorText(e));
    }
  };
  useEffect(() => {
    load();
  }, []);

  const pull = async (p: ProjectListItem) => {
    if (await pullAndOpen(p.id)) props.onClose();
  };

  return (
    <BottomSheet title="서버에서 점검 받기" onClose={props.onClose} closeLabel="닫기">
      <p class="small muted" style="margin-top:0">
        사무실에서 만든 점검을 이 휴대폰으로 받아요. 도면만 받고, 다른 휴대폰이 찍은 사진은 받지 않아요(사무실 화면에서 합쳐 보여요). 여기서 찍은 사진은 같은 점검으로
        올라가요.
      </p>
      {error ? (
        <>
          <p class="field-error">{error}</p>
          <button class="btn btn-secondary btn-block" type="button" onClick={load}>
            다시 불러오기
          </button>
        </>
      ) : list === null ? (
        <p class="empty">서버에 묻는 중…</p>
      ) : list.length === 0 ? (
        <p class="empty">이 휴대폰에 없는 점검이 서버에 없어요.</p>
      ) : (
        <ul class="list" data-testid="pull-list">
          {list.map((p) => (
            <li key={p.id} style="display:flex;align-items:center;gap:12px;padding:12px 0;flex-wrap:wrap" data-testid="pull-row">
              <span style="flex:1;min-width:160px">
                <span style="display:block;font-weight:600">{p.name}</span>
                <span class="cap num">
                  {formatDate(p.date)}
                  {p.photos > 0 ? ` · 다른 기기 사진 ${p.photos}장 올라옴` : ''}
                </span>
              </span>
              <button class="btn btn-secondary btn-sm" type="button" onClick={() => pull(p)}>
                이 휴대폰으로 받기
              </button>
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
}
