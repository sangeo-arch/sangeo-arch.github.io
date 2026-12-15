/**
 * 휴대폰 사진 넣기(사무실 PC, 2026-12-15) — 앱 없이 휴대폰 카메라로만 찍은 사진을 나중에 층별로 정리해 넣는다.
 * 1) 사진 고르기 → 2) 찍은 시각으로 묶인 사진마다 층 고르기 → 3) 넣기. 원본은 그대로 올린다(lib/officeImport.ts).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { readExifTakenAt } from '../lib/exif';
import { makeThumb } from '../lib/images';
import { formatBytes } from '../lib/naming';
import { bundlePhotos, dropPhoto, importPhotos, isHeic, joinBundle, photoMime, splitBundle, takenAtFromName, type ImportResult, type PhotoBundle, type PickedPhoto } from '../lib/officeImport';
import { wireProjectOf } from '../lib/officePhotos';
import { eachOf, officeClient } from '../lib/officeUpload';
import { api } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import { MAX_BYTES, type ProjectView } from '../shared/sync-model';
import { FloorPicker, friendly, useLeaveGuard, type AnyFloor } from './DashParts';
import { BottomSheet, confirmDialog, runBusy, toast } from './ui';

interface Preview {
  blob: Blob | null;
  url: string | null;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const day = (ms: number) => new Date(ms).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
function bundleTitle(b: PhotoBundle, showDay: boolean): string {
  const a = b.photos[0].takenAt;
  const z = b.photos.at(-1)!.takenAt;
  if (a === null || z === null) return '찍은 시각을 모르는 사진';
  const from = `${showDay ? `${day(a)} ` : ''}${clock(a)}`;
  return clock(a) === clock(z) ? from : `${from} ~ ${clock(z)}`;
}

export function ImportPanel(props: { pid: string; view: ProjectView; onChanged(): void | Promise<void>; onClose(): void }) {
  const { pid, view } = props;
  const [bundles, setBundles] = useState<PhotoBundle[]>([]);
  const [made, setMade] = useState<AnyFloor[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [look, setLook] = useState<{ bundle: PhotoBundle; photo: PickedPhoto } | null>(null);
  const previews = useRef(new Map<string, Preview>());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => previews.current.forEach((p) => p.url && URL.revokeObjectURL(p.url)), []);
  useLeaveGuard(bundles.length > 0 && !result);

  const floors: AnyFloor[] = [...view.sheets, ...made.filter((m) => !view.sheets.some((s) => s.id === m.id))];
  const floorOf = (id: string) => floors.find((f) => f.id === id);
  const total = bundles.reduce((n, b) => n + b.photos.length, 0);
  const ready = bundles.filter((b) => b.floor);
  const readyCount = ready.reduce((n, b) => n + b.photos.length, 0);
  const days = new Set(bundles.flatMap((b) => b.photos).map((p) => (p.takenAt === null ? '' : day(p.takenAt))));
  days.delete('');

  const onPicked = async (list: File[]) => {
    const bad: string[] = [];
    const good: PickedPhoto[] = [];
    for (const [i, f] of list.entries()) {
      const mime = photoMime(f);
      if (!mime || f.size === 0 || f.size > MAX_BYTES.photo) bad.push(f.name);
      else good.push({ key: `p${i}`, file: f, name: f.name, mime, takenAt: null });
    }
    setSkipped(bad);
    setResult(null);
    if (!good.length) return toast('넣을 수 있는 사진이 없어요. 사진 파일(JPG·PNG·HEIC)을 골라 주세요.', true);
    previews.current.forEach((p) => p.url && URL.revokeObjectURL(p.url));
    previews.current = new Map();
    await runBusy('사진 읽는 중', async (progress) => {
      let n = 0;
      await eachOf(
        3,
        good,
        async (p) => {
          p.takenAt = (await readExifTakenAt(p.file)) ?? takenAtFromName(p.name);
          const blob = isHeic(p.mime) ? null : await makeThumb(p.file).catch(() => null);
          previews.current.set(p.key, { blob, url: blob && URL.createObjectURL(blob) });
          progress('사진 읽는 중', ++n, good.length);
        },
        () => {},
      );
      setBundles(bundlePhotos(good));
    });
  };

  const run = async (jobs: PhotoBundle[]) => {
    const left = total - readyCount;
    if (left) {
      const ok = await confirmDialog({
        title: `층을 안 고른 사진 ${left}장이 있어요`,
        message: `층을 고른 ${readyCount}장만 넣어요. 남은 사진은 나중에 다시 골라 넣을 수 있어요.`,
        confirmLabel: `${readyCount}장만 넣기`,
        cancelLabel: '층 더 고르기',
      });
      if (!ok) return;
    }
    const res = await runBusy('사진 넣는 중', (progress) =>
      friendly(async () => {
        const now = (await api.get(pid)).view;
        return importPhotos(
          pid,
          wireProjectOf(now.project!),
          now,
          jobs.map((b) => ({ photos: b.photos, floor: now.sheets.find((s) => s.id === b.floor) ?? floorOf(b.floor)! })),
          { client: officeClient, sha256: sha256Hex, thumb: async (p) => previews.current.get(p.key)?.blob ?? null, now: () => Date.now() },
          (d, t) => progress('사진 넣는 중', d, t),
        );
      }),
    );
    // 중간에 끊겼어도 들어간 사진은 화면에 보이게
    await props.onChanged();
    if (res) setResult(res);
  };

  const retry = () => {
    const keys = new Set(result!.failed.map((p) => p.key));
    const rest = bundles.map((b) => ({ ...b, photos: b.photos.filter((p) => keys.has(p.key)) })).filter((b) => b.floor && b.photos.length);
    setBundles(rest);
    setResult(null);
  };

  const close = async () => {
    if (bundles.length && !result) {
      const ok = await confirmDialog({ title: '사진 넣기를 그만둘까요?', message: '아직 넣지 않은 사진은 이 PC에 그대로 있어요. 나눠 둔 것과 고른 층은 사라져요.', confirmLabel: '그만두기', cancelLabel: '계속하기' });
      if (!ok) return;
    }
    props.onClose();
  };

  return (
    <section data-testid="import-panel">
      <div class="dash-item-head">
        <h2>휴대폰 사진 넣기</h2>
        <button class="btn btn-secondary" type="button" onClick={close}>
          ‹ 층별로 보기
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        hidden
        data-testid="import-input"
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          if (list.length) void onPicked(list);
        }}
      />

      {result ? (
        <Result result={result} onRetry={retry} onMore={() => (setBundles([]), setResult(null), setSkipped([]))} onClose={props.onClose} />
      ) : bundles.length === 0 ? (
        <>
          <p class="lead">
            앱 없이 휴대폰 카메라로 찍은 사진을 이 점검에 넣어요. 사진을 이 PC에 옮겨 둔 다음 한꺼번에 고르세요. 찍은 시각을 보고 묶어 드리면 묶음마다 층만 고르면 돼요. 여러 사람이 찍었으면 <strong>한 사람 것씩</strong> 넣어 주세요(같은 때에 다른 층을 찍은 사진이 한 묶음으로 섞여요).
          </p>
          <button class="btn btn-primary" type="button" onClick={() => input.current?.click()}>
            사진 고르기
          </button>
        </>
      ) : (
        <>
          <p class="lead">
            사진 {total}장을 찍은 시각으로 묶었어요. 묶음마다 층을 골라 주세요. 한 묶음에 두 층이 섞였으면 <strong>새 층이 시작되는 사진</strong>을 누르세요.
          </p>
          {skipped.length > 0 && (
            <p class="notice">
              넣을 수 없는 파일 {skipped.length}개는 뺐어요(동영상이거나 {formatBytes(MAX_BYTES.photo)}보다 큰 파일): {skipped.slice(0, 5).join(', ')}
              {skipped.length > 5 ? ' …' : ''}
            </p>
          )}
          {bundles.map((b, i) => {
            const f = floorOf(b.floor);
            return (
              <div class="dash-group" key={b.id} data-testid="bundle">
                <div class="dash-pin-head">
                  <h3>
                    {bundleTitle(b, days.size > 1)} <span class="cap num">사진 {b.photos.length}장</span>
                  </h3>
                  {i > 0 && (
                    <button class="link" type="button" onClick={() => setBundles(joinBundle(bundles, b.id))}>
                      위 묶음과 합치기
                    </button>
                  )}
                </div>
                <button class="btn btn-secondary dash-bundle-floor" type="button" onClick={() => setPickFor(b.id)}>
                  {f ? `${f.name} · 바꾸기` : '층 고르기'}
                </button>
                {!f && <span class="dash-not-yet">아직 안 골랐어요</span>}
                <div class="thumbs dash-small-thumbs">
                  {b.photos.map((p) => {
                    const pre = previews.current.get(p.key);
                    return (
                      <button key={p.key} class="thumb" type="button" aria-label={`${p.name} 나누거나 빼기`} onClick={() => setLook({ bundle: b, photo: p })}>
                        {pre?.url ? <img src={pre.url} alt="" loading="lazy" /> : <span class="cap">{p.name}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div class="dash-bar-space" />
          <div class="bottombar dash-bar">
            <div class="inner">
              <span class="hint num">
                {total}장 중 {readyCount}장 층 고름
              </span>
              <button class="btn btn-primary" type="button" disabled={readyCount === 0} onClick={() => run(ready)}>
                {readyCount ? `${readyCount}장 넣기` : '넣기'}
              </button>
            </div>
          </div>
        </>
      )}

      {pickFor && (
        <FloorPicker
          title="어느 층에서 찍은 사진인가요?"
          floors={floors}
          onClose={() => setPickFor(null)}
          onPick={(f) => {
            if (!floors.some((x) => x.id === f.id)) setMade([...made, f]);
            setBundles(bundles.map((b) => (b.id === pickFor ? { ...b, floor: f.id } : b)));
            setPickFor(null);
          }}
        />
      )}
      {look && (
        <BottomSheet title={look.photo.takenAt === null ? look.photo.name : `${clock(look.photo.takenAt)}에 찍은 사진`} onClose={() => setLook(null)}>
          <LocalPhoto photo={look.photo} />
          <div class="btn-row" style="margin-top:12px">
            <button class="btn btn-secondary" type="button" onClick={() => (setBundles(dropPhoto(bundles, look.photo.key)), setLook(null))}>
              이 사진은 넣지 않기
            </button>
            {look.bundle.photos[0].key !== look.photo.key && (
              <button class="btn btn-primary" type="button" onClick={() => (setBundles(splitBundle(bundles, look.bundle.id, look.photo.key)), setLook(null))}>
                이 사진부터 다른 층
              </button>
            )}
          </div>
        </BottomSheet>
      )}
    </section>
  );
}

/** 고른 파일을 그대로 크게(아직 올리기 전) */
function LocalPhoto(props: { photo: PickedPhoto }) {
  const [url, setUrl] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const u = URL.createObjectURL(props.photo.file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [props.photo]);
  if (bad) return <p class="empty">이 화면에서는 볼 수 없는 사진이에요(아이폰 사진 형식). 원본은 그대로 들어가요.</p>;
  return url ? <img class="dash-local-photo" src={url} alt={props.photo.name} onError={() => setBad(true)} /> : null;
}

function Result(props: { result: ImportResult; onRetry(): void; onMore(): void; onClose(): void }) {
  const { added, already, inTrash, failed } = props.result;
  const floors = [...new Set(already.map((a) => a.floor).filter(Boolean))];
  return (
    <div data-testid="import-result">
      <div class="box">
        <p>
          <strong>{added ? `사진 ${added}장을 넣었어요.` : '새로 넣은 사진이 없어요.'}</strong>
        </p>
        {already.length > 0 && (
          <p>
            {already.length}장은 이미 들어 있어서 넣지 않았어요{floors.length ? `(${floors.join(', ')})` : ''}.
          </p>
        )}
        {inTrash.length > 0 && <p>{inTrash.length}장은 전에 지운 사진이라 넣지 않았어요. 필요하면 화면 맨 아래 「휴지통」에서 되살려 주세요.</p>}
        {failed.length > 0 && (
          <p style="color:var(--danger)">
            {failed.length}장은 넣지 못했어요: {failed.slice(0, 5).map((p) => p.name).join(', ')}
            {failed.length > 5 ? ' …' : ''}
          </p>
        )}
      </div>
      <div class="dash-tools">
        {failed.length > 0 ? (
          <button class="btn btn-primary" type="button" onClick={props.onRetry}>
            못 넣은 {failed.length}장 다시 넣기
          </button>
        ) : (
          <button class="btn btn-primary" type="button" onClick={props.onClose}>
            층별로 보기
          </button>
        )}
        <button class="btn btn-secondary" type="button" onClick={props.onMore}>
          사진 더 넣기
        </button>
      </div>
    </div>
  );
}
