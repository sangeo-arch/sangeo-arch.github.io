/**
 * 핀 하나의 기록: 위치 이름, 사진(찍기·앨범), 메모(말로 입력), 녹음.
 * 입력은 멈추면 바로 저장된다. 그래도 「저장됐는지 모르겠다」(2026-12-14 사장님)여서 맨 아래에 저장 상태 줄(기기에 실제로 저장된 값으로 보여 줌)을 두고,
 * 기록 창 아래 「저장하고 닫기」(FieldView)는 기다리던 저장을 마치고 닫으며 무엇이 저장됐는지 알려 준다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { canRecord, startRecording, type Recording } from '../lib/audio';
import { blobUrl } from '../lib/browser';
import { addAudio, deleteAudio, deletePhoto, newId, updatePin } from '../lib/db';
import { classOf } from '../lib/fieldClass';
import { extFromMime, formatDuration, photoFileName } from '../lib/naming';
import type { AudioNote, Photo, Pin, Sheet } from '../lib/types';
import { useDebouncedSave, useOnHidden } from '../hooks';
import { PhotoViewer } from './PhotoViewer';
import { RecordFields } from './RecordFields';
import { savePhotoFiles, savePhotoFilesKeep } from '../lib/savePhotos';
import { keepUnsavedPhotos } from './UnsavedPhotos';
import { fileLocation, filledMeasures, formatMeasure, methodLabel } from '../lib/record';
import { PartChips } from './PartChips';
import { ClassPicker } from './ClassPicker';
import { MemoBox, useMemoBox } from './MemoBox';
import { LiveCamera } from './LiveCamera';
import { askMotionPermission, canLiveCamera } from '../lib/camera';
import { confirmDialog, errorText, toast } from './ui';

/** 적은 것이 저장됐는지 */
export type SaveState = 'saved' | 'saving' | 'failed';

interface Props {
  pin: Pin;
  sheet: Sheet;
  photos: Photo[];
  audios: AudioNote[];
  locationSuggestions: string[];
  /** 녹음·받아쓰기가 진행 중인지 알려 준다(닫기 전에 멈추려고) */
  onBusyChange?(busy: boolean): void;
  /** 적은 것이 저장됐는지(창 제목 옆에 보인다) */
  onSaving?(state: SaveState): void;
  registerStop?(fn: () => Promise<'ok' | 'error' | 'slow'>): void;
}

/** 카메라를 여는 동안 브라우저가 꺼졌는지 알기 위한 표시 */
export const CAMERA_MARK = 'inspect-camera-open';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function PinRecord(props: Props) {
  const { pin, sheet } = props;
  const [location, setLocation] = useState(pin.location);
  const [viewer, setViewer] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const [rec, setRec] = useState<Recording | null>(null);
  const [recMs, setRecMs] = useState(0);
  const camRef = useRef<HTMLInputElement>(null);
  const target = { sheetId: pin.sheetId, pinId: pin.id };
  const albumRef = useRef<HTMLInputElement>(null);

  // 다른 핀으로 바뀌면 입력칸을 새로 채운다
  useEffect(() => {
    setLocation(pin.location);
  }, [pin.id]);

  // 저장 실패를 숨기지 않는다(상태 줄·알림) — 실패한 값은 훅이 들고 있다가 다시 저장
  const [saveErr, setSaveErr] = useState('');
  const onSaveError = (e: unknown) => {
    setSaveErr(errorText(e));
    toast(`저장하지 못했어요. ${errorText(e)}`, true);
  };
  const saveLoc = useDebouncedSave<string>((v) => updatePin(pin.id, { location: v.trim() }).then(() => setSaveErr('')), 500, onSaveError);
  const memoBox = useMemoBox(pin, () => setSaveErr(''), onSaveError);
  /** 앨범·카메라 앱 사진 저장 중(닫을 때 기다림) */
  const filesJobRef = useRef<Promise<unknown>>(Promise.resolve());

  // 녹음 시간 표시
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setRecMs(Date.now() - rec.startedAt), 250);
    return () => clearInterval(t);
  }, [rec]);

  const stopRecording = async (r = rec) => {
    if (!r) return;
    setRec(null);
    try {
      const out = await r.stop();
      if (out.blob.size === 0) {
        toast('녹음된 소리가 없어요.', true);
        return;
      }
      await addAudio({ id: newId(), projectId: pin.projectId, pinId: pin.id, blob: out.blob, mime: out.mime, durationMs: out.durationMs, createdAt: Date.now() });
      toast(`녹음 저장됨 (${formatDuration(out.durationMs)})`);
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  /**
   * 닫기 전에: 말로 메모하기의 마지막 글을 기다리고(최대 1.5초), 녹음을 저장하고, 기다리던 위치·메모·사진 저장을 마친다.
   * 'error' = 저장 실패(알림을 띄움, 창을 닫지 말 것) / 'slow' = 3초 넘게 안 끝남(닫되 알림) / 'ok'.
   */
  const stopAll = async (): Promise<'ok' | 'error' | 'slow'> => {
    if (memoBox.listening) await memoBox.stopAndWait();
    if (rec) await stopRecording(rec);
    let failed = false;
    const saves = Promise.all([saveLoc.flush(), memoBox.flush(), filesJobRef.current]).catch((e) => {
      failed = true;
      onSaveError(e);
    });
    const slow = await Promise.race([saves.then(() => false), sleep(3000).then(() => true)]);
    if (failed) return 'error';
    if (slow) {
      toast('저장이 늦어지고 있어요. 잠시 뒤 이 기록을 다시 열어 적은 것이 있는지 확인해 주세요.', true);
      return 'slow';
    }
    return 'ok';
  };
  const stopAllRef = useRef(stopAll);
  stopAllRef.current = stopAll;
  useEffect(() => {
    props.registerStop?.(() => stopAllRef.current());
  }, []);
  useEffect(() => {
    props.onBusyChange?.(!!rec || memoBox.listening);
  }, [rec, memoBox.listening]);
  // 화면을 벗어나면 녹음을 멈추고 저장
  useEffect(
    () => () => {
      stopAllRef.current();
    },
    [],
  );
  // 다른 앱으로 넘어가거나 화면이 꺼지면 녹음을 바로 멈추고 저장(녹음 조각은 메모리에만 있어서)
  useOnHidden(() => {
    stopAllRef.current();
  });

  const openPicker = (input: HTMLInputElement | null, camera: boolean) => {
    if (!input) return;
    if (rec) {
      toast('녹음을 먼저 멈추고 저장한 뒤 사진을 찍어 주세요.', true);
      return;
    }
    if (camera) {
      try {
        sessionStorage.setItem(CAMERA_MARK, JSON.stringify({ projectId: pin.projectId, sheetId: pin.sheetId, pinId: pin.id, label: `${sheet.name} 핀 ${pin.number}번`, at: Date.now() }));
      } catch {
        /* 저장 못 해도 사진 찍기는 계속 */
      }
    }
    input.click();
  };

  /** 사진 찍기: 앱 안 카메라(여러 장 연속) — 못 쓰는 브라우저면 휴대폰 카메라 앱 */
  const startCamera = () => {
    if (rec) {
      toast('녹음을 먼저 멈추고 저장한 뒤 사진을 찍어 주세요.', true);
      return;
    }
    if (canLiveCamera()) {
      memoBox.stop();
      askMotionPermission();
      setLive(true);
    } else openPicker(camRef.current, true);
  };

  const clearCameraMark = () => {
    try {
      sessionStorage.removeItem(CAMERA_MARK);
    } catch {
      /* 무시 */
    }
  };

  const onFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) {
      clearCameraMark();
      return;
    }
    const job = savePhotoFilesKeep(files, target);
    filesJobRef.current = job.catch(() => undefined);
    try {
      // 한 장이라도 저장하지 못하면 사진을 버리지 않고 「저장 못 한 사진」 창에 넘긴다(다시 저장·휴대폰에 내려받기)
      const r = await job;
      const n = r.saved;
      if (r.unsaved.length) keepUnsavedPhotos(r, clearCameraMark);
      else clearCameraMark();
      if (n || !r.unsaved.length) toast(n ? `사진 ${n}장 저장됨` : '사진 파일이 아니에요.', !n);
    } catch (err) {
      toast(errorText(err), true);
    }
  };

  const toggleRecord = async () => {
    if (rec) return stopRecording();
    try {
      memoBox.stop();
      setRecMs(0);
      setRec(await startRecording());
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  const viewerItems = useMemo(
    () => props.photos.map((p, i) => ({ photo: p, fileName: photoFileName(sheet.name, pin.number, fileLocation({ location, parts: pin.parts }), i + 1, extFromMime(p.mime, p.origName)) })),
    [props.photos, sheet.name, pin.number, location, pin.parts],
  );

  const removePhoto = async (p: Photo) => {
    const ok = await confirmDialog({ title: '이 사진을 지울까요?', message: '지운 사진은 되돌릴 수 없어요.', confirmLabel: '사진 지우기', danger: true });
    if (!ok) return;
    await deletePhoto(p.id);
    setViewer(null);
    toast('사진을 지웠어요');
  };

  const removeAudio = async (a: AudioNote) => {
    const ok = await confirmDialog({ title: '이 녹음을 지울까요?', message: '지운 녹음은 되돌릴 수 없어요.', confirmLabel: '녹음 지우기', danger: true });
    if (ok) await deleteAudio(a.id);
  };

  const saving = location.trim() !== pin.location.trim() || memoBox.memo !== pin.memo;
  useEffect(() => {
    props.onSaving?.(!saving ? 'saved' : saveErr ? 'failed' : 'saving');
  }, [saving, saveErr]);
  const more = [
    classOf(pin) ? `분류 「${classOf(pin)!.name}」` : pin.parts?.length ? '부위' : '',
    pin.method && pin.method !== 'direct' ? methodLabel(pin.method) : '',
    pin.reason?.trim() ? '사유' : '',
    filledMeasures(pin).length ? '잰 값' : '',
  ].filter(Boolean);
  const savedParts = [
    `사진 ${props.photos.length}장`,
    props.audios.length ? `녹음 ${props.audios.length}개` : '',
    pin.location ? `위치 「${pin.location}」` : '',
    pin.memo.trim() ? '메모' : '',
    ...more,
  ].filter(Boolean);
  const hasAny = props.photos.length || props.audios.length || pin.location || pin.memo.trim() || more.length;
  const savedSummary = hasAny ? `✓ 이 휴대폰에 저장됨 — ${savedParts.join(' · ')}` : '아직 사진·메모가 없어요. 찍거나 적으면 바로 저장돼요.';

  const listId = `loc-${pin.id}`;
  // 「더 적기」는 못 본 곳·잰 값이 이미 있을 때만 처음부터 펼친다(그 뒤로는 사용자가 연 대로)
  const [moreOpen] = useState(() => (!!pin.method && pin.method !== 'direct') || filledMeasures(pin).length > 0);
  const moreSummary = [pin.method && pin.method !== 'direct' ? methodLabel(pin.method) : '', filledMeasures(pin).map(formatMeasure).join(', ')]
    .filter(Boolean)
    .join(' · ');
  return (
    <div>
      {/* 사무실에서 적은 「지난번 지적」에서 시작한 기록 — 그 항목이 이 기록 사진에 저절로 붙는다(현장에서 항목을 고르지 않음) */}
      {pin.prior && (
        <p class="prior-banner" data-testid="prior-banner">
          <strong>지난번 지적</strong> {[pin.prior.tags.map((t) => t.split(' ')[0]).join(', '), pin.prior.text].filter(Boolean).join(' · ')}
        </p>
      )}
      {/* 1. 사진 — 가장 먼저, 가장 크게 */}
      {/* 사진을 찍은 뒤에는 「저장하고 닫기」가 주 단추가 된다(한 화면에 주 단추 하나) */}
      {props.photos.length > 0 ? (
        <>
        <p class="cap" style="margin:0">찍은 사진 <strong class="num">{props.photos.length}장</strong></p>
        <div class="thumbs">
          {/* 사진과 같은 크기의 첫 칸으로(2026-12-31 평가) — 한 줄을 통째로 쓰면 메모가 화면 아래로 밀린다 */}
          <button class="thumb thumb-add" type="button" onClick={startCamera}>
            사진 더 찍기
          </button>
          {props.photos.map((p, i) => (
            <button key={p.id} type="button" class="thumb" onClick={() => setViewer(i)} aria-label={`사진 ${i + 1} 크게 보기`}>
              <img src={blobUrl(`thumb:${p.id}`, p.thumb)} alt={`사진 ${i + 1}`} loading="lazy" />
              <span class="n num">{i + 1}</span>
            </button>
          ))}
        </div>
        </>
      ) : (
        <>
        <button class="btn btn-primary btn-block btn-big" type="button" onClick={startCamera}>
          사진 찍기
        </button>
        <p class="cap" style="margin:8px 0 0">휴대폰을 가로로 눕혀, 멀리서 한 장 → 가까이 한 장.</p>
        </>
      )}
      <div class="link-row">
        <button class="link" type="button" onClick={() => openPicker(albumRef.current, false)}>
          앨범에서 고르기
        </button>
        {canLiveCamera() && (
          <button class="link" type="button" onClick={() => openPicker(camRef.current, true)}>
            휴대폰 카메라 앱으로 찍기
          </button>
        )}
      </div>
      {live && (
        <LiveCamera
          label={`${sheet.name} · 핀 ${pin.number}번`}
          target={target}
          onShot={async (s) => {
            await savePhotoFiles([s.file], s.to, [s.id], [s.thumb]);
          }}
          onClose={(n) => {
            setLive(false);
            if (n) toast(`사진 ${n}장 저장됨`);
          }}
          onFallback={() => {
            setLive(false);
            openPicker(camRef.current, true);
          }}
        />
      )}
      <input
        ref={camRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={onFiles}
        onCancel={clearCameraMark}
        data-testid="camera-input"
      />
      <input ref={albumRef} type="file" accept="image/*" multiple hidden onChange={onFiles} data-testid="album-input" />

      {/* 2. 분류(2026-12-16) — 예전에 부위만 고른 기록이면 부위도 보여 준다 */}
      <ClassPicker pin={pin} />
      {!classOf(pin) && !!pin.parts?.length && <PartChips pin={pin} />}

      {/* 3. 위치 이름 */}
      <label class="field">
        <span>위치 이름</span>
        <input
          class="input"
          value={location}
          list={listId}
          placeholder="예: 남자 화장실 천정"
          enterKeyHint="done"
          onInput={(e) => {
            const v = e.currentTarget.value;
            setLocation(v);
            saveLoc.schedule(v);
          }}
          onBlur={() => void saveLoc.flush().catch(onSaveError)}
        />
        <datalist id={listId}>
          {props.locationSuggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>

      {/* 4. 메모 — 말로 입력이 먼저 */}
      <MemoBox state={memoBox} onSaveError={onSaveError} />

      {/* 5. 녹음 */}
      {props.audios.length > 0 && (
        <h3 style="margin-top:16px">
          녹음 <span class="muted num">{props.audios.length}개</span>
        </h3>
      )}
      {props.audios.map((a, i) => (
        <div class="audio-row" key={a.id}>
          <span class="small num" style="min-width:64px">
            녹음 {i + 1} · {formatDuration(a.durationMs)}
          </span>
          <audio controls preload="none" src={blobUrl(`audio:${a.id}`, a.blob)} />
          <button class="link danger" type="button" onClick={() => removeAudio(a)}>
            지우기
          </button>
        </div>
      ))}
      {rec && (
        <div class="rec-live" role="status">
          <span class="dot" aria-hidden="true" />
          <span class="time">녹음 중 {formatDuration(recMs)}</span>
        </div>
      )}
      {canRecord() ? (
        <button class={`btn ${rec ? 'btn-danger' : 'btn-secondary'} btn-block`} style="margin-top:8px" type="button" onClick={toggleRecord}>
          {rec ? '녹음 멈추고 저장하기' : '목소리 그대로 녹음하기'}
        </button>
      ) : (
        <p class="cap">이 브라우저에서는 녹음을 할 수 없어요.</p>
      )}

      {/* 6. 더 적기 — 세움터용 칸은 필요할 때만 펼친다(위치 낱말은 층 이름으로 이미 골라져 있음) */}
      <details class="record-more field-more" open={moreOpen}>
        <summary>
          더 적기 <span class="cap">못 본 곳 · 잰 값 · 보고서 위치{moreSummary ? ` — ${moreSummary}` : ''}</span>
        </summary>
        <RecordFields pin={pin} sheetName={sheet.name} />
      </details>

      {/* 저장 상태 — 화면의 입력이 아니라 기기에 저장된 값(pin·사진·녹음)으로 보여 준다 */}
      <p class={`save-state${saving ? ' saving' : ''}${saving && saveErr ? ' failed' : ''}`} role="status" data-testid="save-state">
        {saving ? (saveErr ? `저장하지 못했어요. ${saveErr} 「저장하고 닫기」를 눌러 다시 저장해 주세요.` : '저장하는 중…') : savedSummary}
      </p>

      {viewer !== null && <PhotoViewer items={viewerItems} start={viewer} onClose={() => setViewer(null)} onDelete={removePhoto} />}
    </div>
  );
}
