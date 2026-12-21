/**
 * 집을 처음 누를 때 도면을 받아 여는 부분(2026-12-14 사장님 「여기서(사무실 화면) 업로드 하면 휴대폰은 점검이랑 촬영만」,
 * 2026-12-21 「집 리스트가 바로 나오면」 — 첫 화면 목록에서 누르면 바로 받아서 연다). 다른 기기의 기록·사진은 받지 않는다.
 */
import { requestPersistentStorage } from '../lib/browser';
import { AuthError, NetError, StatusError } from '../lib/sync/http';
import { pullProject } from '../lib/sync/pull';
import { go } from '../hooks';
import { errorText, runBusy, toast } from './ui';

export function pullErrorText(e: unknown): string {
  if (e instanceof AuthError) return '로그인이 풀렸어요. 「들어가기」로 다시 들어간 뒤 받아 주세요.';
  if (e instanceof NetError) return '처음 여는 집은 도면을 받아야 해서 인터넷이 필요해요. 인터넷이 되는 곳에서 다시 눌러 주세요.';
  // 도면 파일 받기(저장소) 실패 — 받기 주소가 만료됐거나 연결이 느림
  if (e instanceof StatusError && e.code === 'download') return '도면 파일을 받지 못했어요. 와이파이에서 다시 받아 주세요.';
  if (e instanceof StatusError && e.status === 404) return '서버에서 이 집을 찾지 못했어요.';
  if (e instanceof StatusError) return '서버가 지금 답하지 않아요. 잠시 뒤 다시 받아 주세요.';
  return errorText(e);
}

/** 서버의 점검을 이 휴대폰으로 받아 현장 화면을 연다. 받았으면 true */
export async function pullAndOpen(id: string): Promise<boolean> {
  // 받기만 쓰는 휴대폰도 기록 저장소를 「지우지 않는 공간」으로(안 올라간 사진이 공간 부족으로 지워지지 않게 — 2026-12-14 검토)
  await requestPersistentStorage();
  let failed = '';
  const res = await runBusy('도면 받는 중', async (progress) => {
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
  if (res.sheets) toast(`「${res.name}」 도면 ${res.plans}장${noplan ? `, 도면 없는 곳 ${noplan}곳` : ''}을 받았어요.`);
  go(`/p/${res.projectId}`);
  return true;
}
