/** 도면 넣기·고치기: 층별 그림·PDF 올리기, 층 이름, 순서, 지우기. */
import { useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { deleteSheet, newId, putSheet, renameSheet, reorderSheets, settleSheets } from '../lib/db';
import { isUnplaced } from '../lib/floorPin';
import { imageSize, pdfToImages } from '../lib/images';
import { floorsInLines, needsFloorName, uniqueName } from '../lib/floorTitle';
import { floorSortKey, guessFloorName } from '../lib/naming';
import { isNoPlan, type ProjectData, type Sheet } from '../lib/types';
import { go } from '../hooks';
import { confirmDialog, runBusy, toast } from './ui';

/** 아래층부터 순서대로 놓여 있나 */
const isInOrder = (list: readonly { name: string }[]): boolean => list.every((s, n) => !n || floorSortKey(list[n - 1].name) <= floorSortKey(s.name));
/** 층 순서대로 늘어놓은 id(같은 자리는 지금 순서 그대로) */
const floorOrder = (list: readonly { id: string; name: string }[]): string[] =>
  list
    .map((s, n) => [s, n] as const)
    .sort((a, b) => floorSortKey(a[0].name) - floorSortKey(b[0].name) || a[1] - b[1])
    .map(([s]) => s.id);

const READ_TOTAL_MS = 90_000;
type ReadItem = { floor?: string; lines?: string[]; blob: Blob };
/**
 * 층 이름이 없는 도면의 제목을 읽어 채운다. 읽은 장 수를 돌려준다.
 * PDF 안에 글자가 있으면 그것으로, 없으면(스캔) 그림에서 읽는다. 못 읽은 도면은 그대로 두고 사람이 적는다.
 */
async function readFloorNames(items: ReadItem[], progress: (label: string, done: number, total: number, skip?: { label: string; run(): void }) => void): Promise<number> {
  let read = 0;
  const left: ReadItem[] = [];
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
  const opening = import('../lib/planOcr').then((m) => m.openFloorReader());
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

export function SheetManager({ data }: { data: ProjectData }) {
  const { project, sheets, pins } = data;
  const fileRef = useRef<HTMLInputElement>(null);
  // 「서버에서 점검 받기」로 받은 점검: 받은 층(받은 때보다 먼저 만든 층)은 여기서 고치지 않는다 — 층 기록을 고치면
  // 사무실이 그사이 바꾼 도면이 옛 그림으로 되돌아간다(2026-12-14 검토). 새로 더한 층은 고칠 수 있고, 순서 바꾸기는 모두 막는다.
  const pulled = !!project.pulledAt;
  const fromServer = (s: Sheet) => pulled && s.createdAt <= project.pulledAt!;

  const onFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const added = await runBusy('도면 넣는 중', async (progress) => {
      /** floor: 정해진 층 이름 · lines: PDF 안 글자 줄 · 둘 다 없으면 그림에서 읽는다 */
      const items: { id: string; name: string; floor?: string; lines?: string[]; blob: Blob; mime: string; width: number; height: number }[] = [];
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
      if (!items.length) return { count: 0, read: 0 };
      /** 지금 아는 만큼의 이름으로, 층 순서(지하 → 지상 → 옥상)대로 */
      const named = () => {
        const taken = new Set(sheets.map((s) => s.name));
        return items
          .map((it) => {
            const name = uniqueName(it.floor ?? it.name, taken);
            taken.add(name);
            return { it, name };
          })
          .sort((a, b) => floorSortKey(a.name) - floorSortKey(b.name) || a.name.localeCompare(b.name, 'ko', { numeric: true }));
      };
      // 먼저 저장하고 나서 층 이름을 읽는다 — 읽는 동안(길면 1분 넘게) 앱이 꺼져도 도면은 남게
      const base = sheets.length;
      const now = Date.now();
      const first = new Map<string, string>();
      for (const [k, { it, name }] of named().entries()) {
        const { id, blob, mime, width, height } = it;
        await putSheet({ id, projectId: project.id, order: base + k, createdAt: now + k, updatedAt: now + k, name, blob, mime, width, height });
        first.set(id, name);
      }
      const read = await readFloorNames(items, progress);
      const made = named().map(({ it, name }) => ({ id: it.id, name }));
      await settleSheets(project.id, made.map((m, k) => ({ ...m, from: first.get(m.id)!, order: base + k })));
      setUnsure((u) => new Set([...u, ...items.filter((it) => !it.floor).map((it) => it.id)]));
      // 있던 층이 층 순서대로였으면 새 도면까지 함께 순서를 맞춘다. 사람이 바꾼 순서면 뒤에 붙인 채로 둔다
      keepOrder.current = !pulled && isInOrder(sheets);
      if (sheets.length && keepOrder.current) await reorderSheets(project.id, floorOrder([...sheets, ...made]));
      return { count: items.length, read };
    });
    if (!added) return;
    if (added.count === 0) toast('도면으로 쓸 그림(PNG·JPG)이나 PDF를 골라 주세요.', true);
    else toast(`도면 ${added.count}장을 넣었어요.${added.read ? ' 층 이름이 맞는지 봐 주세요.' : ''}`);
  };

  // 넣을 때 층 이름을 못 읽은 도면(이름을 적으면 빠진다)
  const [unsure, setUnsure] = useState<ReadonlySet<string>>(new Set());
  const needsName = (s: Sheet) => !isNoPlan(s) && !fromServer(s) && (needsFloorName(s.name) || unsure.has(s.id));
  const rename = (s: Sheet, name: string) => {
    setUnsure((u) => new Set([...u].filter((id) => id !== s.id)));
    void renameSheet(s.id, name);
  };

  /** 도면 없는 곳 더하기 — 같은 이름이 있으면 「외부 2」처럼 */
  const addingNoPlan = useRef(false);
  const addNoPlan = async (base: string) => {
    if (addingNoPlan.current) return;
    addingNoPlan.current = true;
    setTimeout(() => (addingNoPlan.current = false), 600);
    const names = new Set(sheets.map((s) => s.name));
    let name = base;
    for (let k = 2; names.has(name); k++) name = `${base} ${k}`;
    const now = Date.now();
    await putSheet({ id: newId(), projectId: project.id, name, order: sheets.length, kind: 'noplan', blob: new Blob([]), mime: '', width: 0, height: 0, createdAt: now, updatedAt: now });
    toast(`「${name}」을 더했어요`);
  };

  // 층 이름을 나중에 적은 도면은 나갈 때 제자리로(적는 동안 줄이 움직이지 않게). ▲▼ 로 순서를 바꿨으면 건드리지 않는다
  const keepOrder = useRef(false);
  const leave = async () => {
    if (keepOrder.current && !isInOrder(sheets)) await reorderSheets(project.id, floorOrder(sheets));
    go(`/p/${project.id}`);
  };

  const move = async (idx: number, dir: -1 | 1) => {
    keepOrder.current = false;
    const ids = sheets.map((s) => s.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    await reorderSheets(project.id, ids);
  };

  const sortByFloor = async () => {
    await reorderSheets(project.id, floorOrder(sheets));
    toast('층 순서대로 정리했어요');
  };

  // 그림만 바꾸기: 더 선명한 그림으로 바꿔도 핀은 비율 위치 그대로 남는다
  const replaceRef = useRef<HTMLInputElement>(null);
  const replacing = useRef<Sheet | null>(null);
  const startReplace = (s: Sheet) => {
    replacing.current = s;
    replaceRef.current?.click();
  };
  const onReplaceFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    const s = replacing.current;
    if (!f || !s) return;
    const next = await runBusy('그림 읽는 중', async (progress) => {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        const pages = await pdfToImages(f, (d, t) => progress('PDF 쪽 그림으로 바꾸는 중', d, t));
        if (pages.length > 1) toast('PDF의 첫 쪽만 썼어요.');
        return { blob: pages[0].blob, mime: 'image/png', width: pages[0].width, height: pages[0].height };
      }
      const { width, height } = await imageSize(f);
      return { blob: f as Blob, mime: f.type || 'image/png', width, height };
    });
    if (!next) return;
    const n = contents(s).pins;
    if (isNoPlan(s)) {
      const ok = await confirmDialog({
        title: `「${s.name}」에 도면 그림을 넣을까요?`,
        message: n ? `기록 ${n}개는 도면 가운데에 모여 보여요. 넣은 뒤 핀 위치를 옮겨 주세요.` : '이 곳에서 도면 위에 핀을 찍을 수 있게 돼요.',
        confirmLabel: '그림 넣기',
      });
      if (!ok) return;
      await putSheet({ ...s, ...next, kind: 'plan', updatedAt: Date.now() });
      toast('그림을 넣었어요');
      return;
    }
    const ratioOld = s.width / s.height;
    const ratioNew = next.width / next.height;
    const off = Math.abs(ratioNew - ratioOld) / ratioOld > 0.02;
    const ok = await confirmDialog({
      title: `「${s.name}」 그림을 바꿀까요?`,
      message:
        `${s.width.toLocaleString()}×${s.height.toLocaleString()}px → ${next.width.toLocaleString()}×${next.height.toLocaleString()}px. 핀 ${n}개는 같은 비율 위치에 남아요.` +
        (off && n ? ' 그림 가로세로 비율이 달라 핀 위치가 어긋날 수 있어요. 바꾼 뒤 핀 위치를 꼭 확인해 주세요.' : ''),
      confirmLabel: '그림 바꾸기',
    });
    if (!ok) return;
    await putSheet({ ...s, ...next, updatedAt: Date.now() });
    toast('그림을 바꿨어요');
  };

  /** 그 층에 든 것 — 「층 사진」 묶음은 핀으로 세지 않고 사진 수로 */
  const contents = (s: Sheet) => {
    const on = pins.filter((p) => p.sheetId === s.id);
    const ids = new Set(on.map((p) => p.id));
    const nPin = on.filter((p) => !isUnplaced(p)).length;
    const nPhoto = data.photos.filter((p) => ids.has(p.pinId)).length;
    const nAudio = data.audios.filter((a) => ids.has(a.pinId)).length;
    const text = [nPhoto && `사진 ${nPhoto}장`, nPin && `${isNoPlan(s) ? '기록' : '핀'} ${nPin}개`, nAudio && `녹음 ${nAudio}개`].filter(Boolean).join(' · ');
    return { pins: nPin, photos: nPhoto, text };
  };
  const remove = async (s: Sheet) => {
    const has = contents(s);
    const ok = await confirmDialog({
      title: `「${s.name}」 도면을 지울까요?`,
      message: has.text ? `이 층의 ${has.text}도 함께 지워지고 되돌릴 수 없어요.` : '되돌릴 수 없어요.',
      confirmLabel: '도면 지우기',
      danger: true,
    });
    if (ok) await deleteSheet(s.id);
  };

  return (
    <div class="page">
      <div class="topbar" style="padding-left:0;padding-right:0">
        <button class="back" type="button" onClick={() => void leave()}>
          ‹ 도면
        </button>
        <span class="title">{project.name}</span>
      </div>
      <h1>도면 넣기</h1>
      <p class="lead">층별 평면도 그림(PNG·JPG)이나 PDF를 한꺼번에 골라 주세요. 도면에 적힌 제목이나 파일 이름에서 층 이름을 채워요. 이름은 사진 파일 이름 앞에 붙어요.</p>
      <button class="btn btn-secondary btn-block" type="button" onClick={() => fileRef.current?.click()}>
        도면 파일 고르기
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" multiple hidden onChange={onFiles} data-testid="sheet-input" />
      <p class="field-note">크게 키워도 글자가 또렷하려면 가로 4,000px 이상 그림이나 PDF가 좋아요.</p>

      <h2>도면 없는 곳</h2>
      <p class="small muted" style="margin:0 0 8px">외부·옥상·세대 내부처럼 도면이 없는 곳은 그림 없이 기록 목록으로 남겨요.</p>
      <div class="chips">
        {['외부', '옥상', '세대 내부', '기타'].map((n) => (
          <button key={n} type="button" class="chip" onClick={() => addNoPlan(n)}>
            + {n}
          </button>
        ))}
      </div>

      {sheets.length > 0 && (
        <>
          <h2>
            층 {sheets.length}개{' '}
            {!pulled && (
              <button class="link" type="button" style="font-size:15px;margin-left:8px" onClick={sortByFloor}>
                층 순서대로 정리
              </button>
            )}
          </h2>
          {pulled && (
            <p class="notice" data-testid="pulled-note" style="margin:0 0 8px">
              사무실(서버)에서 받은 점검이에요. 받은 층의 이름·순서·그림은 여기서 고치지 않아요. 고칠 것이 있으면 사무실 화면에서 고쳐 주세요. 새 도면·도면 없는 곳은 더할 수 있어요.
            </p>
          )}
          {sheets.some(needsName) && (
            <p class="notice" data-testid="check-names" style="margin:0 0 8px">
              층 이름을 적어야 할 도면이 {sheets.filter(needsName).length}장 있어요.
            </p>
          )}
          <ul class="list">
            {sheets.map((s, i) => {
              const locked = fromServer(s);
              return (
              <li key={s.id} style="display:flex;gap:12px;align-items:center;padding:12px 0" data-testid="sheet-row">
                {isNoPlan(s) ? (
                  <span class="sheet-ph">도면 없음</span>
                ) : (
                  <img src={blobUrl(`sheet:${s.id}:${s.width}x${s.height}`, s.blob)} alt="" style="width:72px;height:52px;object-fit:contain;background:#fff;border:1px solid var(--line);border-radius:4px;flex:none" />
                )}
                <div style="flex:1;min-width:0">
                  {locked ? (
                    <strong style="display:block" data-testid="sheet-name-locked">
                      {s.name}
                    </strong>
                  ) : (
                    <input class={`input${needsName(s) ? ' check-name' : ''}`} aria-label="층 이름" value={s.name} onChange={(e) => rename(s, e.currentTarget.value)} />
                  )}
                  {needsName(s) && (
                    <span class="check-name-note" data-testid="check-name">
                      층 이름을 적어 주세요.
                    </span>
                  )}
                  <span class="cap num">
                    {isNoPlan(s) ? '도면 없는 곳' : `${s.width.toLocaleString()}×${s.height.toLocaleString()}px`}
                    {contents(s).text ? ` · ${contents(s).text}` : ''}
                    {locked ? ' · 사무실에서 받음' : ''}
                  </span>
                </div>
                {!pulled && (
                  <div style="display:flex;flex-direction:column;gap:4px;flex:none">
                    <button class="btn btn-secondary btn-sm" type="button" aria-label={`${s.name} 위로`} disabled={i === 0} onClick={() => move(i, -1)} style="padding:0 12px">
                      ▲
                    </button>
                    <button class="btn btn-secondary btn-sm" type="button" aria-label={`${s.name} 아래로`} disabled={i === sheets.length - 1} onClick={() => move(i, 1)} style="padding:0 12px">
                      ▼
                    </button>
                  </div>
                )}
                {!locked && (
                  <div style="display:flex;flex-direction:column;flex:none">
                    <button class="link" type="button" style="padding:0" onClick={() => startReplace(s)}>
                      {isNoPlan(s) ? '그림 넣기' : '그림 바꾸기'}
                    </button>
                    <button class="link danger" type="button" style="padding:0" onClick={() => remove(s)}>
                      지우기
                    </button>
                  </div>
                )}
              </li>
              );
            })}
          </ul>
          <input ref={replaceRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" hidden onChange={onReplaceFile} data-testid="replace-input" />
          {sheets.some((s) => !fromServer(s)) && <p class="field-note">「그림 바꾸기」: 더 선명한 그림으로 바꿔도 핀은 같은 자리에 남아요(같은 도면을 크게 뽑은 그림일 때).</p>}
        </>
      )}

      <div class="bottombar">
        <div class="inner">
          <button class="btn btn-primary" type="button" disabled={!sheets.length} onClick={() => void leave()}>
            {sheets.length ? '기록하러 가기' : '도면이나 도면 없는 곳을 먼저 더해 주세요'}
          </button>
        </div>
      </div>
    </div>
  );
}
