/** 도면 넣기·고치기: 층별 그림·PDF 올리기, 층 이름, 순서, 지우기. */
import { useRef } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { deleteSheet, newId, putSheet, renameSheet, reorderSheets } from '../lib/db';
import { imageSize, pdfToImages } from '../lib/images';
import { floorSortKey, guessFloorName } from '../lib/naming';
import { isNoPlan, type ProjectData, type Sheet } from '../lib/types';
import { go } from '../hooks';
import { confirmDialog, runBusy, toast } from './ui';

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
      const items: { name: string; blob: Blob; mime: string; width: number; height: number }[] = [];
      let i = 0;
      for (const f of files) {
        progress('도면 넣는 중', i++, files.length);
        const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        if (isPdf) {
          const pages = await pdfToImages(f, (d, t) => progress(`PDF 쪽 그림으로 바꾸는 중 (${f.name})`, d, t));
          const base = guessFloorName(f.name);
          for (const pg of pages)
            items.push({ name: pages.length > 1 ? `${base} ${pg.page}쪽` : base, blob: pg.blob, mime: 'image/png', width: pg.width, height: pg.height });
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)) {
          const { width, height } = await imageSize(f);
          items.push({ name: guessFloorName(f.name), blob: f, mime: f.type || 'image/png', width, height });
        }
      }
      // 층 순서(지하 → 지상 → 옥상)대로 뒤에 붙인다
      items.sort((a, b) => floorSortKey(a.name) - floorSortKey(b.name) || a.name.localeCompare(b.name, 'ko', { numeric: true }));
      const base = sheets.length;
      const now = Date.now();
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        const sheet: Sheet = { id: newId(), projectId: project.id, order: base + k, createdAt: now + k, updatedAt: now + k, ...it };
        await putSheet(sheet);
      }
      return items.length;
    });
    if (added === 0) toast('도면으로 쓸 그림(PNG·JPG)이나 PDF를 골라 주세요.', true);
    else if (added) toast(`도면 ${added}장을 넣었어요`);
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

  const move = async (idx: number, dir: -1 | 1) => {
    const ids = sheets.map((s) => s.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    await reorderSheets(project.id, ids);
  };

  const sortByFloor = async () => {
    const ids = [...sheets].sort((a, b) => floorSortKey(a.name) - floorSortKey(b.name) || a.order - b.order).map((s) => s.id);
    await reorderSheets(project.id, ids);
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
    const n = pins.filter((p) => p.sheetId === s.id).length;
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

  const remove = async (s: Sheet) => {
    const n = pins.filter((p) => p.sheetId === s.id).length;
    const ok = await confirmDialog({
      title: `「${s.name}」 도면을 지울까요?`,
      message: n ? `이 층의 핀 ${n}개와 사진·녹음도 함께 지워지고 되돌릴 수 없어요.` : '되돌릴 수 없어요.',
      confirmLabel: '도면 지우기',
      danger: true,
    });
    if (ok) await deleteSheet(s.id);
  };

  return (
    <div class="page">
      <div class="topbar" style="padding-left:0;padding-right:0">
        <button class="back" type="button" onClick={() => go(`/p/${project.id}`)}>
          ‹ 도면
        </button>
        <span class="title">{project.name}</span>
      </div>
      <h1>도면 넣기</h1>
      <p class="lead">층별 평면도 그림(PNG·JPG)이나 PDF를 한꺼번에 골라 주세요. 파일 이름으로 층 이름을 먼저 채워요(예: B1 → 지하1층). 이름은 사진 파일 이름 앞에 붙어요.</p>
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
                    <input class="input" aria-label="층 이름" value={s.name} onChange={(e) => renameSheet(s.id, e.currentTarget.value)} />
                  )}
                  <span class="cap num">
                    {isNoPlan(s) ? '도면 없는 곳' : `${s.width.toLocaleString()}×${s.height.toLocaleString()}px`} · {isNoPlan(s) ? '기록' : '핀'} {pins.filter((p) => p.sheetId === s.id).length}개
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
          <button class="btn btn-primary" type="button" disabled={!sheets.length} onClick={() => go(`/p/${project.id}`)}>
            {sheets.length ? '기록하러 가기' : '도면이나 도면 없는 곳을 먼저 더해 주세요'}
          </button>
        </div>
      </div>
    </div>
  );
}
