/**
 * 360 자리 하나(사무실 PC, 2026-12-30): 왼쪽 도면 · 오른쪽 돌려 보기와 자르는 칸 · 아래 이 층에서 보고서에 넣는 사진.
 * 자르기는 화면이 아니라 360 원본에서 다시 계산한다(lib/panoImage.ts). 원본은 바뀌지 않는다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { cutPano } from '../lib/panoImage';
import { jpegSize } from '../lib/panoFile';
import { cutFrom, cutName, movePano, saveCut } from '../lib/panoImport';
import { isCut, panoSpots } from '../lib/panoPin';
import { bearing, isBlurry, northOf, planDirection } from '../lib/panoView';
import { officeFloors, pinWord, withLost, wireProjectOf } from '../lib/officePhotos';
import { officeClient } from '../lib/officeUpload';
import { locationLabel } from '../lib/record';
import { api } from '../lib/sync/api';
import { sha256Hex } from '../lib/sync/files';
import type { ProjectView, ViewPhoto } from '../shared/sync-model';
import { BigPhoto, friendly } from './DashParts';
import { trashPhoto } from './DashTrash';
import { Thumb } from './DashFloor';
import { PanoSpotPicker, type Plans } from './PanoSpotPicker';
import { FRAME, PanoStage, StageButtons, type StageHandle } from './PanoStage';
import { PlanViewer } from './PlanViewer';
import { clock, saveBlob, thumbFile, ukey, type UrlMap } from './dashUtil';
import { runBusy, toast, useBackToClose } from './ui';

/** 도면에서 보는 방향은 이 PC 에만 적는다(360 사진에는 도면의 어느 쪽인지가 없다) */
const northKey = (photoId: string) => `pano-north:${photoId}`;
function loadNorth(photoId: string): number | null {
  try {
    const v = localStorage.getItem(northKey(photoId));
    return v === null || !Number.isFinite(Number(v)) ? null : Number(v);
  } catch {
    return null;
  }
}
/** 아래에 먼저 보여 줄 사진 수 */
const SHOW = 8;

export function PanoView(props: { pid: string; view: ProjectView; urls: UrlMap; plans: Plans; spotId: string; onSpot(id: string): void; onGather(): void; onChanged(): void | Promise<void>; onClose(): void }) {
  const { pid, urls, plans } = props;
  const view = useMemo(() => withLost(props.view), [props.view]);
  const spots = useMemo(() => panoSpots(view), [view]);
  const floors = useMemo(() => officeFloors(view), [view]);
  const planFloors = useMemo(() => new Set(view.sheets.filter((s) => s.kind === 'plan' && s.uploaded).map((s) => s.id)), [view]);
  const spot = spots.find((s) => s.pin.id === props.spotId) ?? spots[0];
  const [shotId, setShotId] = useState<string | null>(null);
  const shots = spot?.photos.filter((p) => p.uploaded) ?? [];
  // 여러 장이면 마지막에 찍은 것부터
  const shot = shots.find((p) => p.id === shotId) ?? shots.at(-1);
  const [file, setFile] = useState<{ id: string; blob: Blob; size: { width: number; height: number } } | null>(null);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  const stage = useRef<StageHandle | null>(null);
  const [look, setLook] = useState<{ yaw: number; hfov: number } | null>(null);
  const [north, setNorth] = useState<number | null>(null);
  const [aiming, setAiming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [hot, setHot] = useState<string | null>(null);
  const [big, setBig] = useState<{ id: string; name: string } | null>(null);
  const [more, setMore] = useState(false);
  /** 이 화면에서 마지막으로 잘라 넣기 시작한 때 — 그 뒤에 생긴 사진에 「방금 넣음」 */
  const [fresh, setFresh] = useState(Infinity);
  /** 넣었다는 말은 단추 옆 안내 자리에 — 알림으로 띄우면 그 안내를 가린다(2026-12-31 채점) */
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(''), 8000);
    return () => clearTimeout(t);
  }, [said]);
  useBackToClose(true, props.onClose);

  const sheetId = spot?.pin.sheetId;
  const plan = sheetId && planFloors.has(sheetId) ? plans.plans.get(sheetId) : undefined;
  useEffect(() => {
    if (sheetId && planFloors.has(sheetId)) void plans.load(sheetId);
    setHot(null);
    setMore(false);
  }, [sheetId]);
  useEffect(() => {
    setFile(null);
    setError('');
    setLook(null);
    setAiming(false);
    setSaid('');
    stage.current = null;
    if (!shot) return;
    setNorth(loadNorth(shot.id));
    let alive = true;
    (async () => {
      const url = (await api.urls(pid, [{ kind: 'photo', id: shot.id }])).urls[0]?.url;
      if (!url) throw new Error('none');
      const blob = await officeClient.fetchFile(url, shot.size);
      const size = await jpegSize(blob);
      if (!size) throw new Error('size');
      if (alive) setFile({ id: shot.id, blob, size });
    })().catch(() => alive && setError('360 사진을 받지 못했어요. 인터넷을 확인하고 다시 해 주세요.'));
    return () => void (alive = false);
  }, [shot?.id, nonce]);

  if (!spot) return null;
  const floor = floors.find((f) => f.sheet.id === sheetId);
  const aspect = plan && plan !== 'error' ? plan.width / plan.height : 1;

  const aim = (x: number, y: number) => {
    if (!look || !shot) return;
    if (Math.hypot((x - spot.pin.x) * aspect, y - spot.pin.y) < 0.02) return toast('360 자리에서 조금 떨어진 곳을 눌러 주세요.', true);
    const v = northOf(bearing(spot.pin, { x, y }, aspect), stage.current?.frame().yaw ?? look.yaw);
    setNorth(v);
    setAiming(false);
    try {
      localStorage.setItem(northKey(shot.id), String(Math.round(v * 10) / 10));
    } catch {
      /* 적어 두지 못해도 지금은 보인다 */
    }
  };

  const save = async () => {
    const at = stage.current?.frame();
    if (!at || !file || !shot || !sheetId) return;
    const since = Date.now();
    const res = await runBusy('사진 잘라 넣는 중', () =>
      friendly(async () => {
        const cut = await cutPano(file.blob, at, FRAME);
        const now = (await api.get(pid)).view;
        const how = await saveCut(
          pid,
          wireProjectOf(now.project!),
          now,
          { jpeg: cut.jpeg, thumb: cut.thumb, floor: { id: originalSheet(props.view, spot.pin.id), name: spot.sheet?.name ?? '' }, name: cutName(spot.title), takenAt: shot.takenAt },
          { client: officeClient, sha256: sha256Hex, now: () => Date.now() },
        );
        return { how, width: cut.width };
      }),
    );
    await props.onChanged();
    if (!res) return;
    if (res.how === 'added') setFresh(since);
    if (res.how === 'added') setSaid(isBlurry(res.width) ? '✓ 보고서 사진으로 넣었어요. 많이 키운 사진이라 흐릴 수 있어요.' : '✓ 보고서 사진으로 넣었어요.');
    else if (res.how === 'already') toast('똑같은 사진이 이미 들어 있어요.');
    else toast('전에 지운 사진과 같아요. 화면 맨 아래 「휴지통」에서 되살려 주세요.', true);
  };
  const move = async (pinId: string) => {
    setMoving(false);
    if (!shot || pinId === spot.pin.id) return;
    const ok = await runBusy('옮기는 중', () =>
      friendly(async () => {
        const now = (await api.get(pid)).view;
        await movePano(pid, wireProjectOf(now.project!), now, shot.id, pinId, officeClient, Date.now());
        return true;
      }),
    );
    await props.onChanged();
    if (!ok) return;
    toast(`「${spots.find((s) => s.pin.id === pinId)?.title ?? ''}」로 옮겼어요.`);
    props.onSpot(pinId);
  };

  const pinOf = new Map(floor?.groups.map((g) => [g.pin.id, g]));
  // 자른 것 먼저(나중에 자른 것부터), 그다음 휴대폰 사진
  const used = [...(floor?.photos ?? [])].sort((a, b) => Number(isCut(b)) - Number(isCut(a)) || (isCut(a) ? b.createdAt - a.createdAt : 0) || Number(b.pinId === hot) - Number(a.pinId === hot));
  const shown = more ? used : used.slice(0, SHOW);
  const label = (p: ViewPhoto): { name: string; from: string } => {
    if (isCut(p)) return { name: cutFrom(p.origName), from: '360에서 자름' };
    const g = pinOf.get(p.pinId);
    const word = floor?.sheet.kind === 'noplan' ? pinWord(floor.sheet) : '하자 핀';
    return { name: (g && locationLabel(g.pin)) || (p.takenAt ? clock(p.takenAt) : '사진'), from: g?.placed ? `휴대폰, ${word} ${g.label}` : '휴대폰' };
  };

  return (
    <section class="pano-view" data-testid="pano-view">
      <div class="dash-item-head">
        <h2>{spot.title}</h2>
        <button class="btn btn-secondary" type="button" onClick={props.onClose}>
          ‹ 도면으로
        </button>
      </div>
      <div class={`pano-two${sheetId && planFloors.has(sheetId) ? '' : ' noplan'}`}>
        <div class="pano-plan">
          {sheetId && planFloors.has(sheetId) ? (
            <div>
              {plan === 'error' ? (
                <p class="empty">도면을 불러오지 못했어요.</p>
              ) : plan ? (
                <PlanViewer
                  key={sheetId}
                  src={plan.src}
                  width={plan.width}
                  height={plan.height}
                  label={`${spot.sheet?.name ?? ''} 도면`}
                  under={{}}
                  resetKey={sheetId}
                  pins={[
                    ...(floor?.groups.filter((g) => g.placed) ?? []).map((g) => ({ id: g.pin.id, number: g.pin.number, label: g.label, x: g.pin.x, y: g.pin.y, hasPhoto: g.photos.length > 0 })),
                    ...spots
                      .filter((s) => s.pin.sheetId === sheetId)
                      .map((s) => ({
                        id: s.pin.id,
                        number: s.pin.number,
                        label: s.label,
                        x: s.pin.x,
                        y: s.pin.y,
                        hasPhoto: s.photos.some((p) => p.uploaded),
                        kind: 'pano' as const,
                        look: s === spot && north !== null && look && file ? { deg: planDirection(north, look.yaw), wide: look.hfov } : null,
                      })),
                  ]}
                  selectedId={spot.pin.id}
                  placing={aiming}
                  onPlace={aim}
                  hint={aiming ? '화면 가운데에 보이는 쪽을 도면에서 누르세요' : undefined}
                  onPinTap={(id) => (spots.some((s) => s.pin.id === id) ? (setShotId(null), props.onSpot(id)) : (setHot(id), toast(`하자 핀 ${pinOf.get(id)?.label ?? ''} 사진을 아래 앞쪽으로 옮겼어요`)))}
                />
              ) : (
                <p class="empty">도면 불러오는 중…</p>
              )}
            </div>
          ) : (
            <div class="pano-chips" role="group" aria-label="이 층의 360 자리">
              {spots
                .filter((s) => s.pin.sheetId === sheetId)
                .map((s) => (
                  <button key={s.pin.id} type="button" class="chip" aria-pressed={s === spot} onClick={() => (setShotId(null), props.onSpot(s.pin.id))}>
                    360 자리 {s.label}
                  </button>
                ))}
            </div>
          )}
          {sheetId && planFloors.has(sheetId) && <Legend blank={spots.some((s) => s.pin.sheetId === sheetId && !s.photos.some((p) => p.uploaded))} />}
          {file && shot && plan && plan !== 'error' && (
            <button class="link" type="button" data-testid="aim" onClick={() => setAiming(!aiming)}>
              {aiming ? '그만두기' : north === null ? '도면에 보는 방향 표시하기' : '보는 방향 고치기'}
            </button>
          )}
        </div>
        <div class="pano-main-side">
          {shots.length > 1 && (
            <div class="pano-chips" role="group" aria-label="이 자리의 360 사진">
              {shots.map((p) => (
                <button key={p.id} type="button" class="chip" aria-pressed={p === shot} onClick={() => setShotId(p.id)}>
                  {p.takenAt ? clock(p.takenAt) : '시각 모름'}
                </button>
              ))}
            </div>
          )}
          {!shot ? (
            <div class="pano-stage empty-stage">
              <div>
                <p>이 자리에는 아직 360 사진이 없어요.</p>
                <button class="btn btn-secondary" type="button" onClick={props.onGather}>
                  360 사진 넣기
                </button>
              </div>
            </div>
          ) : error ? (
            <div class="pano-stage empty-stage">
              <div>
                <p>{error}</p>
                <button class="btn btn-secondary" type="button" onClick={() => setNonce(nonce + 1)}>
                  다시 불러오기
                </button>
              </div>
            </div>
          ) : file?.id === shot.id && moving ? (
            // 옮기기 창도 같은 사진을 펼친다 → 뒤에 가려진 것은 내려 둔다(한 번에 하나만)
            <div class="pano-stage" />
          ) : file?.id === shot.id ? (
            <PanoStage
              key={shot.id}
              blob={file.blob}
              size={file.size}
              start={look?.yaw}
              onReady={(h) => (stage.current = h)}
              onLook={(yaw, hfov) => setLook({ yaw, hfov })}
              onError={setError}
            />
          ) : (
            <div class="pano-stage empty-stage">
              <p>360 사진 받는 중…</p>
            </div>
          )}
          {shot && !error && (
            <div class="pano-do">
              <p class={said ? 'said' : ''} role="status">{said || '끌어서 돌리고, 넣을 곳에 칸을 맞추세요'}</p>
              {/* 자르는 칸 모서리를 가리지 않게 사진 밖에 */}
              <StageButtons stage={stage} ready={!!look} />
              <button class="btn btn-primary" type="button" disabled={!look} onClick={save} data-testid="pano-cut">
                보고서 사진으로 넣기
              </button>
            </div>
          )}
        </div>
      </div>

      <div class="pano-used" data-testid="pano-used">
        <h3>{spot.sheet?.name ?? '이 층'}에서 보고서에 넣는 사진</h3>
        {used.length === 0 && <p class="cap">아직 없어요.</p>}
        <div class="pano-used-grid">
          {shown.map((p) => {
            const f = thumbFile(p);
            const t = label(p);
            return (
              <div key={p.id} class={`pano-used-one${p.pinId === hot ? ' hot' : ''}`} data-testid="used-photo" data-cut={isCut(p)}>
                <button type="button" class="thumb" disabled={!p.uploaded} aria-label={`${t.name} 크게 보기`} onClick={() => setBig({ id: p.id, name: isCut(p) ? p.origName : `${t.name}.jpg` })}>
                  <Thumb src={f ? urls.get(ukey(f.kind, f.id)) : null} uploaded={p.uploaded} />
                </button>
                <strong>{t.name}</strong>
                <span class="cap num">{t.from}</span>
                {isCut(p) && p.createdAt >= fresh && <span class="pano-fresh">✓ 방금 넣음</span>}
                {isCut(p) && (
                  <button class="link" type="button" onClick={async () => (await trashPhoto(pid, p, '자른')) && props.onChanged()}>
                    빼기
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {used.length > SHOW && !more && (
          <button class="link" type="button" onClick={() => setMore(true)}>
            나머지 {used.length - SHOW}장 보기 ›
          </button>
        )}
      </div>

      {shot && (
        <div class="link-row pano-etc">
          <button class="link" type="button" disabled={!file} onClick={() => file && saveBlob(file.blob, shot.origName || `${spot.title}.jpg`)}>
            360 원본 받기
          </button>
          <button class="link" type="button" onClick={() => ((stage.current = null), setMoving(true))}>
            다른 자리로 옮기기
          </button>
          <button class="link" type="button" onClick={async () => (await trashPhoto(pid, shot, `${spot.title}의 360`)) && props.onChanged()}>
            이 360 사진 빼기
          </button>
        </div>
      )}
      {moving && shot && (
        <PanoSpotPicker
          title="다른 자리로 옮기기"
          spots={spots}
          planFloors={planFloors}
          plans={plans}
          shot={file?.id === shot.id ? { ...file, start: look?.yaw } : null}
          near={spot.pin.id}
          from={spot.pin.id}
          onPick={(id) => void move(id)}
          onClose={() => setMoving(false)}
        />
      )}
      {big && <BigPhoto pid={pid} at={{ kind: 'photo', id: big.id, name: big.name }} onClose={() => setBig(null)} />}
    </section>
  );
}

/** withLost 가 모아 둔 층이 아니라 기록에 적힌 진짜 층 id */
const originalSheet = (view: ProjectView, pinId: string): string => view.panos!.pins.find((p) => p.id === pinId)!.sheetId;

export const Legend = (props: { blank: boolean }) => (
  <p class="pano-legend">
    <span>
      <i class="sq" /> 360 사진 있음
    </span>
    {props.blank && (
      <span>
        <i class="blank" /> 360 사진 없음
      </span>
    )}
    <span>
      <i class="dot" /> 하자 핀
    </span>
  </p>
);
