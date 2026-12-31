/**
 * 현장 화면: 층 탭 → 「사진 찍기」(핀 없이 계속 찍기, FastCapture) 또는 「핀 놓고 사진 찍기」.
 * 찍은 사진은 도면 아래 줄에 바로 보이고, 눌러서 나중에 「이 사진에 핀 놓기」를 할 수 있다(2026-12-16).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { countPinFiles, deletePhoto, deletePin, getPin, newId, onDbChange, pinPhoto, putPhotoInPin, putPin, updatePin, type PhotoTarget } from '../lib/db';
import { askMotionPermission, canLiveCamera } from '../lib/camera';
import { isUnplaced } from '../lib/floorPin';
import { afterPop } from '../lib/backGuard';
import { floorInText } from '../lib/floorNext';
import { loadLeave, saveLeave } from '../lib/leaveCheck';
import { savePhotoFilesKeep } from '../lib/savePhotos';
import { keepUnsavedPhotos, unsavedPhotoCount } from './UnsavedPhotos';
import { filledMeasures } from '../lib/record';
import { nextPinNumber } from '../lib/numbering';
import { isNoPlan, type Photo, type Pin, type ProjectData } from '../lib/types';
import { defaultPlace, locationLabel } from '../lib/record';
import { localPrior, onPriorChange, refreshPrior } from '../lib/sync/prior';
import { refreshFloors } from '../lib/sync/pull';
import { localPriorDocs, onPriorDocsChange, refreshPriorDocs, type PriorDoc } from '../lib/sync/priorDocs';
import { priorItemCodes } from '../lib/priorDocs';
import type { PriorItem, PriorList } from '../shared/sync-model';
import { go } from '../hooks';
import { ClassCover, FastCapture, FloorCover, PlaceCover, pinWord } from './FastCapture';
import { LeaveCheck, useServerView } from './LeaveCheck';
import { PanoShoot } from './PanoShoot';
import { PhotoViewer } from './PhotoViewer';
import { CAMERA_MARK, PinRecord, type SaveState } from './PinRecord';
import { PlanViewer } from './PlanViewer';
import { PriorDocViewer } from './PriorDocViewer';
import { lastFloor, takeShooting } from '../lib/lastFloor';
import { isLoggedIn } from '../lib/sync/auth';
import { SYNC } from '../lib/sync/config';
import { onSyncChange, projectSyncSummary, type SyncSummary } from '../lib/sync/uploader';
import { BottomSheet, confirmDialog, errorText, toast, useBackToClose } from './ui';

type Mode = { kind: 'view' } | { kind: 'floors' } | { kind: 'place' } | { kind: 'move'; pinId: string } | { kind: 'list' } | { kind: 'menu' } | { kind: 'prior' };

/** 「지난번 지적」 한 줄 글: 「3.2.2 · 정화조 청소 기록 없음」 */
const priorLine = (it: { tags: string[]; text: string }) => [it.tags.map((t) => t.split(' ')[0]).join(', '), it.text].filter(Boolean).join(' · ');

/** 사무실 화면에서 적은 지난번 지적(서버에서 받아 이 휴대폰에 둔 것 — 인터넷 없는 곳에서도 보임) */
function usePrior(pid: string): PriorList | null {
  const [prior, setPrior] = useState<PriorList | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => localPrior(pid).then((p) => alive && setPrior(p), () => {});
    load();
    const off = onPriorChange(load);
    // 현장 화면을 열 때 물어본다(30초 안에 물었으면 건너뜀). 글 몇 줄이라 모바일 데이터에서도 받는다
    refreshPrior(pid, 30_000);
    return () => {
      alive = false;
      off();
    };
  }, [pid]);
  return prior;
}

/** 사무실에서 올린 「지난 점검 <번호>」 그림(이 휴대폰에 받아 둔 것 — 인터넷 없는 곳에서도 보임, 2026-12-14) */
function usePriorDocs(pid: string, hasPrior: boolean): PriorDoc[] {
  const [docs, setDocs] = useState<PriorDoc[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => localPriorDocs(pid).then((d) => alive && setDocs(d), () => {});
    load();
    const off = onPriorDocsChange(load);
    // 지난번 지적이 있는 점검만(그림은 지적 줄 아래에만 보이고, 아직 서버에 없는 점검을 묻지 않게).
    // 현장 화면을 열 때 물어본다(3분 안에 물었으면 건너뜀). 새로 생긴·바뀐 그림만 받는다. 「지난번 지적」 목록을 열 때 한 번 더(30초)
    if (hasPrior) void refreshPriorDocs(pid, 3 * 60_000).then(load);
    return () => {
      alive = false;
      off();
    };
  }, [pid, hasPrior]);
  return docs;
}

/** 「사진」 뒤에 이어 적는 글 — 눕혔을 때는 「사진」을 빼고 이 글만 보인다(「사진 5장 중 0장 올…」로 잘리던 것) */
export interface UpLine {
  text: string;
  /** 메모까지 모두 올라갔나 */
  done: boolean;
}

/**
 * 이 집 사진이 사무실로 올라갔는지 한 줄(2026-12-31 평가 「층 화면 어디에도 없다」). 사진이 없으면 아무 말도 안 한다.
 * 세는 것은 집 목록과 같은 함수라 두 화면의 수가 늘 같다.
 */
export function useUpLine(pid: string, on: boolean): UpLine | null {
  const [line, setLine] = useState<UpLine | null>(null);
  useEffect(() => {
    if (!SYNC || !on) return;
    let alive = true;
    const text = (s: SyncSummary | null): UpLine | null => {
      if (!s?.photos) return null;
      if (!s.photosUp) return { text: `${s.photos}장 아직 안 올라감`, done: false };
      if (s.photosUp < s.photos) return { text: `${s.photos}장 중 ${s.photosUp}장 올라감`, done: false };
      return s.allUp ? { text: `${s.photos}장 모두 올라감`, done: true } : { text: `${s.photos}장 올라감 · 메모는 아직`, done: false };
    };
    // 점검 전체를 읽는 일이라, 읽는 중이면 끝난 뒤 한 번만 더 읽는다(사진 저장이 이 읽기를 기다리지 않게)
    let busy = false;
    let again = false;
    const load = (): void => {
      if (busy) return void (again = true);
      busy = true;
      again = false;
      void projectSyncSummary(pid)
        .then((s) => alive && setLine(text(s)), () => alive && setLine(null))
        .then(() => {
          busy = false;
          if (again && alive) load();
        });
    };
    load();
    const offs = [onSyncChange(load), onDbChange((id) => (!id || id === pid) && load())];
    return () => {
      alive = false;
      offs.forEach((off) => off());
      // 카메라에서 더 찍고 돌아왔을 때 앞의 「모두 올라감」이 잠깐 남지 않게
      setLine(null);
    };
  }, [pid, on]);
  return line;
}

/** 층이 이만큼 넘으면 탭이 화면 밖으로 밀린다 → 오른쪽에 「모든 층」을 붙박아 둔다 */
const TABS_FIT = 3;

/** 「모든 층」 — 카메라의 층 고르기 화면을 그대로 쓴다. 「뒤로」는 이 화면만 닫는다 */
function FloorPick(props: { data: ProjectData; currentId: string; onPick(id: string): void; onBack(): void }) {
  useBackToClose(true, props.onBack);
  const { view } = useServerView(props.data.project.id);
  return <FloorCover {...props} view={view} title="어느 층으로 갈까요?" />;
}

/** 아래 줄에 보일 사진 수(나머지는 크게 보기에서 넘겨 본다) */
const STRIP_MAX = 30;

export function FieldView(props: { data: ProjectData; sheetParam: string | null; pinParam: string | null }) {
  const { data } = props;
  const { project, sheets, pins, photos, audios } = data;
  // 주소에 층이 없을 때 처음 보인 층을 기억해 그 층에 머문다 — 사무실이 더 넣은 층이 앞에 들어와도 보던 도면이 바뀌지 않게(핀이 다른 층에 찍히지 않게)
  const shownId = useRef<string | null>(null);
  // 오늘 찍던 집이면 마지막에 사진을 찍은 층부터(「이어 찍기」). 화면을 연 때 한 번만 본다
  const resumeId = useMemo(() => lastFloor(photos, pins, sheets, Date.now())?.id, [project.id]);
  const byId = (id: string | null | undefined) => (id ? sheets.find((s) => s.id === id) : undefined);
  const sheet = byId(props.sheetParam) ?? byId(shownId.current) ?? byId(resumeId) ?? sheets[0];
  if (!props.sheetParam) shownId.current = sheet?.id ?? null;
  // 이 집을 받은 뒤 사무실이 더 넣은 도면·고친 층 이름을 들여온다(현장 화면을 열 때, 1분에 한 번까지 — 층이 아직 없는 집은 열 때마다)
  useEffect(() => {
    let here = true;
    void refreshFloors(project.id, sheets.length ? 60_000 : 0).then((n) => here && n > 0 && toast(`사무실에서 넣은 층 ${n}개를 받았어요.`));
    return () => void (here = false);
  }, [project.id]);
  // 찍는 사이 휴대폰이 앱을 꺼 버렸으면 찍던 층으로, 핀에 넣던 중이면 그 핀의 기록 창(「사진 더 찍기」)까지.
  // 카메라가 넣어 둔 「뒤로」 기록도 걷어 낸다
  useEffect(() => {
    const was = takeShooting((id) => !!byId(id));
    const at = was && byId(was.sheetId);
    const show = () => {
      if (!was || !at) return;
      if (at.id !== sheet?.id) go(`/p/${project.id}?sheet=${at.id}`, true);
      const pin = was.pinId ? pins.find((p) => p.id === was.pinId && p.sheetId === at.id && !isUnplaced(p)) : undefined;
      if (pin) setOpenPinId(pin.id);
      if (was.pano) setPano(at.id);
      if (was.waiting) toast(`앱이 꺼져서 마지막 사진 ${was.waiting}장이 저장되지 않았을 수 있어요. ${at.name} 사진을 확인해 주세요.`, true);
    };
    if (!(history.state as { liveCamera?: boolean } | null)?.liveCamera) return show();
    window.addEventListener('popstate', show, { once: true });
    history.back();
  }, [project.id]);
  const [mode, setMode] = useState<Mode>({ kind: 'view' });
  // 주소의 핀은 아래 효과가 주소에서 뺀 다음에 연다(먼저 열면 기록 창이 넣는 「뒤로」 기록 아래에 핀 주소가 남는다)
  const [openPinId, setOpenPinId] = useState<string | null>(null);
  const closeFailAt = useRef(0);
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);
  const stopRef = useRef<() => Promise<'ok' | 'error' | 'slow'>>(async () => 'ok');
  const [recBusy, setRecBusy] = useState(false);
  /** 기록 창에 적은 것이 저장됐는지(제목 옆에 보인다) */
  const [pinSaving, setPinSaving] = useState<SaveState>('saved');
  // 빠르게 두 번 톡 해도 핀이 하나만 생기게
  const placingBusy = useRef(false);
  const prior = usePrior(project.id);
  // 「지난번 지적」을 눌러 기록할 곳을 고르는 중(층을 바꿔도 이어짐)
  const [pendingPrior, setPendingPrior] = useState<PriorItem | null>(null);
  const priorDocs = usePriorDocs(project.id, !!prior && prior.items.length > 0);
  // 「지난 점검 사진 보기」로 보고 있는 지적
  const [priorShow, setPriorShow] = useState<PriorItem | null>(null);
  useEffect(() => {
    if (mode.kind === 'prior') void refreshPriorDocs(project.id, 30_000);
  }, [mode.kind, project.id]);
  const docsFor = (it: PriorItem) => {
    const codes = priorItemCodes(it);
    return priorDocs.filter((d) => codes.includes(d.code));
  };

  useEffect(() => {
    // 주소의 핀(앱이 다시 시작된 뒤 「그 핀 열기」)은 한 번만 쓴다 — 열고 나서 이 기록의 주소에서 핀을 빼 둔다.
    // 닫을 때 다른 주소로 옮기면 「뒤로」가 그 핀 주소로 돌아가 기록 창이 또 열린다(2026-12-19).
    // 주소를 듣는 곳(useRoute)에도 알려 핀 없는 주소로 맞춘다 — 같은 핀 주소로 다시 오면 또 열리게. 핀이 빠질 때 창을 닫지는 않는다.
    // 이 점검의 핀일 때만(다른 점검으로 넘어가는 첫 그림은 아직 앞 점검 자료라 그 핀이 없다 — 거기서 쓰면 새 점검에서 안 열림)
    if (!props.pinParam || !pins.some((p) => p.id === props.pinParam)) return;
    const [path, q = ''] = location.hash.split('?');
    const sp = new URLSearchParams(q);
    sp.delete('pin');
    const rest = sp.toString();
    history.replaceState(history.state, '', `${path}${rest ? `?${rest}` : ''}`);
    setOpenPinId(props.pinParam);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, [props.pinParam, project.id]);

  /** 바로 찍기(카메라가 화면 전체) — 처음 찍을 층과, 핀부터 찍었으면 그 핀 */
  const [capture, setCapture] = useState<{ sheetId: string; pin?: Pin } | null>(null);
  const upLine = useUpLine(project.id, !capture);
  /** 「360 촬영」 화면 */
  /** 「360 촬영」을 연 층 */
  const [pano, setPano] = useState<string | null>(null);
  /** 나가기 전 확인 화면. item = 그 화면에서 「지금 찍기」로 찍으러 간 항목(찍고 오면 「찍었어요」) */
  const [leaving, setLeaving] = useState(false);
  const leaveItem = useRef<string | null>(null);
  /** 아래 줄에서 크게 보는 사진 */
  const [showPhoto, setShowPhoto] = useState<string | null>(null);
  /** 크게 본 사진에 핀: 자리 누르기 → 분류 */
  const [pinning, setPinning] = useState<{ photo: string } | { pin: Pin } | null>(null);
  const camInput = useRef<HTMLInputElement>(null);
  const albumInput = useRef<HTMLInputElement>(null);
  /** 휴대폰 카메라 앱·앨범 사진이 갈 곳(고르는 창을 연 때의 층·핀) */
  const pickTo = useRef<PhotoTarget | null>(null);

  const photoCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of photos) m.set(p.pinId, (m.get(p.pinId) ?? 0) + 1);
    return m;
  }, [photos]);
  /** 층마다 사진 수(핀에 있는 것 + 층 사진) */
  const floorPhotos = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pins) m.set(p.sheetId, (m.get(p.sheetId) ?? 0) + (photoCount.get(p.id) ?? 0));
    return m;
  }, [pins, photoCount]);

  // 「층 사진」 묶음은 핀이 아니다 — 도면·목록·핀 수에서 뺀다
  const sheetPins = useMemo(() => (sheet ? pins.filter((p) => p.sheetId === sheet.id && !isUnplaced(p)) : []), [pins, sheet?.id]);
  /** 이 층에서 찍은 사진(나중에 찍은 것부터)과 그 사진이 든 핀 */
  const strip = useMemo(() => {
    if (!sheet) return [];
    const here = new Map(pins.filter((p) => p.sheetId === sheet.id).map((p) => [p.id, p]));
    return photos
      .filter((p) => here.has(p.pinId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((photo) => ({ photo, pin: here.get(photo.pinId)! }));
  }, [photos, pins, sheet?.id]);
  const noPlan = !!sheet && isNoPlan(sheet);
  const word = pinWord(sheet);
  // 층 사진 묶음은 기록 창으로 열지 않는다(옛 주소로 들어와도)
  const openPin = pins.find((p) => p.id === openPinId && !isUnplaced(p)) ?? null;
  const locationSuggestions = useMemo(
    () => Array.from(new Set(pins.map((p) => p.location.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko')),
    [pins],
  );

  // 「뒤로」 = 덮인 화면(자리 누르기·분류·나가기 전 확인)만 닫고 층 화면으로. 카메라로 넘어가도 이 기록은 남아 있다
  useBackToClose(!!pinning || leaving, () => {
    setPinning(null);
    setLeaving(false);
  });

  /** 지적에 적힌 층으로 옮기기 전에 있던 층. 「그만두기」는 그리로 돌아간다 — 5층을 찍던 분의 다음 사진이 1층에 들어가지 않게 */
  const cameFrom = useRef<string | null>(null);
  /** 카메라나 360 촬영에서 다른 층을 찍고 왔으면 그 층에 머문다 */
  const moveTo = (id: string) => {
    if (id === sheet.id) return;
    cameFrom.current = null;
    go(`/p/${project.id}?sheet=${id}`, true);
  };
  const selectSheet = (id: string) => {
    cameFrom.current = null;
    setMode(pendingPrior ? { kind: 'place' } : { kind: 'view' });
    go(`/p/${project.id}?sheet=${id}`, true);
  };
  /** 지적 글에 층이 적혀 있으면 그 층으로 함께 옮긴다 — 5층 도면에 옥상 핀을 놓지 않게(2026-12-31) */
  const startPrior = (it: PriorItem) => {
    const to = floorInText(it.text, sheets) ?? sheet;
    setPendingPrior(it);
    setMode(isNoPlan(to) ? { kind: 'view' } : { kind: 'place' });
    // 옮긴 채로 다른 지적을 또 골라도 처음 있던 층을 기억한다
    const from = (pendingPrior && cameFrom.current) || sheet.id;
    cameFrom.current = to.id === from ? null : from;
    if (to.id !== sheet.id) go(`/p/${project.id}?sheet=${to.id}`, true);
  };
  const stopPlacing = () => {
    setPendingPrior(null);
    setMode({ kind: 'view' });
    const back = cameFrom.current;
    cameFrom.current = null;
    if (back && sheets.some((s) => s.id === back)) go(`/p/${project.id}?sheet=${back}`, true);
  };
  // 고른 층 탭이 늘 보이게(층이 많은 건물)
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = tabsRef.current;
    const tab = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (box && tab) box.scrollLeft = tab.offsetLeft - (box.clientWidth - tab.offsetWidth) / 2;
  }, [sheet?.id, sheets.length, !!capture, pano]);
  const priorPins = (id: string) => pins.filter((p) => p.prior?.id === id).length;
  /** 이 휴대폰에서 기록한 지난번 지적 수 */
  const priorDone = prior?.items.filter((it) => priorPins(it.id) > 0).length ?? 0;

  if (!sheet) {
    return (
      <div class="page">
        <div class="topbar">
          <button class="back" type="button" onClick={() => go('/')}>
            ‹ 목록
          </button>
          <span class="title">{project.name}</span>
        </div>
        <div class="empty">
          <p>{project.pulledAt ? '사무실에서 아직 도면을 넣지 않은 집이에요. 사무실에서 넣은 뒤 이 집을 다시 열면 들어와요. 급하면 여기서 직접 넣거나 「도면 없는 곳」을 더해 찍을 수 있어요.' : '아직 도면이 없어요. 층별 평면도 그림이나 PDF를 넣어 주세요.'}</p>
        </div>
        <div class="bottombar">
          <div class="inner">
            <button class="btn btn-primary" type="button" onClick={() => go(`/p/${project.id}/sheets`)}>
              도면 넣기
            </button>
          </div>
        </div>
      </div>
    );
  }

  const placePin = async (x: number, y: number) => {
    if (placingBusy.current) return;
    placingBusy.current = true;
    setMode({ kind: 'view' });
    try {
      const now = Date.now();
      const pin: Pin = {
        id: newId(),
        projectId: project.id,
        sheetId: sheet.id,
        number: nextPinNumber(pins, sheet.id),
        x,
        y,
        location: '',
        memo: '',
        // 층 이름으로 세움터 위치 낱말을 미리 골라 둔다(바꿀 수 있음)
        place: defaultPlace(sheet.name),
        // 「지난번 지적」에서 시작 — 그 항목이 이 기록 사진에 붙는다(사무실 화면에서 뺄 수 있음)
        ...(pendingPrior ? { prior: { id: pendingPrior.id, tags: [...pendingPrior.tags], text: pendingPrior.text } } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await putPin(pin);
      setPendingPrior(null);
      cameFrom.current = null;
      // 핀을 찍었으면 바로 카메라(핀 → 사진 → 다음 핀). 카메라를 못 쓰는 휴대폰이면 예전처럼 기록 창
      leaveItem.current = null;
      if (canLiveCamera()) setCapture({ sheetId: sheet.id, pin });
      else setOpenPinId(pin.id);
    } catch (e) {
      toast(`핀을 저장하지 못했어요. ${errorText(e)}`, true);
    } finally {
      placingBusy.current = false;
    }
  };

  const clearMark = () => {
    try {
      sessionStorage.removeItem(CAMERA_MARK);
    } catch {
      /* 무시 */
    }
  };
  /** 휴대폰 카메라 앱·앨범 열기 — 누른 그 자리에서 바로 열어야 열린다 */
  const openPicker = (to: PhotoTarget, camera: boolean, item: string | null = null) => {
    pickTo.current = to;
    leaveItem.current = item;
    if (camera) {
      const s = sheets.find((x) => x.id === to.sheetId) ?? sheet;
      try {
        sessionStorage.setItem(CAMERA_MARK, JSON.stringify({ projectId: project.id, sheetId: to.sheetId, pinId: to.pinId ?? '', label: s.name, at: Date.now() }));
      } catch {
        /* 저장 못 해도 사진 찍기는 계속 */
      }
    }
    (camera ? camInput : albumInput).current?.click();
  };
  const onFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    const to = pickTo.current;
    if (!files.length || !to) {
      leaveItem.current = null;
      clearMark();
      return;
    }
    try {
      // 한 장이라도 저장하지 못하면 사진을 버리지 않고 「저장 못 한 사진」 창에 넘긴다(다시 저장·휴대폰에 내려받기)
      const r = await savePhotoFilesKeep(files, to);
      const n = r.saved;
      markLeaveItem(n);
      if (r.unsaved.length) keepUnsavedPhotos(r, clearMark);
      else clearMark();
      if (n || !r.unsaved.length) toast(n ? `${sheets.find((s) => s.id === to.sheetId)?.name ?? ''} 사진 ${n}장 저장됨` : '사진 파일이 아니에요.', !n);
    } catch (err) {
      toast(errorText(err), true);
    }
  };
  const startCapture = (sheetId: string = sheet.id, item: string | null = null) => {
    askMotionPermission();
    leaveItem.current = item;
    if (canLiveCamera()) setCapture({ sheetId });
    else openPicker({ sheetId }, true, item);
  };
  /** 「지금 찍기」로 나가서 사진을 찍고 왔으면 그 항목은 「찍었어요」 */
  const markLeaveItem = (saved: number) => {
    const id = leaveItem.current;
    leaveItem.current = null;
    if (!id || !saved) return;
    const st = loadLeave(project.id);
    saveLeave(project.id, { ...st, answers: { ...st.answers, [id]: 'done' } });
  };
  /** 점검 목록으로. 찍은 사진이 있으면 나가기 전에 한 번 여쭌다 */
  const leave = () => {
    if (photos.length > 0 && !loadLeave(project.id).doneAt) setLeaving(true);
    else go('/');
  };

  /** 이미 찍은 층 사진에 핀 */
  const pinThis = async (job: () => Promise<Pin | undefined>, classify: boolean) => {
    if (placingBusy.current) return;
    placingBusy.current = true;
    try {
      const p = await job();
      setShowPhoto(null);
      if (!p) {
        setPinning(null);
        toast('이 사진은 이미 옮겨졌거나 지워졌어요.', true);
        return;
      }
      if (classify) setPinning({ pin: p });
      else {
        setPinning(null);
        toast(`핀 ${p.number}에 넣었어요`);
      }
    } catch (e) {
      toast(`핀을 저장하지 못했어요. 사진은 그대로 있어요. ${errorText(e)}`, true);
    } finally {
      placingBusy.current = false;
    }
  };
  const removePhoto = async (p: Photo) => {
    const ok = await confirmDialog({ title: '이 사진을 지울까요?', message: '지운 사진은 되돌릴 수 없어요.', confirmLabel: '사진 지우기', danger: true });
    if (!ok) return;
    await deletePhoto(p.id);
    setShowPhoto(null);
    toast('사진을 지웠어요');
  };

  const movePin = async (pinId: string, x: number, y: number) => {
    if (placingBusy.current) return;
    placingBusy.current = true;
    setMode({ kind: 'view' });
    try {
      await updatePin(pinId, { x, y });
      toast('핀을 옮겼어요');
    } finally {
      placingBusy.current = false;
    }
  };

  /**
   * 기록 창 닫기(위 「닫기」·바깥 누름·아래 「저장하고 닫기」 모두): 기다리던 저장·녹음을 마치고 닫은 뒤,
   * 기기에 실제로 저장된 것을 알려 준다(2026-12-14 사장님 「저장을 안 누르니까 입력이 된지 모르겠어」).
   */
  const closePin = async () => {
    const id = openPinId;
    const res = await stopRef.current();
    // 저장이 실패하면 닫지 않는다(적은 글이 화면에 남아 있게 — 알림은 기록 창이 띄움).
    // 다만 10초 안에 또 실패하면(저장 공간이 찼을 때 등) 「그래도 닫기」를 묻는다 — 안 그러면 「뒤로」까지 막혀 나갈 길이 없다(2026-12-19)
    if (res === 'error') {
      const again = Date.now() - closeFailAt.current < 10_000;
      closeFailAt.current = Date.now();
      if (!again) return;
      const ok = await confirmDialog({
        title: '저장하지 못했어요',
        message: '적은 내용이 이 휴대폰에 저장되지 않았어요. 그래도 닫으면 저장 못 한 글이 사라질 수 있어요. 휴대폰 저장 공간이 꽉 찼는지 봐 주세요.',
        confirmLabel: '그래도 닫기',
        cancelLabel: '다시 해 보기',
        danger: true,
      });
      if (!ok) return;
      closeFailAt.current = 0;
      setOpenPinId(null);
      return;
    }
    closeFailAt.current = 0;
    // 앨범 사진 저장이 일부 실패해 「저장 못 한 사진」 창이 같은 때에 떴으면 기록 창은 그대로 둔다
    // (그 창의 「뒤로」 기록과 이 칸이 걷어 내는 기록이 엇갈려 그 창이 처음부터 「버리기」 확인으로 열리지 않게 — 2026-12-19 검토)
    if (unsavedPhotoCount() > 0) return;
    setOpenPinId(null);
    if (!id || res === 'slow') return;
    try {
      const p = await getPin(id);
      if (!p) return;
      const { photos: nPhoto, audios: nAudio } = await countPinFiles(id);
      const label = `${word} ${p.number}번`;
      const other = !!p.memo.trim() || !!p.parts?.length || (!!p.method && p.method !== 'direct') || !!p.reason?.trim() || filledMeasures(p).length > 0;
      const loc = p.location.trim();
      if (!nPhoto && !nAudio && !loc && !other) toast(`${label}은 아직 비어 있어요 — 사진·메모가 없어요`);
      else toast(`${label} 저장됨 — 사진 ${nPhoto}장${nAudio ? ` · 녹음 ${nAudio}개` : ''}${loc ? ` · ${loc}` : ''}`);
    } catch {
      /* 알림만 못 띄움 — 저장은 이미 끝남 */
    }
  };

  const removePin = async (pin: Pin) => {
    const nPhoto = photoCount.get(pin.id) ?? 0;
    const nAudio = audios.filter((a) => a.pinId === pin.id).length;
    // 사진은 층 사진으로 돌아간다(2026-12-16 — 핀을 잘못 찍어도 사진을 잃지 않게)
    const lost = ['위치 이름·분류·메모', nAudio ? `녹음 ${nAudio}개` : ''].filter(Boolean).join('와 ');
    const ok = await confirmDialog({
      title: `${word} ${pin.number}번을 지울까요?`,
      message: `${lost}는 지워지고 되돌릴 수 없어요.${nPhoto ? ` 사진 ${nPhoto}장은 지워지지 않고 ${sheet.name} 사진에 남아요.` : ''}`,
      confirmLabel: `${word} 지우기`,
      danger: true,
    });
    if (!ok) return;
    await stopRef.current();
    await deletePin(pin.id);
    setOpenPinId(null);
    toast(`${word} ${pin.number}번을 지웠어요${nPhoto ? ` — 사진 ${nPhoto}장은 남아 있어요` : ''}`);
  };

  const hint =
    mode.kind === 'place' ? (pendingPrior ? '지난번 지적이 있는 곳을 도면에서 누르세요' : '핀을 놓을 곳을 도면에서 누르세요') : mode.kind === 'move' ? '핀을 옮길 곳을 도면에서 누르세요' : photos.length + pins.length === 0 ? '두 손가락으로 키우고 줄일 수 있어요' : undefined;

  const sayAbove = (mode.kind === 'place' || mode.kind === 'move') && !pendingPrior && !!prior?.items.length;

  // 카메라 화면과 층 화면이 바뀌어도 이 두 칸은 그대로 있어야 한다(휴대폰 카메라 앱에서 돌아온 사진을 받는 칸)
  const inputs = (
    <>
      <input ref={camInput} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} onCancel={() => (clearMark(), (leaveItem.current = null))} data-testid="floor-camera-input" />
      <input ref={albumInput} type="file" accept="image/*" multiple hidden onChange={onFiles} data-testid="floor-album-input" />
    </>
  );
  if (capture)
    return (
      <>
      {inputs}
      <FastCapture
        data={data}
        start={capture}
        onClose={(sheetId, n) => {
          setCapture(null);
          markLeaveItem(n);
          moveTo(sheetId);
          if (n) toast(`사진 ${n}장 저장됨`);
        }}
        onFallback={(to) => {
          openPicker(to, true, leaveItem.current);
          setCapture(null);
          moveTo(to.sheetId);
        }}
      />
      </>
    );

  if (pano)
    return (
      <PanoShoot
        data={data}
        startId={pano}
        onClose={(sheetId) => {
          setPano(null);
          moveTo(sheetId);
        }}
      />
    );

  const shown = showPhoto ? strip.findIndex((x) => x.photo.id === showPhoto) : -1;
  return (
    <>
    {inputs}
    <div class="field-screen">
      <div class="topbar">
        <button class="back" type="button" onClick={leave} aria-label="점검 목록으로">
          ‹ 목록
        </button>
        <span class="title">
          {project.name}
          {upLine && (
            <span class={`title-sub num${upLine.done ? '' : ' wait'}`} data-testid="field-up">
              <span class="tall-only">사진 </span>
              {upLine.text}
            </span>
          )}
        </span>
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => setMode({ kind: 'menu' })}>
          메뉴
        </button>
      </div>
      <div class="floor-bar">
      <div class="tabs" role="tablist" aria-label="층" ref={tabsRef}>
        {sheets.map((s) => {
          const n = floorPhotos.get(s.id) ?? 0;
          return (
            <button key={s.id} class="tab" role="tab" type="button" aria-selected={s.id === sheet.id} onClick={() => selectSheet(s.id)}>
              {s.name}
              {n > 0 && (
                <span class="count num">{n}장</span>
              )}
            </button>
          );
        })}
      </div>
      {sheets.length > TABS_FIT && (
        <button class="tab floor-all" type="button" data-testid="all-floors" onClick={() => setMode({ kind: 'floors' })}>
          모든 층
        </button>
      )}
      </div>
      {/* 핀 놓을 자리를 고르는 동안에는 이 칸에 안내를 적는다 — 칸을 없애면 누르려던 도면이 위로 움직인다 */}
      {sayAbove && <p class="prior-strip say">{hint}</p>}
      {prior && prior.items.length > 0 && !pendingPrior && !sayAbove && (
        <button class="prior-strip" type="button" data-testid="prior-strip" onClick={() => setMode({ kind: 'prior' })}>
          <span>
            <span class="tall-only">건물 전체 </span>지난번 지적 <strong class="num">{prior.items.length}개</strong>
            {priorDone ? <span class="num"> 중 {priorDone}개 기록함</span> : ' 보기'}
          </span>
          <span class="go chev">›</span>
        </button>
      )}
      {pendingPrior && (
        <p class="prior-pending" data-testid="prior-pending">
          <strong>지난번 지적</strong> {priorLine(pendingPrior)}
          {sheets.length > 1 && <span class="cap">다른 층이면 위에서 층을 바꾸세요</span>}
        </p>
      )}
      {noPlan ? (
        <div class="noplan-list">
          {sheetPins.length === 0 ? (
            <div class="noplan-box">
              <p style="margin:0">도면 없는 곳이에요. 「사진 찍기」로 바로 찍고, 적을 것이 있으면 「기록 더하고 찍기」를 눌러 주세요.</p>
            </div>
          ) : (
            <ul class="list">
              {sheetPins.map((p) => (
                <li key={p.id}>
                  <button class="row-btn" type="button" onClick={() => setOpenPinId(p.id)}>
                    <span class={`pin${(photoCount.get(p.id) ?? 0) > 0 ? '' : ' nophoto'}`} style="position:static;margin:0;flex:none">
                      {p.number}
                    </span>
                    <span class="main">
                      <span class="name">{locationLabel(p) || '위치 이름 없음'}</span>
                      <span class="sub">
                        사진 {photoCount.get(p.id) ?? 0}장{p.memo ? ` · ${p.memo.split('\n')[0]}` : ''}
                      </span>
                    </span>
                    <span class="go">열기 ›</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
      <div class="plan-wrap">
        <PlanViewer
          label={`${sheet.name} 도면`}
          src={blobUrl(`sheet:${sheet.id}:${sheet.width}x${sheet.height}`, sheet.blob)}
          width={sheet.width}
          height={sheet.height}
          resetKey={sheet.id}
          pins={sheetPins.map((p) => ({ id: p.id, number: p.number, x: p.x, y: p.y, hasPhoto: (photoCount.get(p.id) ?? 0) > 0 }))}
          selectedId={openPinId}
          movingId={mode.kind === 'move' ? mode.pinId : null}
          placing={mode.kind === 'place' || mode.kind === 'move'}
          onPlace={(x, y) => (mode.kind === 'move' ? movePin(mode.pinId, x, y) : placePin(x, y))}
          onPinTap={(id) => setOpenPinId(id)}
          focus={focus}
          hint={sayAbove ? undefined : hint}
          asking={mode.kind === 'place' || mode.kind === 'move'}
        />
      </div>
      )}
      {mode.kind !== 'place' && mode.kind !== 'move' && (strip.length > 0 || sheetPins.length > 0) && (
        <div class="photo-strip">
          <button class="strip-head" type="button" data-testid="strip-head" onClick={() => setMode({ kind: 'list' })}>
            <span>
              사진 <strong class="num">{strip.length}장</strong> · {word} <strong class="num">{sheetPins.length}개</strong>
            </span>
            <span class="go">모두 보기 ›</span>
          </button>
          {strip.length > 0 && (
            <div class="strip-row" role="group" aria-label={`${sheet.name} 사진`}>
              {strip.slice(0, STRIP_MAX).map(({ photo, pin }) => (
                <button key={photo.id} type="button" class="thumb" onClick={() => setShowPhoto(photo.id)} aria-label={isUnplaced(pin) ? '사진 크게 보기' : `${word} ${pin.number} 사진 크게 보기`}>
                  <img src={blobUrl(`thumb:${photo.id}`, photo.thumb)} alt="" loading="lazy" />
                  {!isUnplaced(pin) && <span class="n num pin-n">{pin.number}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {/* 눕혔을 때는 안내가 도면 위쪽 방을 덮지 않게 오른쪽 빈자리에 */}
      {!noPlan && hint && !sayAbove && <p class={`say-side${mode.kind === 'place' || mode.kind === 'move' ? ' ask' : ''}`}>{hint}</p>}
      <div class={`field-bottom${mode.kind === 'place' || mode.kind === 'move' || pendingPrior ? '' : ' stack'}`}>
        {noPlan && pendingPrior ? (
          <>
            <button class="btn btn-secondary" type="button" onClick={stopPlacing}>
              그만두기
            </button>
            <button class="btn btn-primary" type="button" onClick={() => placePin(0.5, 0.5)}>
              여기에 기록 더하기
            </button>
          </>
        ) : mode.kind === 'place' || mode.kind === 'move' ? (
          <button class="btn btn-secondary btn-block" type="button" onClick={stopPlacing}>
            그만두기
          </button>
        ) : (
          <>
            <button class="btn btn-primary btn-big" type="button" data-testid="capture-start" onClick={() => startCapture()}>
              사진 찍기
            </button>
            <div class="field-two">
              <button class="btn btn-secondary" type="button" onClick={() => (noPlan ? void placePin(0.5, 0.5) : setMode({ kind: 'place' }))}>
                {noPlan ? '기록 더하고 찍기' : '핀 놓고 사진 찍기'}
              </button>
              <button class="btn btn-secondary" type="button" data-testid="pano-start" onClick={() => setPano(sheet.id)}>
                360 촬영
              </button>
            </div>
          </>
        )}
      </div>

      {shown >= 0 && !pinning && (
        <PhotoViewer
          key={showPhoto}
          items={strip.map(({ photo, pin }) => ({ photo, fileName: `${sheet.name}${isUnplaced(pin) ? ' 사진' : ` · ${word} ${pin.number}`}` }))}
          start={shown}
          onClose={() => setShowPhoto(null)}
          onDelete={removePhoto}
          action={(ph) => {
            const pin = strip.find((x) => x.photo.id === ph.id)?.pin;
            if (!pin) return null;
            if (!isUnplaced(pin))
              return {
                label: `${word} ${pin.number} 열기`,
                run: () => {
                  setShowPhoto(null);
                  setMode({ kind: 'view' });
                  setOpenPinId(pin.id);
                },
              };
            return noPlan
              ? { label: '이 사진 기록하기', run: () => (setMode({ kind: 'view' }), void pinThis(() => pinPhoto(ph.id, { x: 0.5, y: 0.5 }), true)) }
              : { label: '이 사진에 핀 놓기', run: () => (setMode({ kind: 'view' }), setPinning({ photo: ph.id })) };
          }}
        />
      )}
      {pinning && 'photo' in pinning && (
        <PlaceCover
          sheet={sheet}
          pins={sheetPins}
          thumb={(() => {
            const ph = photos.find((p) => p.id === pinning.photo);
            return ph ? blobUrl(`thumb:${ph.id}`, ph.thumb) : null;
          })()}
          onPlace={(x, y) => void pinThis(() => pinPhoto(pinning.photo, { x, y }), true)}
          onInto={(id) => void pinThis(() => putPhotoInPin(pinning.photo, id), false)}
          onBack={() => setPinning(null)}
        />
      )}
      {pinning && 'pin' in pinning && (
        <ClassCover
          key={pinning.pin.id}
          pin={pins.find((p) => p.id === pinning.pin.id) ?? pinning.pin}
          title={`${sheet.name} · ${word} ${pinning.pin.number}`}
          doneLabel="저장하고 닫기"
          fromPlan
          onDone={() => setPinning(null)}
        />
      )}

      {mode.kind === 'floors' && (
        <FloorPick
          data={data}
          currentId={sheet.id}
          onPick={(id) => (id === sheet.id ? setMode(pendingPrior ? { kind: 'place' } : { kind: 'view' }) : selectSheet(id))}
          onBack={() => setMode(pendingPrior ? { kind: 'place' } : { kind: 'view' })}
        />
      )}

      {leaving && (
        <LeaveCheck
          data={data}
          prior={prior}
          currentId={sheet.id}
          up={upLine}
          onShoot={(item, sheetId) => startCapture(sheetId, item)}
          onPrior={() => {
            setLeaving(false);
            setMode({ kind: 'prior' });
          }}
          onBack={() => setLeaving(false)}
          onLeave={() => go('/')}
        />
      )}

      {openPin && (
        <BottomSheet
          title={
            <>
              {sheet.name} · {word} {openPin.number} <span class={`cap head-state${pinSaving === 'failed' ? ' failed' : ''}`}>{recBusy ? '녹음 중' : pinSaving === 'saved' ? '✓ 저절로 저장됨' : pinSaving === 'saving' ? '저장하는 중…' : '저장 못 함'}</span>
            </>
          }
          onClose={closePin}
          // 눕히면 아래 붙박이 단추가 화면의 4분의 1을 차지해 적을 칸이 안 보인다 → 위 단추 하나로
          closeLabel={
            <>
              <span class="tall-only">{recBusy ? '멈추고 닫기' : '닫기'}</span>
              <span class="wide-only">{recBusy ? '녹음 멈추고 저장하고 닫기' : '저장하고 닫기'}</span>
            </>
          }
          foot={
            // 「저장하고 닫기」 — 내려가지 않아도 늘 보이게 붙박아 둔다. 사진을 찍은 뒤에는 주 단추(사진 찍기는 보조로)
            <button class={`btn ${(photoCount.get(openPin.id) ?? 0) > 0 ? 'btn-primary' : 'btn-secondary'} btn-block btn-big`} type="button" data-testid="pin-save" onClick={() => void closePin()}>
              {recBusy ? '녹음 멈추고 저장하고 닫기' : '저장하고 닫기'}
            </button>
          }
        >
          <PinRecord
            key={openPin.id}
            pin={openPin}
            sheet={sheets.find((s) => s.id === openPin.sheetId) ?? sheet}
            photos={photos.filter((p) => p.pinId === openPin.id)}
            audios={audios.filter((a) => a.pinId === openPin.id)}
            locationSuggestions={locationSuggestions}
            registerStop={(fn) => (stopRef.current = fn)}
            onBusyChange={setRecBusy}
            onSaving={setPinSaving}
          />
          <div class="btn-row" style="margin-top:32px">
            {!noPlan && (
              <button
                class="btn btn-secondary"
                type="button"
                onClick={async () => {
                  await stopRef.current();
                  const id = openPin.id;
                  setOpenPinId(null);
                  setMode({ kind: 'move', pinId: id });
                }}
              >
                핀 위치 옮기기
              </button>
            )}
            <button class="btn btn-danger" type="button" onClick={() => removePin(openPin)}>
              {word} 지우기
            </button>
          </div>
        </BottomSheet>
      )}

      {mode.kind === 'list' && (
        <BottomSheet title={`${sheet.name} 사진 ${strip.length}장 · ${word} ${sheetPins.length}개`} onClose={() => setMode({ kind: 'view' })}>
          {/* 「사진 N장 · 모두 보기」로 왔는데 핀 목록만 있고 사진이 없었다(2026-12-31) — 핀 목록 아래에 사진을 모두 */}
          {sheetPins.length > 0 && (
            <ul class="list">
              {sheetPins.map((p) => (
                <li key={p.id}>
                  <button
                    class="row-btn"
                    type="button"
                    onClick={() => {
                      setMode({ kind: 'view' });
                      setFocus({ id: p.id, nonce: Date.now() });
                      setOpenPinId(p.id);
                    }}
                  >
                    <span class="pin" style="position:static;margin:0;flex:none">
                      {p.number}
                    </span>
                    <span class="main">
                      <span class="name">{locationLabel(p) || '위치 이름 없음'}</span>
                      <span class="sub">
                        사진 {photoCount.get(p.id) ?? 0}장{p.memo ? ` · ${p.memo.split('\n')[0]}` : ''}
                      </span>
                    </span>
                    <span class="go">열기 ›</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {strip.length > 0 && (
            <>
              <p class="cap" style="margin:16px 0 0">
                사진을 누르면 크게 보고 지울 수 있어요.
              </p>
              <div class="thumbs fill" data-testid="floor-photos-all">
                {strip.map(({ photo, pin }) => (
                  <button key={photo.id} type="button" class="thumb" onClick={() => setShowPhoto(photo.id)} aria-label={isUnplaced(pin) ? '사진 크게 보기' : `${word} ${pin.number} 사진 크게 보기`}>
                    <img src={blobUrl(`thumb:${photo.id}`, photo.thumb)} alt="" loading="lazy" />
                    {!isUnplaced(pin) && <span class="n num pin-n">{pin.number}</span>}
                  </button>
                ))}
              </div>
            </>
          )}
          <button class="btn btn-secondary btn-block" style="margin-top:20px" type="button" onClick={() => openPicker({ sheetId: sheet.id }, false)}>
            앨범에서 사진 넣기
          </button>
          {sheetPins.length > 0 && <p class="field-note">{word}은 「열기」를 눌러 맨 아래에서 지워요. {word}을 지워도 사진은 남아요.</p>}
        </BottomSheet>
      )}

      {mode.kind === 'prior' && prior && (
        <BottomSheet title={`지난번 지적 ${prior.items.length}개`} onClose={() => setMode({ kind: 'view' })}>
          <p class="field-note" style="margin-top:0">
            다시 확인할 지적을 누르고 {noPlan ? '사진을 찍으세요.' : '도면에서 그 자리를 누르세요.'}
            {prior.items.some((it) => docsFor(it).length > 0) && ' 「지난 점검 사진 보기」로 지난 보고서의 사진·위치를 볼 수 있어요.'}
          </p>
          <ul class="list">
            {prior.items.map((it) => {
              const n = priorPins(it.id);
              const shown = docsFor(it);
              return (
                <li key={it.id}>
                  <button
                    class="row-btn"
                    type="button"
                    data-testid="prior-item"
                    onClick={() => startPrior(it)}
                  >
                    <span class="main">
                      <span class="name">{it.text || it.tags.join(', ')}</span>
                      {it.tags.length > 0 && <span class="sub">{it.tags.map((t) => t.split(' ')[0]).join(', ')}</span>}
                      {n > 0 && <span class="done num">✓ 이 휴대폰에서 기록함{n > 1 ? ` ${n}개` : ''}</span>}
                    </span>
                    <span class={`go${n ? ' again' : ''}`}>
                      {floorInText(it.text, sheets) && <span class="go-floor">{floorInText(it.text, sheets)!.name}에서</span>}
                      {n ? '더 기록' : '기록하기'} ›
                    </span>
                  </button>
                  {shown.length > 0 && (
                    <button class="link prior-photos" type="button" data-testid="prior-photos" onClick={() => setPriorShow(it)}>
                      지난 점검 사진 보기 ›
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </BottomSheet>
      )}

      {priorShow && (
        <PriorDocViewer
          pid={project.id}
          title={priorLine(priorShow)}
          docs={docsFor(priorShow)}
          onClose={() => setPriorShow(null)}
          onRecord={() => {
            afterPop(() => startPrior(priorShow));
            setPriorShow(null);
          }}
        />
      )}

      {mode.kind === 'menu' && (
        <FieldMenu
          pid={project.id}
          pulled={!!project.pulledAt}
          onLeaveCheck={() => {
            setMode({ kind: 'view' });
            setLeaving(true);
          }}
          onClose={() => setMode({ kind: 'view' })}
        />
      )}
    </div>
    </>
  );
}

function MenuRow(props: { name: string; sub: string; danger?: boolean; onClick(): void }) {
  return (
    <li>
      <button class="row-btn" type="button" onClick={props.onClick}>
        <span class="main">
          <span class="name" style={props.danger ? 'color:var(--danger)' : undefined}>
            {props.name}
          </span>
          <span class="sub">{props.sub}</span>
        </span>
        <span class="go chev">›</span>
      </button>
    </li>
  );
}

/** 현장에서 쓰는 두 가지만 먼저. 로그인한 휴대폰은 사진이 저절로 올라가므로 「PC로 보내기」 같은 것은 접어 둔다 */
function FieldMenu(props: { pid: string; pulled: boolean; onLeaveCheck(): void; onClose(): void }) {
  const auto = !!SYNC && isLoggedIn();
  const [more, setMore] = useState(!auto);
  const to = (path: string) => () => go(path);
  return (
    <BottomSheet title="메뉴" onClose={props.onClose}>
      <ul class="list">
        <MenuRow name="나가기 전 확인" sub="사진 없는 층과 꼭 찍어야 할 열 가지를 봐요" onClick={props.onLeaveCheck} />
        {props.pulled ? (
          <MenuRow name="층 더하기" sub="도면 없는 곳이나 새 도면을 더해요. 층 이름은 사무실 화면에서 고쳐요" onClick={to(`/p/${props.pid}/sheets`)} />
        ) : (
          <MenuRow name="도면 넣기·고치기" sub="층 추가, 층 이름 고치기, 순서 바꾸기" onClick={to(`/p/${props.pid}/sheets`)} />
        )}
        {more && (
          <>
            <MenuRow name="PC로 보내기" sub="기록 전체를 파일 하나로 만들어 PC로 옮겨요" onClick={to(`/p/${props.pid}/send`)} />
            <MenuRow name="기록 전체 보기·내려받기" sub="사진·표·핀 평면도를 이 기기에 내려받아요" onClick={to(`/p/${props.pid}/office`)} />
            <MenuRow name="이 점검 지우기" sub="이 휴대폰에서 이 점검을 지워요(지우기 전에 한 번 더 물어요)" danger onClick={to(`/?del=${encodeURIComponent(props.pid)}`)} />
          </>
        )}
      </ul>
      {!more && (
        <button class="link" type="button" onClick={() => setMore(true)}>
          그 밖의 기능 ▾
        </button>
      )}
    </BottomSheet>
  );
}
