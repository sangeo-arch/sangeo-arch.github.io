/**
 * 기록의 세움터용 칸: 위치 낱말(8개 중 하나) · 확인 방법(+사유) · 잰 값(빠른 단추).
 * 현장 휴대폰과 사무실 PC 화면이 같이 쓴다. 누르는 것은 바로, 글은 입력을 멈추면 저장.
 * 세움터 항목(3.1.1~3.5.10)은 여기서 고르지 않는다 — PC 대시보드에서 붙인다.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { updatePin } from '../lib/db';
import { formatMeasure, placeWords } from '../lib/record';
import { confirmDialog } from './ui';
import { CHECK_METHODS, QUICK_MEASURES, type Measure, type Pin } from '../lib/types';
import { useDebouncedSave } from '../hooks';

export function RecordFields(props: { pin: Pin; sheetName: string; compact?: boolean }) {
  const { pin } = props;
  const [reason, setReason] = useState(pin.reason ?? '');
  const [measures, setMeasures] = useState<Measure[]>(pin.measures ?? []);
  const editing = useRef(false);
  useEffect(() => {
    if (editing.current) return;
    setReason(pin.reason ?? '');
    setMeasures(pin.measures ?? []);
  }, [pin.id, pin.updatedAt]);

  const saveReason = useDebouncedSave<string>((v) => updatePin(pin.id, { reason: v }));
  const saveMeasures = useDebouncedSave<Measure[]>((v) => updatePin(pin.id, { measures: v }));

  const method = pin.method ?? 'direct';
  const words = placeWords(props.sheetName, pin.place);

  const changeMeasures = (next: Measure[], now = false) => {
    setMeasures(next);
    saveMeasures.schedule(next);
    if (now) saveMeasures.flush();
  };

  const focusIn = () => (editing.current = true);
  const focusOut = () => {
    editing.current = false;
    saveReason.flush();
    saveMeasures.flush();
  };

  return (
    <div class="record-fields">
      <div class="field-group">
        <span class="group-label" id={`place-${pin.id}`}>
          보고서에 쓸 위치 <span class="cap">「위치: {pin.place || words[0]}」로 들어가요</span>
        </span>
        <div class="chips three" role="group" aria-labelledby={`place-${pin.id}`}>
          {words.map((w) => (
            <button
              key={w}
              type="button"
              class="chip"
              aria-pressed={pin.place === w}
              onClick={() => updatePin(pin.id, { place: pin.place === w ? '' : w })}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      <div class="field-group">
        <span class="group-label" id={`method-${pin.id}`}>
          확인 방법
        </span>
        <div class="chips three" role="group" aria-labelledby={`method-${pin.id}`}>
          {CHECK_METHODS.map((m) => (
            <button key={m.value} type="button" class="chip" aria-pressed={method === m.value} onClick={() => updatePin(pin.id, { method: m.value })}>
              {m.label}
            </button>
          ))}
        </div>
        {method !== 'direct' && (
          <label class="field" style="margin-top:8px">
            <span>{method === 'unseen' ? '못 본 사유' : '덧붙일 말'}</span>
            <input
              class="input"
              value={reason}
              placeholder={method === 'unseen' ? '예: 세대 내부 출입 불가' : method === 'owner' ? '예: 방문 뒤 소유자가 사진 보내 줌' : '예: 맞은편 건물에서 확인'}
              onFocus={focusIn}
              onBlur={focusOut}
              onInput={(e) => {
                setReason(e.currentTarget.value);
                saveReason.schedule(e.currentTarget.value);
              }}
            />
          </label>
        )}
      </div>

      <div class="field-group">
        <span class="group-label">잰 값</span>
        {measures.map((m, i) => (
          <div class="measure-row" key={i}>
            <input
              class="input measure-name"
              aria-label="잰 것 이름"
              value={m.name}
              placeholder="이름"
              onFocus={focusIn}
              onBlur={focusOut}
              onInput={(e) => changeMeasures(measures.map((x, j) => (j === i ? { ...x, name: e.currentTarget.value } : x)))}
            />
            <input
              class="input measure-value"
              aria-label={`${m.name || '잰 값'} 값`}
              value={m.value}
              inputMode="decimal"
              placeholder="값"
              onFocus={focusIn}
              onBlur={focusOut}
              onInput={(e) => changeMeasures(measures.map((x, j) => (j === i ? { ...x, value: e.currentTarget.value } : x)))}
            />
            <input
              class="input measure-unit"
              aria-label="단위"
              value={m.unit}
              placeholder="단위"
              onFocus={focusIn}
              onBlur={focusOut}
              onInput={(e) => changeMeasures(measures.map((x, j) => (j === i ? { ...x, unit: e.currentTarget.value } : x)))}
            />
            <button class="link danger" type="button" aria-label={`${m.name || '잰 값'} 지우기`} onClick={async () => {
                if (m.value.trim()) {
                  const ok = await confirmDialog({ title: `「${formatMeasure(m)}」을 지울까요?`, message: '지운 잰 값은 되돌릴 수 없어요.', confirmLabel: '잰 값 지우기', danger: true });
                  if (!ok) return;
                }
                changeMeasures(measures.filter((_, j) => j !== i), true);
              }}>
              지우기
            </button>
          </div>
        ))}
        <div class="chips two">
          {QUICK_MEASURES.map((q) => (
            <button key={q.name} type="button" class="chip" onClick={() => changeMeasures([...measures, { name: q.name, value: '', unit: q.unit }], true)}>
              + {q.name}({q.unit})
            </button>
          ))}
          <button type="button" class="chip" onClick={() => changeMeasures([...measures, { name: '', value: '', unit: '' }], true)}>
            + 직접 입력
          </button>
        </div>
      </div>
    </div>
  );
}
