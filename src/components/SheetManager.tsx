/** 도면 넣기·고치기: 층별 그림·PDF 올리기, 층 이름, 순서, 지우기. */
import { useRef, useState } from 'preact/hooks';
import { blobUrl } from '../lib/browser';
import { deleteSheet, newId, putSheet, renameSheet, reorderSheets, settleSheets, updatePin } from '../lib/db';
import { isUnplaced } from '../lib/floorPin';
import { imageSize, pdfToImages } from '../lib/images';
import { needsFloorName } from '../lib/floorTitle';
import { floorOrder, isInOrder, nameItems, readFloorNames, readPlanFiles } from '../lib/planFiles';
import { shareGone } from '../lib/panoPin';
import { whyKeepPanos } from '../lib/panoServer';
import { isNoPlan, type ProjectData, type Sheet } from '../lib/types';
import { go } from '../hooks';
import { confirmDialog, runBusy, toast } from './ui';

export function SheetManager({ data }: { data: ProjectData }) {
  const { project, sheets, pins } = data;
  const fileRef = useRef<HTMLInputElement>(null);
  // 서버에서 받은 점검(사무실에서 등록한 집): 받은 층(받은 때보다 먼저 만든 층)은 여기서 고치지 않는다 — 층 기록을 고치면
  // 사무실이 그사이 바꾼 도면이 옛 그림으로 되돌아간다(2026-12-14 검토). 새로 더한 층은 고칠 수 있고, 순서 바꾸기는 모두 막는다.
  const pulled = !!project.pulledAt;
  const fromServer = (s: Sheet) => pulled && s.createdAt <= project.pulledAt!;

  const onFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const added = await runBusy('도면 넣는 중', async (progress) => {
      const items = await readPlanFiles(files, newId, progress);
      if (!items.length) return { count: 0, read: 0 };
      const named = () => nameItems(items, sheets.map((s) => s.name));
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
  const nextName = (base: string) => {
    const names = new Set(sheets.map((s) => s.name));
    let name = base;
    for (let k = 2; names.has(name); k++) name = `${base} ${k}`;
    return name;
  };
  const addingNoPlan = useRef(false);
  const addNoPlan = async (base: string) => {
    if (addingNoPlan.current) return;
    addingNoPlan.current = true;
    setTimeout(() => (addingNoPlan.current = false), 600);
    const name = nextName(base);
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
        `핀 ${n}개는 도면의 같은 자리에 남아요.` +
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
    const nPano = (data.panos ?? []).filter((p) => p.sheetId === s.id).length;
    const text = [nPhoto && `사진 ${nPhoto}장`, nPano && `360 자리 ${nPano}곳`, nPin && `${isNoPlan(s) ? '기록' : '핀'} ${nPin}개`, nAudio && `녹음 ${nAudio}개`].filter(Boolean).join(' · ');
    return { pins: nPin + nPano, photos: nPhoto, text };
  };
  const remove = async (s: Sheet) => {
    const has = contents(s);
    const spots = (data.panos ?? []).filter((p) => p.sheetId === s.id);
    const keep = spots.length ? await runBusy('확인하는 중', () => whyKeepPanos(project.id, spots, '층')) : null;
    if (keep) return toast(keep, true);
    const ok = await confirmDialog({
      title: `「${s.name}」 도면을 지울까요?`,
      message: has.text ? `이 층의 ${has.text}도 함께 지워지고 되돌릴 수 없어요.${spots.length ? ' 사무실에서 넣은 360 사진이 있으면 함께 안 보이게 돼요.' : ''}` : '되돌릴 수 없어요.',
      confirmLabel: '도면 지우기',
      danger: true,
    });
    if (!ok) return;
    // 이 층에서 찍은 360 사진이 다른 층의 빈 자리로 저절로 들어가지 않게, 남은 자리에 적어 둔다
    for (const { id, note } of shareGone((data.panos ?? []).filter((p) => p.sheetId !== s.id), spots, Date.now())) await updatePin(id, note);
    await deleteSheet(s.id);
  };

  return (
    <div class="page">
      <div class="topbar" style="padding-left:0;padding-right:0">
        <button class="back" type="button" onClick={() => void leave()}>
          ‹ 도면
        </button>
        <span class="title">{project.name}</span>
      </div>
      {/* 사무실에서 받은 점검은 있던 층을 여기서 못 고친다 → 들어오자마자 할 수 있는 것과 없는 것을 말한다(2026-12-31 평가 「고치러 들어왔는데 못 고친다」) */}
      <h1>{pulled ? '층 더하기' : '도면 넣기'}</h1>
      {pulled ? (
        <p class="lead" data-testid="pulled-note">
          도면 없는 곳이나 새 도면을 더할 수 있어요. 받은 층의 이름과 순서는 사무실 화면에서 고쳐요.
        </p>
      ) : (
        <p class="lead">층별 평면도 PDF나 그림을 한꺼번에 골라 주세요. 층 이름은 도면에서 읽어 채우고, 못 읽은 것만 적으면 돼요.</p>
      )}
      <button class="btn btn-secondary btn-block" type="button" onClick={() => fileRef.current?.click()}>
        도면 파일 고르기
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" multiple hidden onChange={onFiles} data-testid="sheet-input" />
      <p class="field-note">도면은 PDF 파일이 가장 또렷해요. 사진으로 찍은 도면은 크게 키우면 글자가 흐려질 수 있어요.</p>

      <h2>도면 없는 곳</h2>
      <p class="small muted" style="margin:0 0 8px">도면이 없는 곳은 그림 없이 기록 목록으로 남겨요.</p>
      <div class="chips">
        {/* 이미 있는 외부·옥상은 또 만들지 않게 뺀다(세대 내부·기타는 여럿일 수 있다) */}
        {['외부', '옥상', '세대 내부', '기타'].filter((n) => (n !== '외부' && n !== '옥상') || !sheets.some((s) => s.name.trim() === n)).map((n) => (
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
              <button class="link" type="button" style="margin-left:8px" onClick={sortByFloor}>
                층 순서대로 정리
              </button>
            )}
          </h2>
          {sheets.some(needsName) && (
            <p class="notice" data-testid="check-names" style="margin:0 0 8px">
              층 이름을 적어야 할 도면이 {sheets.filter(needsName).length}장 있어요.
            </p>
          )}
          <ul class="list">
            {sheets.map((s, i) => {
              const locked = fromServer(s);
              return (
              <li key={s.id} class="sheet-row" data-testid="sheet-row">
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
                    {[contents(s).text || (locked ? '' : '아직 기록 없음'), !locked && pulled ? '이 휴대폰에서 더함' : ''].filter(Boolean).join(' · ')}
                  </span>
                </div>
                {(!pulled || !locked) && (
                  <div class="sheet-acts">
                    {!pulled && (
                      <>
                        <button class="btn btn-secondary btn-sm" type="button" aria-label={`${s.name} 위로`} disabled={i === 0} onClick={() => move(i, -1)}>
                          위로
                        </button>
                        <button class="btn btn-secondary btn-sm" type="button" aria-label={`${s.name} 아래로`} disabled={i === sheets.length - 1} onClick={() => move(i, 1)}>
                          아래로
                        </button>
                      </>
                    )}
                    {!locked && (
                      <>
                        <button class="link" type="button" onClick={() => startReplace(s)}>
                          {isNoPlan(s) ? '그림 넣기' : '그림 바꾸기'}
                        </button>
                        <button class="link danger" type="button" onClick={() => remove(s)}>
                          지우기
                        </button>
                      </>
                    )}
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
            {!sheets.length ? '도면이나 도면 없는 곳을 먼저 더해 주세요' : '기록하러 가기'}
          </button>
        </div>
      </div>
    </div>
  );
}
