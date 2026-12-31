/** 360 사진 한 장의 자리를 도면에서 고르기(2026-12-30) — 「360 사진 넣기」와 360 화면의 「다른 자리로 옮기기」가 같이 쓴다 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PanoSpot } from '../lib/panoPin';
import type { PlanImage } from './DashParts';
import { PanoStage, StageButtons, type StageHandle } from './PanoStage';
import { PlanViewer } from './PlanViewer';
import { useBackToClose } from './ui';
import { clock } from './dashUtil';

export interface Plans {
  plans: Map<string, PlanImage | 'error'>;
  load(id: string): Promise<void>;
}
/** 층마다 360 자리(목록 순서 그대로) */
export function spotFloors(spots: readonly PanoSpot[]): { id: string; name: string; spots: PanoSpot[] }[] {
  const m = new Map<string, { id: string; name: string; spots: PanoSpot[] }>();
  for (const s of spots) {
    const f = m.get(s.pin.sheetId) ?? { id: s.pin.sheetId, name: s.sheet?.name || '층 이름 모름', spots: [] };
    f.spots.push(s);
    m.set(s.pin.sheetId, f);
  }
  return [...m.values()];
}

export function PanoSpotPicker(props: {
  title: string;
  spots: PanoSpot[];
  planFloors: ReadonlySet<string>;
  plans: Plans;
  /** 돌려 볼 360 사진(아직 여는 중이면 null). start = 처음 보이는 쪽 */
  shot: { blob: Blob; size: { width: number; height: number }; start?: number } | null;
  /** 돌려 볼 그림을 만들지 못했다 */
  broken?: boolean;
  note?: string;
  /** 먼저 골라 둘 자리(그 층이 먼저 열린다) */
  near: string | null;
  /** 층만 열고 자리는 사람이 고르게 */
  choose?: boolean;
  /** 옮길 때: 지금 있는 자리 */
  from?: string;
  /** 이미 자리를 찾은 사진: 맞는지 보고, 틀리면 고치게 */
  own?: string | null;
  /** 이번에 다른 사진이 들어갈 자리 — 이미 사진이 있는 자리처럼 색을 채운다 */
  taken?: ReadonlySet<string>;
  extra?: { label: ComponentChildren; run(): void };
  onPick(pinId: string): void;
  onClose(): void;
}) {
  const { spots, plans } = props;
  const floors = spotFloors(spots);
  const [picked, setPicked] = useState(props.choose ? null : props.near);
  const [floorId, setFloorId] = useState(spots.find((s) => s.pin.id === props.near)?.pin.sheetId ?? floors[0]?.id);
  const floor = floors.find((f) => f.id === floorId) ?? floors[0];
  const spot = spots.find((s) => s.pin.id === picked);
  const stage = useRef<StageHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const right = !!props.own && picked === props.own;
  const stay = !!props.from && picked === props.from;
  const has = (s: PanoSpot) => !!props.taken?.has(s.pin.id) || s.photos.some((p) => p.uploaded);
  const plan = floor && props.planFloors.has(floor.id) ? plans.plans.get(floor.id) : undefined;
  useBackToClose(true, props.onClose);
  useEffect(() => {
    if (floor && props.planFloors.has(floor.id)) void plans.load(floor.id);
  }, [floor?.id]);
  return (
    <div class="cam-cover pano-picker" role="dialog" aria-modal="true" aria-label={props.title} data-testid="spot-picker">
      <div class="topbar">
        <button class="back" type="button" onClick={props.onClose}>
          ‹ 뒤로
        </button>
        <span class="title">{props.title}</span>
      </div>
      <div class="pano-see">
        <div class="cover-lead">
          <span>
            <strong>{props.own ? '사진과 자리가 맞는지 보세요' : plan ? '찍은 자리의 네모를 누르세요' : '찍은 자리를 누르세요'}</strong>
            <span class="cap pano-note">{props.own ? '틀리면 도면에서 맞는 네모를 누르세요' : props.note || '사진을 돌려 보며 도면과 견주세요'}</span>
          </span>
        </div>
        {/* 사진이 늦게 떠도 칸을 미리 잡아 둔다 — 도면은 처음 크기에 한 번만 맞추므로, 칸이 줄면 아래 네모가 가려진다 */}
        <div class="pano-turn">
          {props.shot && !error ? (
            <PanoStage plain blob={props.shot.blob} size={props.shot.size} start={props.shot.start} onReady={(h) => ((stage.current = h), setReady(true))} onError={setError} />
          ) : (
            <div class="pano-stage empty-stage">
              <p>{error || (props.broken ? '이 사진은 돌려 볼 수 없어요. 찍은 시각을 보고 골라 주세요.' : '360 사진 여는 중…')}</p>
            </div>
          )}
          <StageButtons stage={stage} ready={ready} />
        </div>
      </div>
      <div class="tabs" role="tablist" aria-label="층">
        {floors.map((f) => (
          <button key={f.id} class="tab" role="tab" type="button" aria-selected={f.id === floor?.id} onClick={() => setFloorId(f.id)}>
            {f.name}
          </button>
        ))}
      </div>
      {plan && plan !== 'error' ? (
        <div class="plan-wrap">
          <PlanViewer
            key={floor.id}
            label={`${floor.name} 도면`}
            src={plan.src}
            width={plan.width}
            height={plan.height}
            resetKey={floor.id}
            hint={floor.spots.some(has) ? '색이 찬 네모는 사진이 정해진 자리예요' : undefined}
            pins={floor.spots.map((s) => ({ id: s.pin.id, number: s.pin.number, label: s.label, x: s.pin.x, y: s.pin.y, hasPhoto: has(s), kind: 'pano' as const }))}
            selectedId={picked}
            onPinTap={setPicked}
          />
        </div>
      ) : (
        <div class="cover-body">
          {floor && props.planFloors.has(floor.id) && !plan ? (
            <p class="empty">도면 불러오는 중…</p>
          ) : (
            <div class="dash-floor-pick">
              {floor?.spots.map((s) => (
                <button key={s.pin.id} class="btn btn-secondary" type="button" aria-pressed={s.pin.id === picked} onClick={() => setPicked(s.pin.id)}>
                  <span>360 자리 {s.label}</span>
                  <span class="cap num">{clock(s.pin.createdAt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {spot && !stay && !right && has(spot) && (
        <p class="pano-full" role="status" data-testid="spot-full">
          이미 사진이 있는 자리예요. 그대로 하면 이 자리에 사진이 한 장 더 생겨요.
        </p>
      )}
      <div class="field-bottom pano-pick-foot">
        {props.extra && (
          <button class="btn btn-secondary" type="button" onClick={props.extra.run}>
            {props.extra.label}
          </button>
        )}
        <button class="btn btn-primary" type="button" disabled={!spot || stay} onClick={() => spot && !stay && props.onPick(spot.pin.id)}>
          {stay ? '옮길 자리를 누르세요' : right ? '이 자리가 맞아요' : spot ? `「${spot.title}」로 하기` : '자리를 아직 안 골랐어요'}
        </button>
      </div>
    </div>
  );
}
