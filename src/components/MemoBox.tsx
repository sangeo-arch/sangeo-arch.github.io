/** 메모 칸 + 「말로 메모하기」 — 기록 창(PinRecord)과 카메라 위 분류 화면(FastCapture)이 같이 쓴다. 멈추면 바로 저장. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { canDictate, startDictation, type Dictation } from '../lib/audio';
import { updatePin } from '../lib/db';
import type { Pin } from '../lib/types';
import { useDebouncedSave } from '../hooks';
import { toast } from './ui';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface MemoState {
  memo: string;
  type(v: string): void;
  listening: boolean;
  interim: string;
  toggle(): void;
  /** 말로 적기만 멈춘다(마지막 글은 조금 뒤에 들어온다) */
  stop(): void;
  /** 멈추고 마지막 글을 기다린다(최대 1.5초) */
  stopAndWait(): Promise<void>;
  /** 기다리던 저장을 마친다(실패하면 던짐) */
  flush(): Promise<void>;
}

export function useMemoBox(pin: Pin, onSaved: () => void, onSaveError: (e: unknown) => void): MemoState {
  const [memo, setMemo] = useState(pin.memo);
  const [dict, setDict] = useState<Dictation | null>(null);
  const [interim, setInterim] = useState('');
  const memoRef = useRef(memo);
  memoRef.current = memo;
  /** 말로 메모하기가 끝나면(마지막 글이 들어온 뒤) 부른다 */
  const doneRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    memoRef.current = pin.memo;
    setMemo(pin.memo);
  }, [pin.id]);
  const save = useDebouncedSave<string>((v) => updatePin(pin.id, { memo: v }).then(onSaved), 500, onSaveError);
  const type = (v: string) => {
    memoRef.current = v;
    setMemo(v);
    save.schedule(v);
  };
  const toggle = () => {
    if (dict) {
      dict.stop();
      return;
    }
    // 시작하자마자 실패하면 onEnd 가 먼저 불린다 — 그때는 「듣는 중」으로 두지 않는다
    let ended = false;
    const d = startDictation({
      onInterim: setInterim,
      onFinal: (text) => {
        if (!text) return;
        const cur = memoRef.current;
        type(cur && !/\s$/.test(cur) ? `${cur} ${text}` : cur + text);
      },
      onError: (m) => toast(m, true),
      onEnd: () => {
        ended = true;
        setDict(null);
        setInterim('');
        doneRef.current?.();
        doneRef.current = null;
      },
    });
    if (!ended) setDict(d);
  };
  const stopAndWait = async () => {
    if (!dict) return;
    const done = new Promise<void>((r) => (doneRef.current = r));
    dict.stop();
    await Promise.race([done, sleep(1500)]);
  };
  return { memo, type, listening: !!dict, interim, toggle, stop: () => dict?.stop(), stopAndWait, flush: save.flush };
}

export function MemoBox(props: { state: MemoState; onSaveError(e: unknown): void; rows?: number }) {
  const m = props.state;
  return (
    <>
      <label class="field">
        <span>메모</span>
        <textarea
          class="textarea"
          value={m.memo}
          rows={props.rows ?? 3}
          placeholder="예: 천장 마감재 얼룩, 누수 흔적 의심"
          onInput={(e) => m.type(e.currentTarget.value)}
          onBlur={() => void m.flush().catch(props.onSaveError)}
        />
      </label>
      {canDictate() ? (
        <>
          <button class={`btn ${m.listening ? 'btn-danger' : 'btn-secondary'} btn-block`} style="margin-top:8px" type="button" onClick={m.toggle}>
            {m.listening ? '다 말했어요' : '말하면 글로 적기'}
          </button>
          <p class="interim" aria-live="polite">
            {m.listening ? m.interim || '듣고 있어요. 말해 주세요…' : ''}
          </p>
        </>
      ) : (
        <p class="field-note">키보드의 마이크 단추를 누르고 말해도 글로 들어가요.</p>
      )}
    </>
  );
}
