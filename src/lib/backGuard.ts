/**
 * 안드로이드 「뒤로」(PC 는 브라우저 뒤로) = 맨 위에 덮인 것 하나 닫기(2026-12-19 60대 재검토 — 전에는 기록 창이 열린 채 화면째 떠났다).
 * 덮인 것(아래에서 올라온 칸·사진 크게 보기·확인 창)이 하나라도 있으면 주소가 같은 기록 하나(SHEET_MARK)를 맨 위에 둔다 —
 * 덮인 것마다가 아니라 하나를 같이 쓴다(칸이 다른 칸으로 바로 바뀔 때 한쪽이 걷어 내고 다른 쪽이 넣는 사이에 엇갈리지 않게).
 * 그 기록이 빠지면 다시 넣어 두고 맨 위의 닫기를 부른다 — 닫히지 않으면(기록 창 저장 실패 등) 「뒤로」가 계속 막혀 있다.
 * 맨 위가 그 기록이면(위에 덮인 카메라·지난 점검 보기·저장 못 한 사진 창이 제 기록을 뺌) 그 창들이 스스로 닫으므로 그냥 둔다.
 * 마지막 것이 닫히면 그 기록을 걷어 낸다. 덮인 것을 닫으며 다른 화면으로 가는 곳은 `go()`(hooks.ts) 가 그 기록 자리를 바꿔 쓰고,
 * 걷어 내는 「뒤로」가 아직 끝나지 않았으면 끝난 뒤에 간다(먼저 가면 그 「뒤로」가 간 화면을 되돌린다).
 */
const stack: { close(): void }[] = [];
const SHEET_MARK = { bottomSheet: true };
/** 「휴대폰 카메라 앱으로」 나가며 앱 안 카메라가 남긴 기록(카메라가 떠 있는 동안에는 주소를 바꾸지 않는다) */
const onCameraMark = (): boolean => !!(history.state as { liveCamera?: unknown } | null)?.liveCamera;
export const onSheetMark = (): boolean => !!(history.state as { bottomSheet?: unknown } | null)?.bottomSheet;

/** 우리가 부른 「뒤로」가 아직 끝나지 않음 — 끝나면(popstate) 기다리던 이동을 한다 */
let backPending = false;
let backFallback: ReturnType<typeof setTimeout> | undefined;
const waiting: (() => void)[] = [];
function settled(): void {
  backPending = false;
  clearTimeout(backFallback);
  for (const fn of waiting.splice(0)) fn();
}
function ourBack(): void {
  backPending = true;
  clearTimeout(backFallback);
  // popstate 가 오지 않는 경우에도 이동이 영영 막히지 않게
  backFallback = setTimeout(settled, 1000);
  history.back();
}
/** 우리가 부른 「뒤로」가 끝난 뒤에 한다(없으면 바로) */
export function afterOurBack(fn: () => void): void {
  if (backPending) waiting.push(fn);
  else fn();
}

/**
 * 지금 화면의 주소를 바꿔 쓴다(층 바꾸기). 맨 위가 우리 기록이면 그것부터 걷어 내고 바꾼다 —
 * 그 자리를 바꿔 쓰면 아래에 앞 층 주소가 남아 「뒤로」가 앞 층으로 간다(2026-12-31 검토).
 * 바꾼 뒤에도 덮인 것이 남아 있으면(나가기 전 확인) 기록을 다시 맨 위에 둔다.
 */
export function swapUnderMark(fn: () => void): void {
  if (!onSheetMark() && !onCameraMark()) return afterOurBack(fn);
  waiting.push(() => {
    fn();
    setTimeout(() => {
      if (stack.length && !onSheetMark() && !backPending) history.pushState(SHEET_MARK, '', location.href);
    });
  });
  if (!backPending) ourBack();
}

/** 제 기록을 따로 두는 창(지난 점검 보기)을 닫으면서 다른 층으로 갈 때: 그 기록이 빠진 뒤에 한다(먼저 가면 「뒤로」가 앞 층으로 간다) */
export function afterPop(fn: () => void): void {
  const once = () => {
    window.removeEventListener('popstate', once);
    clearInterval(t);
    fn();
  };
  // 「뒤로」가 늦는 휴대폰: 창의 기록이 아직 맨 위에 있으면 더 기다린다(5초까지). 이미 빠졌으면 바로 한다
  let left = 5;
  const t = setInterval(() => (--left <= 0 || !(history.state as { priorViewer?: unknown } | null)?.priorViewer) && once(), 1000);
  window.addEventListener('popstate', once);
}

if (typeof window !== 'undefined')
  window.addEventListener('popstate', () => {
    if (backPending) {
      settled();
      return;
    }
    if (onSheetMark()) return;
    const top = stack[stack.length - 1];
    if (!top) return;
    history.pushState(SHEET_MARK, '', location.href);
    top.close();
  });

/** 덮인 것 하나를 올린다. 돌려준 함수로 내린다. */
export function pushBackClose(close: () => void): () => void {
  const me = { close };
  stack.push(me);
  if (!onSheetMark()) history.pushState(SHEET_MARK, '', location.href);
  return () => {
    const i = stack.indexOf(me);
    if (i >= 0) stack.splice(i, 1);
    if (stack.length) return;
    // 같은 그리기에서 다른 것이 열리면(칸 → 칸) 그것이 기록을 그대로 쓴다 — 그리기가 다 끝난 뒤(마이크로태스크) 본다
    queueMicrotask(() => {
      if (stack.length) return;
      if (onSheetMark()) {
        if (!backPending) ourBack();
        return;
      }
      // 위에 덮였던 창(지난 점검 보기 등)이 같은 때에 닫히며 제 기록을 걷어 내는 중이면, 그 「뒤로」가 끝난 뒤 한 번 더 본다
      // (안 그러면 이 기록이 남아 다음 「뒤로」를 한 번 헛누르게 된다). 다른 화면으로 갔으면 아무 일도 없다.
      const once = () => {
        window.removeEventListener('popstate', once);
        clearTimeout(t);
        queueMicrotask(() => {
          if (!stack.length && onSheetMark() && !backPending) ourBack();
        });
      };
      const t = setTimeout(once, 1000);
      window.addEventListener('popstate', once);
    });
  };
}
