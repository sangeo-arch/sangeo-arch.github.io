/**
 * 분류 고르기(2026-12-16): 8가지 중 하나. 안 골라도 된다. 고르면 그 분류에 이어지는 칸만 보인다.
 * 누르는 즉시 저장하고(다시 누르면 빠짐), 저장은 늘 「저장된 값에서」 만든다 — 빠르게 여러 개 눌러도 앞의 누름이 남게.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { updatePin } from '../lib/db';
import { COUNT, FIELD_CLASSES, classOf, measureValue, pickClass, setMeasure, toggleDetail } from '../lib/fieldClass';
import type { Pin } from '../lib/types';
import { errorText, toast } from './ui';

type Fields = Pick<Pin, 'parts' | 'measures'>;

export function ClassPicker(props: { pin: Pin; big?: boolean }) {
  const { pin } = props;
  // 화면 값은 누르자마자 바꾸고 저장은 뒤따라간다. 저장이 다 끝나면 저장된 값으로 맞춘다
  const [val, setVal] = useState<Fields>({ parts: pin.parts, measures: pin.measures });
  const saving = useRef(0);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  useEffect(() => {
    if (saving.current === 0) setVal({ parts: pin.parts, measures: pin.measures });
  }, [pin.id, pin.updatedAt]);
  const change = (fn: (p: Fields) => Fields) => {
    // 아이폰은 단추를 눌러도 입력칸 초점이 남아 「잰 값」의 옛 내용이 이 값을 덮을 수 있다 — 먼저 입력을 마친다
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    setVal((v) => ({ ...v, ...fn(v) }));
    saving.current += 1;
    updatePin(pin.id, fn)
      .then((p) => p && saving.current === 1 && setVal({ parts: p.parts, measures: p.measures }))
      .catch((e) => {
        setVal({ parts: pinRef.current.parts, measures: pinRef.current.measures });
        toast(`분류를 저장하지 못했어요. ${errorText(e)}`, true);
      })
      .finally(() => {
        saving.current -= 1;
      });
  };

  const c = classOf(val);
  const [choosing, setChoosing] = useState(false);
  // 기록 창에서는 고른 것만 한 줄로 보이고 「고치기」로 편다(칸 10여 개가 위치 이름·메모를 밀어내지 않게, 2026-12-31). 막 고른 분류는 편 채로
  const [open, setOpen] = useState(!!props.big);
  if (!c || choosing)
    return (
      <div class={`class-pick${props.big ? ' big' : ''}`} role="group" aria-label="분류">
        {props.big ? <h2 class="class-q">무엇인가요? 하나만 누르세요 <span class="cap">모르면 안 골라도 돼요</span></h2> : <span class="group-label">무엇인가요? <span class="cap">안 골라도 돼요</span></span>}
        <div class="class-grid">
          {FIELD_CLASSES.map((f) => (
            <button
              key={f.name}
              type="button"
              class="chip"
              aria-pressed={c?.name === f.name}
              onClick={() => {
                setChoosing(false);
                setOpen(true);
                if (c?.name !== f.name) change((p) => (classOf(p)?.name === f.name ? p : pickClass(p, f.name)));
              }}
            >
              {f.name}
            </button>
          ))}
        </div>
        {choosing && c && (
          <button
            class="link"
            type="button"
            onClick={() => {
              setChoosing(false);
              change((p) => pickClass(p, null));
            }}
          >
            분류 안 함
          </button>
        )}
      </div>
    );

  const count = Number(measureValue(val, COUNT)) || 0;
  if (!open) {
    const picked = [
      ...(val.parts ?? []).filter((w) => c.details.includes(w)),
      ...(c.choices ?? []).map((ch) => measureValue(val, ch.name)),
      c.count && count ? `${count}개` : '',
    ].filter(Boolean);
    return (
      <div class="class-pick" role="group" aria-label="분류">
        <div class="class-head">
          <span>
            <strong>{c.name}</strong>
            {picked.length > 0 && <span class="class-picked">{picked.join(' · ')}</span>}
          </span>
          <button class="btn btn-secondary btn-sm" type="button" data-testid="class-edit" onClick={() => setOpen(true)}>
            분류 바꾸기
          </button>
        </div>
      </div>
    );
  }
  return (
    <div class={`class-pick${props.big ? ' big' : ''}`} role="group" aria-label="분류">
      <div class="class-head">
        <span>
          <strong>{c.name}</strong>
          {/* 첫 묶음 이름에 붙여 두니 「어디에 모르면 안 눌러도 돼요」로 읽혔다 — 묶음마다 다 맞는 말이라 위에 한 번 */}
          {(c.details.length > 0 || c.count) && <span class="cap class-tip">아는 것만 누르세요</span>}
        </span>
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => setChoosing(true)}>
          분류 바꾸기
        </button>
      </div>
      {c.details.length > 0 && (
        <div class="field-group">
          <span class="group-label">{c.detailLabel}</span>
          <div class={`chips class-words${c.details.every((w) => w.length <= 3) ? ' four' : ''}`}>
            {c.details.map((w) => (
              <button key={w} type="button" class="chip" aria-pressed={!!val.parts?.includes(w)} onClick={() => change((p) => ({ parts: toggleDetail(p, w) }))}>
                {w}
              </button>
            ))}
          </div>
        </div>
      )}
      {c.choices?.map((ch) => (
        <div class="field-group" key={ch.name}>
          <span class="group-label">{ch.label}</span>
          <div class="chips class-choice">
            {ch.options.map((o) => (
              <button
                key={o}
                type="button"
                class="chip"
                aria-pressed={measureValue(val, ch.name) === o}
                onClick={() => change((p) => ({ measures: setMeasure(p, ch.name, measureValue(p, ch.name) === o ? '' : o) }))}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      ))}
      {c.count && (
        <div class="field-group">
          <span class="group-label">몇 개</span>
          <div class="class-count">
            <button type="button" class="chip" aria-label="하나 빼기" disabled={count <= 0} onClick={() => change((p) => ({ measures: countBy(p, -1) }))}>
              −
            </button>
            <strong class="num" aria-live="polite">
              {count ? `${count}개` : '안 적음'}
            </strong>
            <button type="button" class="chip" aria-label="하나 더하기" onClick={() => change((p) => ({ measures: countBy(p, 1) }))}>
              +
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const countBy = (p: Fields, d: number) => {
  const n = Math.max(0, (Number(measureValue(p, COUNT)) || 0) + d);
  return setMeasure(p, COUNT, n ? String(n) : '', '개');
};
