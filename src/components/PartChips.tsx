/** 부위 고르기: 벽·천정·바닥·창호·설비·기타 — 여러 개 누를 수 있고, 다시 누르면 빠진다. 누르는 즉시 저장. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { updatePin } from '../lib/db';
import { PARTS, type Pin } from '../lib/types';
import { errorText, toast } from './ui';

export function PartChips({ pin }: { pin: Pin }) {
  // 빠르게 두 번 눌러도 앞의 누름이 사라지지 않게, 화면 값은 여기서 바로 바꾸고 저장은 뒤따라간다
  const [chosen, setChosen] = useState<string[]>(pin.parts ?? []);
  const curRef = useRef<string[]>(chosen);
  /** 마지막으로 저장에 성공한 값(저장이 실패하면 화면을 여기로 되돌린다) */
  const savedRef = useRef<string[]>(chosen);
  const savingRef = useRef(0);
  useEffect(() => {
    // 저장 중이 아닐 때만 저장된 값(다른 화면에서 바뀐 값)으로 맞춘다
    if (savingRef.current === 0) {
      curRef.current = savedRef.current = pin.parts ?? [];
      setChosen(curRef.current);
    }
  }, [pin.id, (pin.parts ?? []).join('|')]);
  // 목록에 없는 값(다른 기기에서 온 값)도 눌린 칸으로 보이게
  const words = [...PARTS, ...chosen.filter((p) => !(PARTS as readonly string[]).includes(p))];
  const toggle = (w: string) => {
    const cur = curRef.current;
    const next = cur.includes(w) ? cur.filter((x) => x !== w) : [...cur, w];
    // 정해 둔 순서(벽→천정→…)대로 저장해 표·파일 이름이 늘 같은 순서가 되게
    next.sort((a, b) => order(a) - order(b));
    curRef.current = next;
    setChosen(next);
    savingRef.current += 1;
    updatePin(pin.id, { parts: next })
      .then(() => {
        savedRef.current = next;
      })
      .catch((e) => {
        // 저장 못 한 값이 눌린 채로 보이지 않게
        curRef.current = savedRef.current;
        setChosen(savedRef.current);
        toast(`부위를 저장하지 못했어요. ${errorText(e)}`, true);
      })
      .finally(() => {
        savingRef.current -= 1;
      });
  };
  return (
    <div class="field-group" style="margin-top:12px">
      <span class="group-label" id={`parts-${pin.id}`}>
        부위 <span class="cap">여러 개 고를 수 있어요</span>
      </span>
      <div class="chips" role="group" aria-labelledby={`parts-${pin.id}`}>
        {words.map((w) => (
          <button key={w} type="button" class="chip" aria-pressed={chosen.includes(w)} onClick={() => toggle(w)}>
            {w}
          </button>
        ))}
      </div>
    </div>
  );
}

function order(w: string): number {
  const i = (PARTS as readonly string[]).indexOf(w);
  return i < 0 ? 99 : i;
}
