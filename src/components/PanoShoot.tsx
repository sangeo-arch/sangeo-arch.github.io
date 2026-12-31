/**
 * 「360 촬영」(2026-12-30) — 360 카메라를 맡은 한 사람이 쓰는 화면. 앱은 카메라를 열지 않는다.
 * 선 자리를 도면에서 한 번 누르면 그대로 저장되고, 360 카메라로 찍은 뒤 다음 자리를 누른다.
 * 누른 때가 나중에 사무실에서 360 사진의 자리를 찾는 열쇠다(lib/panoPair.ts) → **누른 다음에 찍는 순서**를 화면이 말해 준다.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { deletePin, newId, putPin, updatePin } from '../lib/db';
import { newPanoPin, noteGone, panoName, pressAgain, pressTimes } from '../lib/panoPin';
import { clearShooting, markShooting } from '../lib/lastFloor';
import { whyKeepPanos } from '../lib/panoServer';
import { isNoPlan, type Pin, type ProjectData } from '../lib/types';
import { PlanViewer } from './PlanViewer';
import { BottomSheet, confirmDialog, errorText, runBusy, toast, useBackToClose } from './ui';

/** 방금 누른 자리를 또 누르면(빠른 두 번 톡) 창을 띄우지 않는 시간 */
const DOUBLE_MS = 700;

export function PanoShoot(props: { data: ProjectData; startId: string; onClose(sheetId: string): void }) {
  const { data } = props;
  const { sheets } = data;
  const panos = data.panos ?? [];
  const [sheetId, setSheetId] = useState(props.startId);
  const sheet = sheets.find((s) => s.id === sheetId) ?? sheets[0];
  /** 지금 서 있는 자리(마지막에 누른 곳) */
  const [nowId, setNowId] = useState<string | null>(null);
  /** 눌러서 연 자리 */
  const [openId, setOpenId] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const busy = useRef(false);
  const placedAt = useRef(0);
  /** 저장은 됐고 화면 자료에는 아직 안 들어온 자리 — 빠르게 이어 눌러도 번호가 겹치지 않게 */
  const fresh = useRef<Pin[]>([]);
  useBackToClose(true, () => (movingId ? setMovingId(null) : props.onClose(sheet.id)));
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [sheet.id]);

  // 여기서 층을 바꿔도 주소는 처음 층 → 뒤에서 앱이 꺼졌다 다시 열려도 찍던 층의 이 화면으로 오게 적어 둔다
  useEffect(() => markShooting({ sheetId: sheet.id, waiting: 0, pano: true }), [sheet.id]);
  useEffect(() => clearShooting, []);

  const here = panos.filter((p) => p.sheetId === sheet.id);
  const now = panos.find((p) => p.id === nowId);
  const open = panos.find((p) => p.id === openId);
  const noPlan = isNoPlan(sheet);

  const guard = async (job: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await job();
    } catch (e) {
      toast(`자리를 저장하지 못했어요. 다시 눌러 주세요. ${errorText(e)}`, true);
    } finally {
      busy.current = false;
    }
  };
  const place = (x: number, y: number) =>
    guard(async () => {
      // 빠른 두 번 톡이 자리 둘이 되지 않게(옮긴 바로 뒤도)
      if (Date.now() - placedAt.current < DOUBLE_MS) return;
      if (movingId) {
        await updatePin(movingId, { x, y });
        placedAt.current = Date.now();
        setMovingId(null);
        toast('자리를 옮겼어요');
        return;
      }
      const have = new Set(panos.map((p) => p.id));
      fresh.current = fresh.current.filter((p) => !have.has(p.id));
      const pin = newPanoPin(newId(), sheet, [...panos, ...fresh.current], x, y, Date.now());
      await putPin(pin);
      fresh.current.push(pin);
      placedAt.current = Date.now();
      setNowId(pin.id);
      navigator.vibrate?.(30);
    });
  const again = (pin: Pin) =>
    guard(async () => {
      const at = Date.now();
      await updatePin(pin.id, (p) => pressAgain(p, at));
      setNowId(pin.id);
      setOpenId(null);
    });
  const remove = async (pin: Pin) => {
    const keep = await runBusy('확인하는 중', () => whyKeepPanos(data.project.id, [pin], '자리'));
    if (keep) return toast(keep, true);
    const ok = await confirmDialog({
      title: `${panoName(pin.number)}번을 지울까요?`,
      message: '도면에서 이 자리가 없어지고 되돌릴 수 없어요. 사무실에서 이 자리에 이미 넣은 360 사진이 있으면 함께 안 보이게 돼요.',
      confirmLabel: '자리 지우기',
      danger: true,
    });
    if (!ok) return;
    await guard(async () => {
      // 지운 자리에서 찍은 사진이 바로 앞자리로 저절로 들어가지 않게, 남은 자리에 누른 때를 적어 둔다
      const last = (p: Pin) => pressTimes(p).at(-1)!;
      const keep = panos.filter((p) => p.id !== pin.id).sort((a, b) => last(b) - last(a))[0];
      const at = Date.now();
      if (keep) await updatePin(keep.id, (p) => noteGone(p, pin, at));
      await deletePin(pin.id);
      setOpenId(null);
      if (nowId === pin.id) setNowId(null);
      toast('자리를 지웠어요');
    });
  };
  const tapSpot = (id: string) => {
    if (id === nowId && Date.now() - placedAt.current < DOUBLE_MS) return;
    setOpenId(id);
  };

  return (
    <div class="field-screen" data-testid="pano-shoot">
      <div class="topbar">
        <button class="back" type="button" onClick={() => props.onClose(sheet.id)}>
          ‹ 도면
        </button>
        <span class="title">{data.project.name} · 360 촬영</span>
      </div>
      <div class="tabs" role="tablist" aria-label="층" ref={tabs}>
        {sheets.map((s) => {
          const n = panos.filter((p) => p.sheetId === s.id).length;
          return (
            <button
              key={s.id}
              class="tab"
              role="tab"
              type="button"
              aria-selected={s.id === sheet.id}
              onClick={() => {
                setSheetId(s.id);
                setMovingId(null);
                if (s.id !== sheet.id) setNowId(null);
              }}
            >
              {s.name}
              {n > 0 && (
                <span class="count num" aria-label={`360 자리 ${n}곳`}>
                  {n}곳
                </span>
              )}
            </button>
          );
        })}
      </div>
      {noPlan ? (
        <div class="noplan-list">
          {here.length === 0 ? (
            <div class="noplan-box">
              <p style="margin:0">도면 없는 곳이에요. 설 자리마다 아래 단추를 누르고 찍어 주세요.</p>
            </div>
          ) : (
            <ul class="list">
              {here.map((p) => (
                <li key={p.id}>
                  <button class="row-btn" type="button" onClick={() => tapSpot(p.id)}>
                    <span class={`pin pano${p.id === nowId ? ' selected' : ''}`} style="position:static;margin:0;flex:none">
                      {p.number}
                    </span>
                    <span class="main">
                      <span class="name">{panoName(p.number)}</span>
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
            resetKey={`pano:${sheet.id}`}
            pins={here.map((p) => ({ id: p.id, number: p.number, x: p.x, y: p.y, hasPhoto: true, kind: 'pano' as const }))}
            selectedId={openId ?? nowId}
            movingId={movingId}
            placing
            onPlace={(x, y) => void place(x, y)}
            onPlaceOnPin={(id, x, y) => (movingId ? void place(x, y) : tapSpot(id))}
          />
        </div>
      )}
      <div class={`field-bottom pano-bottom${noPlan ? ' stack' : ''}`} aria-live="polite">
        {noPlan && (
          <button class="btn btn-primary btn-big" type="button" onClick={() => void place(0.5, 0.5)}>
            선 자리 더하기
          </button>
        )}
        <p class="pano-say" data-testid="pano-say">
          {movingId ? (
            '새 자리를 누르세요'
          ) : now && now.sheetId === sheet.id ? (
            <>
              <span>
                <strong class="num">{now.number}번</strong>에서 카메라로 찍으세요
              </span>
              <span class="cap">{noPlan ? '잘못 더했으면 위에서 그 자리를 누르세요' : '옮기면 새 자리를 누르세요'}</span>
              {!noPlan && <span class="cap">잘못 눌렀으면 네모를 누르세요</span>}
            </>
          ) : noPlan ? (
            '자리를 더한 다음에 찍으세요'
          ) : (
            '선 자리를 도면에서 누르세요'
          )}
        </p>
        {movingId ? (
          <button class="btn btn-secondary" type="button" onClick={() => setMovingId(null)}>
            그만두기
          </button>
        ) : (
          <button class="btn btn-secondary" type="button" onClick={() => props.onClose(sheet.id)}>
            끝내기
          </button>
        )}
      </div>
      {open && (
        <BottomSheet title={panoName(open.number)} onClose={() => setOpenId(null)}>
          <div class="pano-acts">
            <button class="btn btn-primary btn-big" type="button" onClick={() => void again(open)}>
              여기서 다시 찍기
            </button>
            {!noPlan && (
              <button class="btn btn-secondary" type="button" onClick={() => (setMovingId(open.id), setOpenId(null))}>
                자리 옮기기
              </button>
            )}
            <button class="btn btn-danger" type="button" onClick={() => void remove(open)}>
              자리 지우기
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
