/**
 * 핀 하나의 기록: 위치 이름, 사진(찍기·앨범), 메모(말로 입력), 녹음.
 * 입력은 멈추면 바로 저장된다. 그래도 「저장됐는지 모르겠다」(2026-12-14 사장님)여서 맨 아래에 저장 상태 줄(기기에 실제로 저장된 값으로 보여 줌)을 두고,
 * 기록 창 아래 「저장하고 닫기」(FieldView)는 기다리던 저장을 마치고 닫으며 무엇이 저장됐는지 알려 준다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { canDictate, canRecord, startDictation, startRecording, type Dictation, type Recording } from '../lib/audio';
import { blobUrl } from '../lib/browser';
import { addAudio, addPhoto, deleteAudio, deletePhoto, newId, updatePhoto, updatePin } from '../lib/db';
import { makeThumb } from '../lib/images';
import { extFromMime, formatDuration, photoFileName } from '../lib/naming';
import type { AudioNote, Photo, Pin, Sheet } from '../lib/types';
import { useDebouncedSave, useOnHidden } from '../hooks';
import { PhotoViewer } from './PhotoViewer';
import { RecordFields } from './RecordFields';
import { readExifTakenAt } from '../lib/exif';
import { fileLocation, filledMeasures, formatMeasure, methodLabel } from '../lib/record';
import { PartChips } from './PartChips';
import { LiveCamera } from './LiveCamera';
import { askMotionPermission, canLiveCamera } from '../lib/camera';
import { confirmDialog, errorText, toast } from './ui';

interface Props {
  pin: Pin;
  sheet: Sheet;
  photos: Photo[];
  audios: AudioNote[];
  locationSuggestions: string[];
  /** 녹음·받아쓰기가 진행 중인지 알려 준다(닫기 전에 멈추려고) */
  onBusyChange?(busy: boolean): void;
  registerStop?(fn: () => Promise<'ok' | 'error' | 'slow'>): void;
}

/** 카메라를 여는 동안 브라우저가 꺼졌는지 알기 위한 표시 */
export const CAMERA_MARK = 'inspect-camera-open';

/**
 * 원본을 **먼저** 저장하고(작은 그림 자리에는 원본을 잠시 둠), 작은 그림은 그다음에 만든다.
 * 큰 사진을 줄이는 동안 브라우저가 꺼져도 원본은 남게.
 */
export async function savePhotoFiles(files: File[], pin: Pin): Promise<number> {
  const saved: { id: string; file: File }[] = [];
  for (const f of files) {
    if (!f.type.startsWith('image/') && !/\.(jpe?g|png|heic|heif|webp)$/i.test(f.name)) continue;
    const now = Date.now();
    const id = newId();
    await addPhoto({
      id,
      projectId: pin.projectId,
      pinId: pin.id,
      blob: f,
      thumb: f,
      mime: f.type || 'image/jpeg',
      origName: f.name,
      size: f.size,
      takenAt: f.lastModified || now,
      createdAt: now + saved.length,
    });
    saved.push({ id, file: f });
  }
  // 원본이 저장되면 「저장됨」이다 — 아래(촬영 시각·작은 그림)가 실패해도 오류로 알리지 않는다(같은 사진을 또 찍지 않게)
  for (const { id, file } of saved) {
    try {
      // 앨범·카톡으로 받은 사진은 파일 시각이 받은 때라, 사진 속 촬영 정보(EXIF)로 고친다(원본 저장 뒤에)
      const exifAt = await readExifTakenAt(file);
      if (exifAt !== null) await updatePhoto(id, { takenAt: exifAt });
    } catch {
      /* 촬영 시각은 파일 시각 그대로 */
    }
    try {
      await updatePhoto(id, { thumb: await makeThumb(file) });
    } catch {
      /* 브라우저가 못 여는 형식(HEIC 등) — 작은 그림 없이 원본만 둔다 */
    }
  }
  return saved.length;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function PinRecord(props: Props) {
  const { pin, sheet } = props;
  const [location, setLocation] = useState(pin.location);
  const [memo, setMemo] = useState(pin.memo);
  const [viewer, setViewer] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const [rec, setRec] = useState<Recording | null>(null);
  const [recMs, setRecMs] = useState(0);
  const [dict, setDict] = useState<Dictation | null>(null);
  const [interim, setInterim] = useState('');
  const memoRef = useRef(memo);
  memoRef.current = memo;
  const camRef = useRef<HTMLInputElement>(null);
  const albumRef = useRef<HTMLInputElement>(null);

  // 다른 핀으로 바뀌면 입력칸을 새로 채운다
  useEffect(() => {
    setLocation(pin.location);
    setMemo(pin.memo);
  }, [pin.id]);

  // 저장 실패를 숨기지 않는다(상태 줄·알림) — 실패한 값은 훅이 들고 있다가 다시 저장
  const [saveErr, setSaveErr] = useState('');
  const onSaveError = (e: unknown) => {
    setSaveErr(errorText(e));
    toast(`저장하지 못했어요 — ${errorText(e)}`, true);
  };
  const saveLoc = useDebouncedSave<string>((v) => updatePin(pin.id, { location: v.trim() }).then(() => setSaveErr('')), 500, onSaveError);
  const saveMemo = useDebouncedSave<string>((v) => updatePin(pin.id, { memo: v }).then(() => setSaveErr('')), 500, onSaveError);
  /** 앨범·카메라 앱 사진 저장 중(닫을 때 기다림) */
  const filesJobRef = useRef<Promise<unknown>>(Promise.resolve());
  /** 말로 메모하기가 끝나면(마지막 글이 들어온 뒤) 부른다 */
  const dictDoneRef = useRef<(() => void) | null>(null);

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
    if (dict) {
      const done = new Promise<void>((r) => (dictDoneRef.current = r));
      dict.stop();
      await Promise.race([done, sleep(1500)]);
    }
    if (rec) await stopRecording(rec);
    let failed = false;
    const saves = Promise.all([saveLoc.flush(), saveMemo.flush(), filesJobRef.current]).catch((e) => {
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
    props.onBusyChange?.(!!rec || !!dict);
  }, [rec, dict]);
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
      dict?.stop();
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
    const job = savePhotoFiles(files, pin);
    filesJobRef.current = job.catch(() => undefined);
    try {
      const n = await job;
      clearCameraMark();
      toast(n ? `사진 ${n}장 저장됨` : '사진 파일이 아니에요.', !n);
    } catch (err) {
      toast(errorText(err), true);
    }
  };

  const toggleRecord = async () => {
    if (rec) return stopRecording();
    try {
      dict?.stop();
      setRecMs(0);
      setRec(await startRecording());
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  const toggleDictation = () => {
    if (dict) {
      dict.stop();
      return;
    }
    const d = startDictation({
      onInterim: setInterim,
      onFinal: (text) => {
        if (!text) return;
        const cur = memoRef.current;
        const next = cur && !/\s$/.test(cur) ? `${cur} ${text}` : cur + text;
        setMemo(next);
        saveMemo.schedule(next);
      },
      onError: (m) => toast(m, true),
      onEnd: () => {
        setDict(null);
        setInterim('');
        dictDoneRef.current?.();
        dictDoneRef.current = null;
      },
    });
    setDict(d);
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

  const saving = location.trim() !== pin.location.trim() || memo !== pin.memo;
  const more = [
    pin.parts?.length ? '부위' : '',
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
      <button class={`btn ${props.photos.length ? 'btn-secondary' : 'btn-primary'} btn-block btn-big`} type="button" onClick={startCamera}>
        사진 찍기{props.photos.length ? ` (${props.photos.length}장)` : ''}
      </button>
      {props.photos.length > 0 ? (
        <div class="thumbs">
          {props.photos.map((p, i) => (
            <button key={p.id} type="button" class="thumb" onClick={() => setViewer(i)} aria-label={`사진 ${i + 1} 크게 보기`}>
              <img src={blobUrl(`thumb:${p.id}`, p.thumb)} alt={`사진 ${i + 1}`} loading="lazy" />
              <span class="n num">{i + 1}</span>
            </button>
          ))}
        </div>
      ) : (
        <p class="cap" style="margin:8px 0 0">휴대폰을 가로로 눕혀, 멀리서 한 장 → 가까이 한 장.</p>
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
          onShot={async (f) => {
            await savePhotoFiles([f], pin);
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

      {/* 2. 위치 이름 */}
      <label class="field">
        <span>위치 이름</span>
        <input
          class="input"
          value={location}
          list={listId}
          placeholder="예: 남자 화장실 천장"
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
      <PartChips pin={pin} />

      {/* 3. 메모 — 말로 입력이 먼저 */}
      <label class="field">
        <span>메모</span>
        <textarea
          class="textarea"
          value={memo}
          rows={3}
          placeholder="예: 천장 마감재 얼룩, 누수 흔적 의심"
          onInput={(e) => {
            const v = e.currentTarget.value;
            setMemo(v);
            saveMemo.schedule(v);
          }}
          onBlur={() => void saveMemo.flush().catch(onSaveError)}
        />
      </label>
      {canDictate() ? (
        <>
          <button class={`btn ${dict ? 'btn-danger' : 'btn-secondary'} btn-block`} style="margin-top:8px" type="button" onClick={toggleDictation}>
            {dict ? '다 말했어요' : '말로 메모하기'}
          </button>
          <p class="interim" aria-live="polite">
            {dict ? interim || '듣고 있어요. 말해 주세요…' : ''}
          </p>
        </>
      ) : (
        <p class="field-note">키보드의 마이크 단추를 누르고 말해도 글로 들어가요.</p>
      )}

      {/* 4. 녹음 */}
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
          {rec ? '녹음 멈추고 저장하기' : '녹음하기'}
        </button>
      ) : (
        <p class="cap">이 브라우저에서는 녹음을 할 수 없어요.</p>
      )}

      {/* 5. 더 적기 — 세움터용 칸은 필요할 때만 펼친다(위치 낱말은 층 이름으로 이미 골라져 있음) */}
      <details class="record-more field-more" open={moreOpen}>
        <summary>
          더 적기 <span class="cap">못 본 곳 · 잰 값 · 위치 낱말{moreSummary ? ` — ${moreSummary}` : ''}</span>
        </summary>
        <RecordFields pin={pin} sheetName={sheet.name} />
      </details>

      {/* 저장 상태 — 화면의 입력이 아니라 기기에 저장된 값(pin·사진·녹음)으로 보여 준다 */}
      <p class={`save-state${saving ? ' saving' : ''}${saving && saveErr ? ' failed' : ''}`} role="status" data-testid="save-state">
        {saving ? (saveErr ? `저장하지 못했어요 — ${saveErr} 「저장하고 닫기」를 눌러 다시 저장해 주세요.` : '저장하는 중…') : savedSummary}
      </p>

      {viewer !== null && <PhotoViewer items={viewerItems} start={viewer} onClose={() => setViewer(null)} onDelete={removePhoto} />}
    </div>
  );
}
