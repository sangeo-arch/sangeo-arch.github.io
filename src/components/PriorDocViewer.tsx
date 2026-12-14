/**
 * 현장 화면 「지난번 지적」 → 「지난 점검 사진 보기」(2026-12-14).
 * 사무실에서 올린 「지난 점검 <번호> …」 그림(지난 보고서의 의견·위치·현황사진을 세로로 한 장에 담은 것)을 이 기기에 받아 둔 것으로 보여 준다.
 * - 키워 보기는 창 안에서만(「＋」「－」, 1·2·3배) — 브라우저 확대(두 손가락)를 쓰면 닫은 뒤에도 현장 화면이 확대된 채로 남아
 *   아래 단추가 화면 밖으로 나가므로 이 창에서는 막는다(적대적 검토 2026-12-14).
 * - 안드로이드 「뒤로」 = 닫기(현장 화면을 떠나지 않게). 아래 「이 지적 기록하기」는 목록에서 그 줄을 누른 것과 같다.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { priorPageBlob, type PriorDoc } from '../lib/sync/priorDocs';

const ZOOMS = [1, 2, 3] as const;

export function PriorDocViewer(props: { pid: string; title: string; docs: PriorDoc[]; onClose(): void; onRecord(): void }) {
  const pages = props.docs.flatMap((d) => d.pages.map((pg) => ({ ...pg, docTitle: d.title })));
  const pageKey = pages.map((p) => `${p.id}:${p.sha256}`).join(',');
  const [urls, setUrls] = useState<(string | null)[] | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollTo = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    setUrls(null);
    void (async () => {
      const out: (string | null)[] = [];
      for (const pg of pages) {
        const b = await priorPageBlob(props.pid, pg);
        if (!alive) break;
        if (b) {
          const u = URL.createObjectURL(b);
          made.push(u);
          out.push(u);
        } else out.push(null);
      }
      if (alive) setUrls(out);
      else made.forEach((u) => URL.revokeObjectURL(u));
    })();
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [props.pid, pageKey]);

  // Esc 는 이 창만 닫는다(아래 「지난번 지적」 창까지 닫히지 않게 먼저 잡음)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // 안드로이드 「뒤로」 = 닫기. 주소가 같은 기록을 하나 넣어 두고 그것이 빠질 때 잡는다(LiveCamera 와 같은 방법). 단추로 닫으면 그 기록을 뺀다.
  useEffect(() => {
    const mark = { priorViewer: true };
    history.pushState(mark, '', location.href);
    let popped = false;
    const onPop = () => {
      popped = true;
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!popped && (history.state as { priorViewer?: boolean } | null)?.priorViewer) history.back();
    };
  }, []);

  // 키울 때 보던 곳(화면 가운데)을 그대로 둔다
  const changeZoom = (z: number) => {
    const el = bodyRef.current;
    if (el && z !== zoom) {
      const r = z / zoom;
      scrollTo.current = {
        x: (el.scrollLeft + el.clientWidth / 2) * r - el.clientWidth / 2,
        y: (el.scrollTop + el.clientHeight / 2) * r - el.clientHeight / 2,
      };
    }
    setZoom(z);
  };
  useLayoutEffect(() => {
    const el = bodyRef.current;
    const to = scrollTo.current;
    if (!el || !to) return;
    scrollTo.current = null;
    el.scrollLeft = Math.max(0, to.x);
    el.scrollTop = Math.max(0, to.y);
  }, [zoom]);
  const zi = ZOOMS.indexOf(zoom as (typeof ZOOMS)[number]);

  return (
    <div class="prior-viewer" role="dialog" aria-modal="true" aria-label={`지난 점검 ${props.title}`} data-testid="prior-viewer">
      <div class="pv-bar">
        <span class="pv-title">{props.title}</span>
        <button class="btn btn-secondary pv-close" type="button" onClick={props.onClose}>
          닫기
        </button>
      </div>
      <div class="pv-zoom">
        <span class="pv-zoom-label num" aria-live="polite">
          {zoom === 1 ? '화면 폭에 맞춤' : `${zoom}배로 키움`}
        </span>
        <button class="btn btn-secondary pv-zoom-btn" type="button" aria-label="작게 보기" disabled={zi <= 0} onClick={() => changeZoom(ZOOMS[zi - 1])} data-testid="prior-viewer-zoom-out">
          －
        </button>
        <button class="btn btn-secondary pv-zoom-btn" type="button" aria-label="크게 보기" disabled={zi >= ZOOMS.length - 1} onClick={() => changeZoom(ZOOMS[zi + 1])} data-testid="prior-viewer-zoom-in">
          ＋
        </button>
      </div>
      <div class="pv-body" ref={bodyRef} data-testid="prior-viewer-body">
        <p class="pv-hint">지난 점검 보고서의 의견·위치·사진이에요. 「＋」로 키워 보고, 손가락으로 밀어 옮겨 보세요.</p>
        {urls === null ? (
          <p class="pv-hint">불러오는 중…</p>
        ) : (
          pages.map((pg, i) =>
            urls[i] ? (
              <img
                key={pg.id}
                class="pv-img"
                src={urls[i]!}
                alt={pg.docTitle}
                width={pg.width || undefined}
                height={pg.height || undefined}
                style={zoom === 1 ? undefined : { width: `${zoom * 100}%`, maxWidth: 'none' }}
                data-testid="prior-viewer-img"
              />
            ) : (
              <p key={pg.id} class="pv-missing">
                이 그림을 이 휴대폰에서 찾지 못했어요. 인터넷이 될 때 현장 화면을 다시 열어 주세요.
              </p>
            ),
          )
        )}
      </div>
      <div class="pv-foot">
        <button class="btn btn-primary" type="button" data-testid="prior-viewer-record" onClick={props.onRecord}>
          이 지적 기록하기
        </button>
      </div>
    </div>
  );
}
