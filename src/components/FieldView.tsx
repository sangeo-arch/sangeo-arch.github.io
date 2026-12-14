/** 현장 화면: 층 탭 → 도면(확대·축소) → 「핀 찍기」 → 핀 기록. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { countPinFiles, deletePin, getPin, newId, putPin, updatePin } from '../lib/db';
import { filledMeasures } from '../lib/record';
import { nextPinNumber } from '../lib/numbering';
import { isNoPlan, type Pin, type ProjectData } from '../lib/types';
import { defaultPlace, locationLabel } from '../lib/record';
import { localPrior, onPriorChange, refreshPrior } from '../lib/sync/prior';
import { localPriorDocs, onPriorDocsChange, refreshPriorDocs, type PriorDoc } from '../lib/sync/priorDocs';
import { priorItemCodes } from '../lib/priorDocs';
import type { PriorItem, PriorList } from '../shared/sync-model';
import { go } from '../hooks';
import { PinRecord } from './PinRecord';
import { PlanViewer } from './PlanViewer';
import { PriorDocViewer } from './PriorDocViewer';
import { BottomSheet, confirmDialog, toast } from './ui';

type Mode = { kind: 'view' } | { kind: 'place' } | { kind: 'move'; pinId: string } | { kind: 'list' } | { kind: 'menu' } | { kind: 'prior' };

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

export function FieldView(props: { data: ProjectData; sheetParam: string | null; pinParam: string | null }) {
  const { data } = props;
  const { project, sheets, pins, photos, audios } = data;
  const sheet = sheets.find((s) => s.id === props.sheetParam) ?? sheets[0];
  const [mode, setMode] = useState<Mode>({ kind: 'view' });
  const [openPinId, setOpenPinId] = useState<string | null>(props.pinParam);
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);
  const stopRef = useRef<() => Promise<'ok' | 'error' | 'slow'>>(async () => 'ok');
  const [recBusy, setRecBusy] = useState(false);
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
    setOpenPinId(props.pinParam);
  }, [props.pinParam]);

  const photoCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of photos) m.set(p.pinId, (m.get(p.pinId) ?? 0) + 1);
    return m;
  }, [photos]);

  const sheetPins = useMemo(() => (sheet ? pins.filter((p) => p.sheetId === sheet.id) : []), [pins, sheet?.id]);
  const noPlan = !!sheet && isNoPlan(sheet);
  const openPin = pins.find((p) => p.id === openPinId) ?? null;
  const locationSuggestions = useMemo(
    () => Array.from(new Set(pins.map((p) => p.location.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko')),
    [pins],
  );

  const selectSheet = (id: string) => {
    setMode(pendingPrior ? { kind: 'place' } : { kind: 'view' });
    go(`/p/${project.id}?sheet=${id}`);
  };
  const priorPins = (id: string) => pins.filter((p) => p.prior?.id === id).length;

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
          <p>아직 도면이 없어요. 층별 평면도 그림이나 PDF를 넣어 주세요.</p>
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
      setOpenPinId(pin.id);
    } finally {
      placingBusy.current = false;
    }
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
   * 기록 창 닫기(위 「도면으로」·바깥 누름·아래 「저장하고 닫기」 모두): 기다리던 저장·녹음을 마치고 닫은 뒤,
   * 기기에 실제로 저장된 것을 알려 준다(2026-12-14 사장님 「저장을 안 누르니까 입력이 된지 모르겠어」).
   */
  const closePin = async () => {
    const id = openPinId;
    const res = await stopRef.current();
    // 저장이 실패하면 닫지 않는다(적은 글이 화면에 남아 있게 — 알림은 기록 창이 띄움)
    if (res === 'error') return;
    setOpenPinId(null);
    if (props.pinParam) go(`/p/${project.id}?sheet=${sheet.id}`);
    if (!id || res === 'slow') return;
    try {
      const p = await getPin(id);
      if (!p) return;
      const { photos: nPhoto, audios: nAudio } = await countPinFiles(id);
      const label = `${noPlan ? '기록' : '핀'} ${p.number}번`;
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
    const extra = nPhoto || nAudio ? ` 사진 ${nPhoto}장·녹음 ${nAudio}개도 함께 지워져요.` : '';
    const ok = await confirmDialog({
      title: `핀 ${pin.number}번을 지울까요?`,
      message: `되돌릴 수 없어요.${extra}`,
      confirmLabel: '핀 지우기',
      danger: true,
    });
    if (!ok) return;
    await stopRef.current();
    await deletePin(pin.id);
    setOpenPinId(null);
    toast(`핀 ${pin.number}번을 지웠어요`);
  };

  const hint =
    mode.kind === 'place' ? (pendingPrior ? '지난번 지적을 기록할 자리를 누르세요' : '핀을 놓을 자리를 누르세요') : mode.kind === 'move' ? '핀을 옮길 새 자리를 누르세요' : sheetPins.length === 0 ? '두 손가락으로 키우고 줄일 수 있어요' : undefined;

  return (
    <div class="field-screen">
      <div class="topbar">
        <button class="back" type="button" onClick={() => go('/')} aria-label="점검 목록으로">
          ‹ 목록
        </button>
        <span class="title">{project.name}</span>
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => setMode({ kind: 'menu' })}>
          메뉴
        </button>
      </div>
      <div class="tabs" role="tablist" aria-label="층">
        {sheets.map((s) => {
          const n = pins.filter((p) => p.sheetId === s.id).length;
          return (
            <button key={s.id} class="tab" role="tab" type="button" aria-selected={s.id === sheet.id} onClick={() => selectSheet(s.id)}>
              {s.name}
              {n > 0 && <span class="count num">{n}</span>}
            </button>
          );
        })}
      </div>
      {prior && prior.items.length > 0 && !pendingPrior && (
        <button class="prior-strip" type="button" data-testid="prior-strip" onClick={() => setMode({ kind: 'prior' })}>
          <span>
            지난번 지적 <strong class="num">{prior.items.length}개</strong> 보기
          </span>
          <span class="go">›</span>
        </button>
      )}
      {pendingPrior && (
        <p class="prior-pending" data-testid="prior-pending">
          <strong>지난번 지적</strong> {priorLine(pendingPrior)}
        </p>
      )}
      {noPlan ? (
        <div class="noplan-list">
          {sheetPins.length === 0 ? (
            <div class="noplan-box">
              <p style="margin:0">도면 없는 곳이에요. 「+ 기록 더하기」로 사진·메모를 남겨 주세요.</p>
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
          hint={hint}
        />
      </div>
      )}
      <div class="field-bottom">
        {noPlan && pendingPrior ? (
          <>
            <button class="btn btn-secondary" type="button" onClick={() => (setPendingPrior(null), setMode({ kind: 'view' }))}>
              그만두기
            </button>
            <button class="btn btn-primary" type="button" onClick={() => placePin(0.5, 0.5)}>
              여기에 기록 더하기
            </button>
          </>
        ) : noPlan ? (
          <button class="btn btn-primary" type="button" onClick={() => placePin(0.5, 0.5)}>
            + 기록 더하기
          </button>
        ) : mode.kind === 'place' || mode.kind === 'move' ? (
          <>
            <span class="hint" style="flex:1;font-weight:600;color:var(--brand)">
              {mode.kind === 'place' ? '도면에서 위치를 누르세요' : '새 위치를 누르세요'}
            </span>
            <button class="btn btn-secondary" type="button" onClick={() => (setPendingPrior(null), setMode({ kind: 'view' }))}>
              그만두기
            </button>
          </>
        ) : (
          <>
            <button class="btn btn-secondary" type="button" onClick={() => setMode({ kind: 'list' })}>
              목록
            </button>
            <button class="btn btn-primary" type="button" onClick={() => setMode({ kind: 'place' })}>
              + 핀 찍기
            </button>
          </>
        )}
      </div>

      {openPin && (
        <BottomSheet
          title={`${sheet.name} · ${noPlan ? '기록' : '핀'} ${openPin.number}`}
          onClose={closePin}
          closeLabel={recBusy ? '멈추고 닫기' : noPlan ? '목록으로' : '도면으로'}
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
          />
          {/* 「저장하고 닫기」 — 사진을 찍은 뒤에는 주 단추(사진 찍기는 보조로) */}
          <button
            class={`btn ${(photoCount.get(openPin.id) ?? 0) > 0 ? 'btn-primary' : 'btn-secondary'} btn-block`}
            style="margin-top:12px"
            type="button"
            data-testid="pin-save"
            onClick={() => void closePin()}
          >
            {recBusy ? '녹음 멈추고 저장하고 닫기' : '저장하고 닫기'}
          </button>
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
              {noPlan ? '기록 지우기' : '핀 지우기'}
            </button>
          </div>
        </BottomSheet>
      )}

      {mode.kind === 'list' && (
        <BottomSheet title={`${sheet.name} 핀 ${sheetPins.length}개`} onClose={() => setMode({ kind: 'view' })}>
          {sheetPins.length === 0 ? (
            <p class="empty">아직 핀이 없어요. 「+ 핀 찍기」로 위치를 표시해 주세요.</p>
          ) : (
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
                  </button>
                </li>
              ))}
            </ul>
          )}
        </BottomSheet>
      )}

      {mode.kind === 'prior' && prior && (
        <BottomSheet title={`지난번 지적 ${prior.items.length}개`} onClose={() => setMode({ kind: 'view' })}>
          <p class="field-note" style="margin-top:0">
            누르면 그 지적을 기록할 곳을 골라요. 사무실에서 고른 세움터 항목이 기록 사진에 저절로 붙어요.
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
                    onClick={() => {
                      setPendingPrior(it);
                      setMode(noPlan ? { kind: 'view' } : { kind: 'place' });
                    }}
                  >
                    <span class="main">
                      <span class="name">{it.text || it.tags.join(', ')}</span>
                      <span class="sub">
                        {it.tags.map((t) => t.split(' ')[0]).join(', ') || '항목 없음'}
                        {n ? ` · 이 휴대폰에 기록 ${n}개` : ''}
                      </span>
                    </span>
                    <span class="go">기록하기 ›</span>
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
            setPendingPrior(priorShow);
            setPriorShow(null);
            setMode(noPlan ? { kind: 'view' } : { kind: 'place' });
          }}
        />
      )}

      {mode.kind === 'menu' && (
        <BottomSheet title="메뉴" onClose={() => setMode({ kind: 'view' })}>
          <ul class="list">
            <li>
              <button class="row-btn" type="button" onClick={() => go(`/p/${project.id}/send`)}>
                <span class="main">
                  <span class="name">PC로 보내기</span>
                  <span class="sub">기록 전체를 파일 하나로 만들어 PC로 옮겨요</span>
                </span>
                <span class="go">›</span>
              </button>
            </li>
            <li>
              <button class="row-btn" type="button" onClick={() => go(`/p/${project.id}/sheets`)}>
                <span class="main">
                  <span class="name">도면 넣기·고치기</span>
                  <span class="sub">층 추가, 층 이름 고치기, 순서 바꾸기</span>
                </span>
                <span class="go">›</span>
              </button>
            </li>
            <li>
              <button class="row-btn" type="button" onClick={() => go(`/p/${project.id}/office`)}>
                <span class="main">
                  <span class="name">기록 전체 보기·내려받기</span>
                  <span class="sub">사무실 화면 — 사진·표·핀 평면도 내려받기</span>
                </span>
                <span class="go">›</span>
              </button>
            </li>
            <li>
              <button class="row-btn" type="button" onClick={() => go(`/?del=${encodeURIComponent(project.id)}`)}>
                <span class="main">
                  <span class="name" style="color:var(--danger)">이 점검 지우기</span>
                  <span class="sub">이 휴대폰에서 이 점검을 지워요(지우기 전에 한 번 더 물어요)</span>
                </span>
                <span class="go">›</span>
              </button>
            </li>
          </ul>
          <p class="field-note">핀(기록) 하나는 핀을 눌러 맨 아래 「핀 지우기」, 사진 한 장은 사진을 눌러 「사진 지우기」로 지워요.</p>
        </BottomSheet>
      )}
    </div>
  );
}
