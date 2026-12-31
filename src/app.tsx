import { useEffect } from 'preact/hooks';
import { releaseUrls } from './lib/browser';
import { go, useProjectData, useRoute } from './hooks';
import { FieldView } from './components/FieldView';
import { Home } from './components/Home';
import { OfficeView } from './components/OfficeView';
import { SendView } from './components/SendView';
import { SheetManager } from './components/SheetManager';
import { DashList, DashProject, DashSetup } from './components/Dashboard';
import { Login } from './components/Login';
import { BusyHost, ConfirmHost, ToastHost, confirmDialog } from './components/ui';
import { UnsavedPhotosHost } from './components/UnsavedPhotos';
import { startSync } from './lib/sync/uploader';
import { CAMERA_MARK } from './components/PinRecord';

export function App(props: { updateReady: boolean; onUpdate(): void }) {
  const route = useRoute();
  useCameraRestartCheck();
  // 서버 설정이 있으면 와이파이에서 저절로 올리기 시작(없으면 아무것도 안 함)
  useEffect(() => startSync(), []);
  return (
    <>
      {route.name === 'home' ? (
        <Home updateReady={props.updateReady} onUpdate={props.onUpdate} />
      ) : route.name === 'login' ? (
        <Login back={route.params.get('back') ?? undefined} />
      ) : route.name === 'dash' ? (
        <DashList query={route.params.toString()} updateReady={props.updateReady} onUpdate={props.onUpdate} />
      ) : route.name === 'dashProject' ? (
        <DashProject pid={route.projectId!} />
      ) : route.name === 'dashSetup' ? (
        <DashSetup key={route.projectId} pid={route.projectId!} />
      ) : (
        <ProjectRoute />
      )}
      <ToastHost />
      <ConfirmHost />
      <UnsavedPhotosHost />
      <BusyHost />
    </>
  );
}

/**
 * 카메라를 여는 동안 휴대폰이 메모리가 모자라 브라우저를 껐다가 다시 연 경우,
 * 방금 찍은 사진이 저장되지 않았을 수 있다 → 알려 주고 그 핀으로 데려간다.
 */
function useCameraRestartCheck() {
  useEffect(() => {
    let mark: { projectId: string; sheetId: string; pinId: string; label: string; at: number } | null = null;
    try {
      const raw = sessionStorage.getItem(CAMERA_MARK);
      sessionStorage.removeItem(CAMERA_MARK);
      mark = raw ? JSON.parse(raw) : null;
    } catch {
      mark = null;
    }
    if (!mark || Date.now() - mark.at > 30 * 60 * 1000) return;
    const m = mark;
    confirmDialog({
      title: '방금 찍은 사진을 확인해 주세요',
      message: `카메라를 쓰는 동안 앱이 다시 시작됐어요. ${m.label}에 사진이 들어갔는지 확인하고, 없으면 다시 찍어 주세요.`,
      confirmLabel: m.pinId ? '그 핀 열기' : '그 층 열기',
      cancelLabel: '닫기',
    }).then((ok) => {
      if (ok) go(`/p/${m.projectId}?sheet=${m.sheetId}${m.pinId ? `&pin=${m.pinId}` : ''}`);
    });
  }, []);
}

function ProjectRoute() {
  const route = useRoute();
  const { data } = useProjectData(route.projectId);
  // 다른 점검으로 옮기면 그림 주소를 정리해 메모리를 돌려준다
  useEffect(() => () => releaseUrls(), [route.projectId]);
  if (data === undefined) return <p class="empty">불러오는 중…</p>;
  if (data === null)
    return (
      <div class="page">
        <p class="empty">이 기기에 없는 점검이에요. 지워졌거나 다른 기기에서 만든 점검일 수 있어요.</p>
        <button class="btn btn-secondary btn-block" type="button" onClick={() => go('/')}>
          처음 화면으로
        </button>
      </div>
    );
  const sheet = route.params.get('sheet');
  switch (route.name) {
    case 'sheets':
      return <SheetManager data={data} />;
    case 'send':
      return <SendView data={data} />;
    case 'office':
      return <OfficeView data={data} sheetParam={sheet} />;
    default:
      return <FieldView data={data} sheetParam={sheet} pinParam={route.params.get('pin')} />;
  }
}
