/**
 * 도면 파일(그림·PDF) → 층 도면 여러 장. 휴대폰 「도면 넣기」(SheetManager)와 사무실 「집 등록하기」(DashRegister)가 같이 쓴다.
 * 그림은 원본 그대로, PDF 는 쪽마다 PNG. 층 이름은 파일 이름 → PDF 안 글자 → 그림에서 읽기 순서로 짐작하고, 못 읽으면 사람이 적는다.
 */
import { floorsInLines, uniqueName } from './floorTitle';
import { imageSize, pdfToImages } from './images';
import { floorSortKey, guessFloorName } from './naming';

/** floor: 정해진 층 이름 · lines: PDF 안 글자 줄 · 둘 다 없으면 그림에서 읽는다 */
export interface PlanItem {
  id: string;
  name: string;
  floor?: string;
  lines?: string[];
  blob: Blob;
  mime: string;
  width: number;
  height: number;
}
export type PlanProgress = (label: string, done: number, total: number, skip?: { label: string; run(): void }) => void;

/** 아래층부터 순서대로 놓여 있나 */
export const isInOrder = (list: readonly { name: string }[]): boolean => list.every((s, n) => !n || floorSortKey(list[n - 1].name) <= floorSortKey(s.name));
/** 층 순서대로 늘어놓은 id(같은 자리는 지금 순서 그대로) */
export const floorOrder = (list: readonly { id: string; name: string }[]): string[] =>
  list
    .map((s, n) => [s, n] as const)
    .sort((a, b) => floorSortKey(a[0].name) - floorSortKey(b[0].name) || a[1] - b[1])
    .map(([s]) => s.id);

/** 고른 파일들을 도면으로. 도면이 아닌 파일은 건너뛴다 */
export async function readPlanFiles(files: readonly File[], newId: () => string, progress: PlanProgress): Promise<PlanItem[]> {
  const items: PlanItem[] = [];
  let i = 0;
  for (const f of files) {
    progress('도면 넣는 중', i++, files.length);
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    if (isPdf) {
      const pages = await pdfToImages(f, (d, t) => progress(`PDF 쪽 그림으로 바꾸는 중 (${f.name})`, d, t));
      const guess = guessFloorName(f.name);
      const isFloor = floorSortKey(guess) < 2000;
      for (const pg of pages) {
        // 여러 쪽이면 파일 이름에 적힌 층은 믿지 않는다(「지하3층~옥상 도면.pdf」) — 쪽마다 제목을 읽는다
        const many = pages.length > 1;
        items.push({
          id: newId(),
          name: many ? `${isFloor ? '도면' : guess} ${pg.page}쪽` : guess,
          floor: !many && isFloor ? guess : undefined,
          lines: pg.lines,
          blob: pg.blob,
          mime: 'image/png',
          width: pg.width,
          height: pg.height,
        });
      }
    } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)) {
      const { width, height } = await imageSize(f);
      const guess = guessFloorName(f.name);
      items.push({ id: newId(), name: guess, floor: floorSortKey(guess) < 2000 ? guess : undefined, blob: f, mime: f.type || 'image/png', width, height });
    }
  }
  return items;
}

/** 지금 아는 만큼의 이름으로(이미 있는 이름과 겹치지 않게), 층 순서(지하 → 지상 → 옥상)대로 */
export function nameItems(items: readonly PlanItem[], existing: Iterable<string>): { it: PlanItem; name: string }[] {
  const taken = new Set(existing);
  return items
    .map((it) => {
      const name = uniqueName(it.floor ?? it.name, taken);
      taken.add(name);
      return { it, name };
    })
    .sort((a, b) => floorSortKey(a.name) - floorSortKey(b.name) || a.name.localeCompare(b.name, 'ko', { numeric: true }));
}

const READ_TOTAL_MS = 90_000;
/**
 * 층 이름이 없는 도면의 제목을 읽어 채운다. 읽은 장 수를 돌려준다.
 * PDF 안에 글자가 있으면 그것으로, 없으면(스캔) 그림에서 읽는다. 못 읽은 도면은 그대로 두고 사람이 적는다.
 */
export async function readFloorNames(items: readonly PlanItem[], progress: PlanProgress): Promise<number> {
  let read = 0;
  const left: PlanItem[] = [];
  for (const it of items.filter((x) => !x.floor)) {
    const found = floorsInLines(it.lines ?? []);
    if (found.length === 1) {
      it.floor = found[0];
      read++;
    } else if (!found.length) left.push(it);
  }
  if (!left.length) return read;
  let stopped = false;
  let stop = () => {};
  const skipped = new Promise<'stop'>((resolve) => {
    stop = () => {
      stopped = true;
      resolve('stop');
    };
  });
  const timer = setTimeout(stop, READ_TOTAL_MS);
  const tell = (done: number) => progress('도면에서 층 이름 읽는 중', done, left.length, { label: '그만 읽기', run: stop });
  tell(0);
  const opening = import('./planOcr').then((m) => m.openFloorReader());
  try {
    const reader = await Promise.race([opening, skipped]);
    if (reader === 'stop') return read;
    for (const [n, it] of left.entries()) {
      if (stopped) break;
      tell(n);
      const floor = await Promise.race([reader.read(it.blob), skipped]);
      if (floor === 'stop') break;
      if (floor) {
        it.floor = floor;
        read++;
      }
    }
  } catch (e) {
    // 인터넷이 없거나 휴대폰이 못 읽어도 도면은 그대로 넣는다
    console.warn('층 이름 읽기', e);
  } finally {
    clearTimeout(timer);
    void opening.then((r) => r.close()).catch(() => {});
  }
  return read;
}
