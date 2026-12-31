/**
 * 바로 찍기(2026-12-16 사장님 「핀부터 찍어야 함, 누를 것이 많음」): 핀 없이 층을 정하고 계속 찍는다.
 * 카메라는 LiveCamera 하나를 켜 둔 채, 그 위에 도면(이 사진에 핀)·분류·층 고르기를 잠깐 덮는다 — 카메라를 다시 켜는 시간과 허락 창을 피하려고.
 * 사진은 그 층의 「층 사진」에, 핀에 넣는 중이면 그 핀에 들어간다(셔터를 누른 순간의 층·핀). 층을 바꾸면 핀은 끝난다.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { pinPhoto, putPhotoInPin, type PhotoTarget } from '../lib/db';
import { isUnplaced } from '../lib/floorPin';
import { directionAfter, directionSoFar, nextFloor, type Direction } from '../lib/floorNext';
import { useOnHidden } from '../hooks';
import { savePhotoFiles } from '../lib/savePhotos';
import { isNoPlan, type Pin, type ProjectData, type Sheet } from '../lib/types';
import type { ProjectView } from '../shared/sync-model';
import { ClassPicker } from './ClassPicker';
import { LiveCamera, type Shot } from './LiveCamera';
import { MemoBox, useMemoBox } from './MemoBox';
import { PlanViewer } from './PlanViewer';
import { errorText, toast } from './ui';

const STEP_GUARD_MS = 700;
const OPEN_GUARD_MS = 350;

type Cover = { kind: 'floors' } | { kind: 'place'; photo: Pick<Shot, 'id' | 'to'> } | { kind: 'class'; pin: Pin; fromPlan?: boolean };

/** 「핀 3」, 도면 없는 곳이면 「기록 3」 */
export const pinWord = (sheet: Pick<Sheet, 'kind'> | undefined): string => (sheet && isNoPlan(sheet) ? '기록' : '핀');

export function FastCapture(props: {
  data: ProjectData;
  /** 처음 찍을 곳. 핀은 방금 만들어 아직 data 에 없을 수 있어 통째로 받는다 */
  start: { sheetId: string; pin?: Pin | null };
  /** 닫을 때 마지막에 찍던 층 */
  onClose(sheetId: string, saved: number): void;
  /** 휴대폰 카메라 앱으로(그 누름 안에서 바로 불린다) */
  onFallback(to: PhotoTarget): void;
}) {
  const { sheets, pins, photos } = props.data;
  const [sheetId, setSheetId] = useState(props.start.sheetId);
  /** 사진을 넣고 있는 핀 */
  const [into, setInto] = useState<Pin | null>(props.start.pin ?? null);
  const [cover, setCover] = useState<Cover | null>(null);
  const [dir, setDir] = useState<Direction>(() => {
    const on = new Map(pins.map((p) => [p.id, p.sheetId]));
    return directionSoFar(sheets, photos.flatMap((p) => (on.has(p.pinId) ? [{ sheetId: on.get(p.pinId)!, at: p.createdAt }] : [])), props.start.sheetId);
  });
  /** 이 화면에서 핀에 넣은 사진 → 「핀 3에 넣음」 */
  const [placed, setPlaced] = useState<Record<string, string>>({});
  const busy = useRef(false);
  const classBack = useRef<() => void>(() => {});

  const found = sheets.find((s) => s.id === sheetId);
  // 찍던 층이 다른 화면에서 지워졌으면 다른 층에 조용히 넣지 않고 층부터 고르게 한다
  const sheet = found ?? sheets[0];
  const pin = into ? (pins.find((p) => p.id === into.id) ?? into) : null;
  const target: PhotoTarget = { sheetId, pinId: pin ? pin.id : null };
  const next = sheet ? nextFloor(sheets, sheet.id, dir) : null;
  const sheetOf = (id: string) => sheets.find((s) => s.id === id);
  const label = (p: Pin) => `${pinWord(sheetOf(p.sheetId))} ${p.number}`;

  /** 같은 단추가 바로 그다음 층으로 바뀌므로, 빨리 두 번 누르면 한 층을 건너뛴다 → 잠깐 쉬었다 받는다 */
  const changedAt = useRef(-Infinity);
  const stepFloor = (id: string, d: Direction) => {
    if (performance.now() - changedAt.current < STEP_GUARD_MS) return;
    changedAt.current = performance.now();
    changeFloor(id, d);
  };
  const changeFloor = (id: string, d?: Direction) => {
    setDir(d ?? directionAfter(sheets, sheet.id, id, dir));
    setSheetId(id);
    setInto(null);
    setCover(null);
  };

  // 카메라를 닫지 않는다(아직 저장 못 한 사진이 카메라에 남아 있을 수 있다)
  const leaveLost = () => {
    changeFloor(sheet.id);
    toast(`「${sheet.name}」부터 찍어요`);
  };

  const attachPhoto = async (photoId: string, job: () => Promise<Pin | undefined>): Promise<Pin | undefined> => {
    if (busy.current) return undefined;
    busy.current = true;
    try {
      const p = await job();
      if (!p) {
        toast('이 사진은 이미 옮겨졌거나 지워졌어요.', true);
        setCover(null);
        return undefined;
      }
      setPlaced((m) => ({ ...m, [photoId]: `${label(p)}에 넣음` }));
      return p;
    } catch (e) {
      toast(`핀을 저장하지 못했어요. 사진은 층 사진에 그대로 있어요. ${errorText(e)}`, true);
      return undefined;
    } finally {
      busy.current = false;
    }
  };
  const place = async (photoId: string, x: number, y: number) => {
    const p = await attachPhoto(photoId, () => pinPhoto(photoId, { x, y }));
    if (p) setCover({ kind: 'class', pin: p, fromPlan: true });
  };
  const placeInto = async (photoId: string, pinId: string) => {
    const p = await attachPhoto(photoId, () => putPhotoInPin(photoId, pinId));
    if (!p) return;
    setCover(null);
    toast(`${label(p)}에 넣었어요`);
  };
  const pinLast = (shot: Pick<Shot, 'id' | 'to'>) => {
    const s = sheetOf(shot.to.sheetId);
    if (!s) return;
    // 도면 없는 곳은 자리가 없으니 바로 기록을 만든다
    if (isNoPlan(s)) void place(shot.id, 0.5, 0.5);
    else setCover({ kind: 'place', photo: shot });
  };

  if (!sheet) return null;
  const coverSheet = cover?.kind === 'place' ? sheetOf(cover.photo.to.sheetId) : undefined;
  const coverPin = cover?.kind === 'class' ? (pins.find((p) => p.id === cover.pin.id) ?? cover.pin) : undefined;
  const coverPhoto = cover?.kind === 'place' ? photos.find((p) => p.id === cover.photo.id) : undefined;
  return (
    <LiveCamera
      label={pin ? `${label(pin)}에 넣는 중` : sheet.name}
      sub={pin ? sheet.name : undefined}
      target={target}
      onShot={async (s) => {
        await savePhotoFiles([s.file], s.to, [s.id], [s.thumb]);
      }}
      onClose={(n) => props.onClose(sheet.id, n)}
      onFallback={() => props.onFallback(target)}
      onPinEnd={pin ? () => setCover({ kind: 'class', pin }) : undefined}
      onPinLast={pinLast}
      pinLabel={(to) => (pinWord(sheetOf(to.sheetId)) === '기록' ? '이 사진 기록' : '이 사진에 핀\u00a0놓기')}
      lastNote={(id) => placed[id] ?? null}
      onCoverBack={() => (!found ? leaveLost() : cover?.kind === 'class' ? classBack.current() : setCover(null))}
      side={
        sheets.length > 1 ? (
          <>
            {next && (
              <button class="cam-btn" type="button" data-testid="cam-next-floor" onClick={() => stepFloor(next.sheet.id, next.dir)}>
                <span aria-hidden="true">{next.dir === 'down' ? '▼' : '▲'}</span> {next.sheet.name} 가기
              </button>
            )}
            <button class="cam-btn" type="button" onClick={() => setCover({ kind: 'floors' })}>
              다른 층
            </button>
          </>
        ) : undefined
      }
      cover={
        !found ? (
          <FloorCover data={props.data} currentId="" title="찍던 층이 지워졌어요. 층을 골라 주세요" onPick={(id) => changeFloor(id)} onBack={leaveLost} />
        ) : cover?.kind === 'floors' ? (
          <FloorCover data={props.data} currentId={sheet.id} onPick={(id) => changeFloor(id)} onBack={() => setCover(null)} />
        ) : cover?.kind === 'place' && coverSheet ? (
          <PlaceCover
            sheet={coverSheet}
            pins={pins.filter((p) => p.sheetId === coverSheet.id && !isUnplaced(p))}
            thumb={coverPhoto ? blobUrl(`thumb:${coverPhoto.id}`, coverPhoto.thumb) : null}
            onPlace={(x, y) => void place(cover.photo.id, x, y)}
            onInto={(id) => void placeInto(cover.photo.id, id)}
            onBack={() => setCover(null)}
          />
        ) : coverPin ? (
          <ClassCover
            key={coverPin.id}
            pin={coverPin}
            fromPlan={cover?.kind === 'class' && cover.fromPlan}
            title={`${sheetOf(coverPin.sheetId)?.name ?? ''} · ${label(coverPin)}`}
            registerBack={(fn) => {
              classBack.current = fn;
            }}
            onDone={() => {
              setInto(null);
              setCover(null);
            }}
            onMore={() => {
              if (coverPin.sheetId !== sheet.id) setSheetId(coverPin.sheetId);
              setInto(coverPin);
              setCover(null);
            }}
          />
        ) : undefined
      }
    />
  );
}

/** 어느 층인가요? */
/** view = 서버에 올라온 점검(있으면 다른 분이 올린 사진도 층마다 따로 적는다 — 나가기 전 확인과 수가 달라 보이지 않게, 2026-12-31) */
export function FloorCover(props: { data: ProjectData; view?: ProjectView | null; currentId: string; title?: string; onPick(id: string): void; onBack(): void }) {
  const { sheets, pins, photos } = props.data;
  const sheetOfPin = new Map(pins.map((p) => [p.id, p.sheetId]));
  const n = new Map<string, number>();
  for (const p of photos) {
    const s = sheetOfPin.get(p.pinId);
    if (s) n.set(s, (n.get(s) ?? 0) + 1);
  }
  const mine = new Set(photos.map((p) => p.id));
  const theirPin = new Map((props.view?.pins ?? []).map((p) => [p.id, p.sheetId]));
  const theirs = new Map<string, number>();
  for (const p of props.view?.photos ?? []) {
    const s = mine.has(p.id) ? undefined : theirPin.get(p.pinId);
    if (s) theirs.set(s, (theirs.get(s) ?? 0) + 1);
  }
  const count = (id: string) => {
    const a = n.get(id);
    const b = theirs.get(id);
    if (b) return a ? `${a}장 · 다른 분 ${b}장` : `다른 분 ${b}장`;
    return a ? `사진 ${a}장` : '아직 없음';
  };
  return (
    <div class="cam-cover" role="dialog" aria-modal="true" aria-label="층 고르기">
      <div class="topbar">
        <button class="back" type="button" onClick={props.onBack}>
          ‹ 뒤로
        </button>
        <span class="title">{props.title ?? '어느 층인가요?'}</span>
      </div>
      <div class="cover-body">
        <p class="cap floor-note">{theirs.size ? '「다른 분」은 다른 휴대폰에서 올린 사진이에요' : '이 휴대폰으로 찍은 사진 수예요'}</p>
        <div class="floor-grid">
          {sheets.map((s) => (
            <button key={s.id} type="button" class="chip" aria-pressed={s.id === props.currentId} onClick={() => props.onPick(s.id)}>
              <span>{s.name}</span>
              <span class="cap num">{count(s.id)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 사진을 찍은 자리를 도면에서 한 번 누른다. 있던 핀을 누르면 그 핀에 넣을지 고른다 */
export function PlaceCover(props: {
  sheet: Sheet;
  pins: Pin[];
  thumb: string | null;
  onPlace(x: number, y: number): void;
  onInto(pinId: string): void;
  onBack(): void;
}) {
  const { sheet } = props;
  const [near, setNear] = useState<{ id: string; x: number; y: number } | null>(null);
  const nearPin = near ? props.pins.find((p) => p.id === near.id) : undefined;
  return (
    <div class="cam-cover place" role="dialog" aria-modal="true" aria-label="찍은 자리 누르기">
      <div class="topbar">
        <button class="back" type="button" onClick={props.onBack}>
          ‹ 뒤로
        </button>
        <span class="title">{sheet.name}</span>
      </div>
      <div class="cover-lead">
        {props.thumb && <img src={props.thumb} alt="핀을 찍을 사진" />}
        <strong>찍은 곳을 도면에서 누르세요</strong>
      </div>
      <div class="plan-wrap">
        <PlanViewer
          label={`${sheet.name} 도면`}
          src={blobUrl(`sheet:${sheet.id}:${sheet.width}x${sheet.height}`, sheet.blob)}
          width={sheet.width}
          height={sheet.height}
          resetKey={`place:${sheet.id}`}
          pins={props.pins.map((p) => ({ id: p.id, number: p.number, x: p.x, y: p.y, hasPhoto: true }))}
          selectedId={nearPin?.id ?? null}
          placing
          onPlace={props.onPlace}
          onPlaceOnPin={(id, x, y) => setNear({ id, x, y })}
        />
      </div>
      <div class="field-bottom">
        {near && nearPin ? (
          <>
            <button class="btn btn-secondary" type="button" onClick={() => props.onPlace(near.x, near.y)}>
              새 핀 찍기
            </button>
            <button class="btn btn-primary" type="button" onClick={() => props.onInto(near.id)}>
              핀 {nearPin.number}에 넣기
            </button>
          </>
        ) : (
          <span class="cap">두 손가락으로 키우고 줄일 수 있어요</span>
        )}
      </div>
    </div>
  );
}

/** 메모 저장을 기다리는 시간 */
const SAVE_LIMIT_MS = 3000;

/** 핀 하나의 분류와 메모. 누르는 즉시 저장되고, 아무것도 안 골라도 된다 */
export function ClassCover(props: {
  pin: Pin;
  title: string;
  /** 주 단추 이름(카메라가 아닌 곳에서 열면 「저장하고 닫기」) */
  doneLabel?: string;
  /** 도면을 눌러서 떴다 → 뜬 직후의 누름(빠른 두 번째 누름)은 받지 않는다 */
  fromPlan?: boolean;
  registerBack?(fn: () => void): void;
  onDone(): void;
  onMore?(): void;
}) {
  const { pin } = props;
  /** 저장을 못 한 까닭(없으면 빈 글). 떴다 사라지는 알림으로도 띄우면 이 글과 나가는 단추를 덮는다 */
  const [stuck, setStuck] = useState('');
  const onSaveError = (e: unknown) => setStuck(errorText(e));
  const memo = useMemoBox(pin, () => setStuck(''), onSaveError);
  const [memoOpen, setMemoOpen] = useState(() => !!pin.memo.trim());
  const [leaving, setLeaving] = useState(false);
  const memoRef = useRef<HTMLDivElement>(null);
  /**
   * 마지막 말과 글까지 저장하고 나간다. 저장을 못 하면 나가지 않는다(적은 글이 화면에 남게).
   * 다만 저장 공간이 찼으면 몇 번을 눌러도 안 된다 → 「저장하지 않고 나가기」를 보인다. 저장 못 한 사진을 내려받는 단추가 이 화면 아래에 있다(2026-12-31 재검토)
   */
  const leave = async (out: () => void) => {
    if (leaving) return;
    setLeaving(true);
    try {
      await memo.stopAndWait();
      const saved = memo.flush();
      saved.catch(() => {});
      if (await Promise.race([saved.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), SAVE_LIMIT_MS))])) throw new Error('저장이 늦어지고 있어요.');
      out();
    } catch (e) {
      onSaveError(e);
      setLeaving(false);
    }
  };
  const back = () => void leave(props.onDone);
  // 말로 적는 중에 화면이 꺼지면 마지막 말까지 저장한다(닫지는 않는다)
  useOnHidden(() => void memo.stopAndWait().then(memo.flush).catch(onSaveError));
  const openedAt = useRef(performance.now());
  const ignoreEarly = (e: Event) => {
    if (!props.fromPlan || performance.now() - openedAt.current > OPEN_GUARD_MS) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // 중괄호 필요: 되돌려 준 함수가 있으면 정리 함수로 불려 저절로 나가 버린다
  useEffect(() => {
    props.registerBack?.(back);
  });
  return (
    <div class="cam-cover" role="dialog" aria-modal="true" aria-label="분류 고르기" onClickCapture={ignoreEarly}>
      <div class="topbar">
        <button class="back" type="button" onClick={back} disabled={leaving}>
          ‹ 뒤로
        </button>
        <span class="title">{props.title}</span>
      </div>
      <div class="cover-body">
        {pin.prior && (
          <p class="prior-banner">
            <strong>지난번 지적</strong> {[pin.prior.tags.map((t) => t.split(' ')[0]).join(', '), pin.prior.text].filter(Boolean).join(' · ')}
          </p>
        )}
        <ClassPicker pin={pin} big />
        {memoOpen && (
          <div ref={memoRef}>
            <MemoBox state={memo} onSaveError={onSaveError} />
          </div>
        )}
      </div>
      {stuck && (
        <p class="notice cover-stuck" data-testid="cover-stuck">
          적은 내용을 저장하지 못했어요. {stuck}{' '}
          <button class="link" type="button" onClick={props.onDone} disabled={leaving}>
            저장하지 않고 나가기
          </button>
        </p>
      )}
      <div class="cover-foot">
        {!memoOpen && (
          <button
            class="btn btn-secondary btn-block"
            type="button"
            onClick={() => {
              setMemoOpen(true);
              // 분류 칸이 길면 메모 칸이 화면 아래에 가려지므로 올려 준다
              setTimeout(() => memoRef.current?.scrollIntoView({ block: 'start' }), 50);
            }}
          >
            말이나 글로 남기기
          </button>
        )}
        <button class="btn btn-primary btn-block btn-big" type="button" onClick={back} disabled={leaving}>
          {leaving ? '저장하는 중…' : (props.doneLabel ?? '저장하고 다음 곳 찍기')}
        </button>
        {props.onMore && (
          <button class="link" type="button" onClick={() => void leave(props.onMore!)} disabled={leaving}>
            이 핀에 사진 더 찍기
          </button>
        )}
      </div>
    </div>
  );
}
