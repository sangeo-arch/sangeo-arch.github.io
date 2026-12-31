import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { afterOurBack, onSheetMark, swapUnderMark } from './lib/backGuard';
import { loadProjectData, onDbChange } from './lib/db';
import { splitPanos } from './lib/panoPin';
import type { ProjectData } from './lib/types';

export interface Route {
  name: 'home' | 'field' | 'sheets' | 'send' | 'office' | 'login' | 'dash' | 'dashProject' | 'dashSetup';
  projectId?: string;
  params: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'p' && parts[1]) {
    const sub = parts[2];
    const name = sub === 'sheets' ? 'sheets' : sub === 'send' ? 'send' : sub === 'office' ? 'office' : 'field';
    return { name, projectId: decodeURIComponent(parts[1]), params };
  }
  if (parts[0] === 'login') return { name: 'login', params };
  // 사무실 PC 화면(올라간 점검): #/d · #/d/{점검 id} · #/d/{점검 id}/setup(집 등록 — 도면 넣기)
  if (parts[0] === 'd') return parts[1] ? { name: parts[2] === 'setup' ? 'dashSetup' : 'dashProject', projectId: decodeURIComponent(parts[1]), params } : { name: 'dash', params };
  return { name: 'home', params };
}

export function useRoute(): Route {
  const [state, setState] = useState(() => ({ hash: location.hash, route: parseHash(location.hash) }));
  useEffect(() => {
    const on = () => setState((s) => (s.hash === location.hash ? s : { hash: location.hash, route: parseHash(location.hash) }));
    window.addEventListener('hashchange', on);
    // 처음 그린 뒤 이 줄이 붙기 전에 주소가 바뀌었을 수 있다(점검을 열자마자 핀 주소로 가면 핀이 안 열리던 문제, 2026-12-09)
    on();
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return state.route;
}

/** swap = 지금 주소를 바꿔 쓴다(층 바꾸기처럼 「뒤로」로 하나씩 되돌아갈 것이 아닌 이동) */
export function go(path: string, swap = false): void {
  if (swap)
    return swapUnderMark(() => {
      // location.replace 는 popstate 도 내서 덮인 것이 「뒤로」로 알고 닫힌다 → 주소만 바꾸고 직접 알린다
      history.replaceState(null, '', `#${path}`);
      window.dispatchEvent(new Event('hashchange'));
    });
  // 덮인 것(아래에서 올라온 칸 등)을 닫으며 걷어 내는 「뒤로」가 아직이면 끝난 뒤에 간다(먼저 가면 그 「뒤로」가 이동을 되돌린다).
  // 그 기록(lib/backGuard.ts) 위에서 다른 화면으로 가면 그 자리를 바꿔 쓴다 — 그냥 더하면 뒤에 남아 「뒤로」를 한 번 헛누르게 된다
  afterOurBack(() => {
    if (onSheetMark() && location.hash !== `#${path}`) location.replace(`#${path}`);
    else location.hash = path;
  });
}

/** 점검 하나의 모든 기록. 저장소가 바뀌면 다시 읽는다. */
export function useProjectData(projectId: string | undefined): { data: ProjectData | null | undefined; reload(): void } {
  const [data, setData] = useState<ProjectData | null | undefined>(undefined);
  const seq = useRef(0);
  /** 읽는 중이면 끝난 뒤 한 번만 더 — 사진을 빠르게 찍는 동안 같은 읽기가 겹겹이 쌓이지 않게(2026-12-16) */
  const loading = useRef<{ seq: number; again: boolean } | null>(null);
  const reload = useCallback(() => {
    if (!projectId) return;
    if (loading.current?.seq === seq.current) {
      loading.current.again = true;
      return;
    }
    const job = { seq: seq.current, again: false };
    loading.current = job;
    const run = (): Promise<void> => {
      job.again = false;
      return loadProjectData(projectId).then((d) => {
        if (job.seq !== seq.current) return;
        // 360 자리는 하자 핀과 섞이지 않게 여기서 가른다(lib/panoPin.ts)
        setData(d && splitPanos(d));
        if (job.again) return run();
      });
    };
    run().finally(() => {
      if (loading.current === job) loading.current = null;
      // 읽기가 실패한 사이에 바뀐 것이 있으면 다시
      if (job.again && job.seq === seq.current) reload();
    });
  }, [projectId]);
  useEffect(() => {
    seq.current += 1;
    setData(undefined);
    reload();
    return onDbChange((id) => {
      if (!id || id === projectId) reload();
    });
  }, [projectId, reload]);
  return { data, reload };
}

/**
 * 입력을 멈추고 잠시 뒤 저장. flush 는 기다리던 저장을 바로 하고, 그 저장이 끝나기를 기다릴 수 있는 약속을 돌려준다.
 * 저장이 실패하면 그 값을 버리지 않고 남겨 둔다(다음 flush·화면을 떠날 때 다시) — 그사이 새로 적은 값이 있으면 새 값이 이긴다.
 * 기다리지 않는 저장(타이머·화면 숨김·떠날 때)의 실패는 onError 로 알린다.
 */
export function useDebouncedSave<T>(save: (v: T) => unknown, delay = 500, onError?: (e: unknown) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const pending = useRef<{ v: T } | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const errRef = useRef(onError);
  errRef.current = onError;
  /** 하고 있는 저장 — 다음 flush 는 이것이 끝나기를 기다린다(실패하면 그 값이 pending 으로 돌아와 다시 저장됨) */
  const inflight = useRef<Promise<void> | null>(null);
  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    const prev = inflight.current;
    const job: Promise<void> = (async () => {
      if (prev) await prev.catch(() => undefined);
      const p = pending.current;
      if (!p) return;
      pending.current = null;
      try {
        // 앞선 저장이 없으면 여기까지 바로 실행된다(화면을 떠날 때 저장이 바로 시작되게)
        await saveRef.current(p.v);
      } catch (e) {
        if (!pending.current) pending.current = p;
        throw e;
      }
    })();
    inflight.current = job;
    const clear = () => {
      if (inflight.current === job) inflight.current = null;
    };
    job.then(clear, clear);
    return job;
  }, []);
  const flushQuiet = useCallback(() => {
    flush().catch((e) => errRef.current?.(e));
  }, [flush]);
  const schedule = useCallback(
    (v: T) => {
      pending.current = { v };
      clearTimeout(timer.current);
      timer.current = setTimeout(flushQuiet, delay);
    },
    [delay, flushQuiet],
  );
  useEffect(() => {
    // 다른 앱(카메라 등)으로 넘어가거나 화면이 꺼지면 바로 저장 — 그사이 브라우저가 꺼져도 남게
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushQuiet();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushQuiet);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushQuiet);
      flushQuiet();
    };
  }, [flushQuiet]);
  return { schedule, flush };
}

/** 화면이 숨겨질 때(다른 앱·화면 꺼짐) 한 번 부른다 */
export function useOnHidden(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const on = () => {
      if (document.visibilityState === 'hidden') ref.current();
    };
    const onPageHide = () => ref.current();
    document.addEventListener('visibilitychange', on);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', on);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);
}
