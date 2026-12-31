/**
 * 사무실(PC) 화면: 층별 도면과 핀 목록을 나란히 보고, 고치고, 보고서용 자료를 내려받는다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { blobUrl, copyTable, saveFile } from '../lib/browser';
import { applyNumbers, deleteAudio, deletePhoto, deletePin, updatePin, updateProject } from '../lib/db';
import { buildAllZip, buildDocxBlob, buildHwpxBlob, buildPhotosZip, buildPlansZip, deliverableNames } from '../lib/deliverables';
import { formatDate, formatDuration } from '../lib/naming';
import { classOf } from '../lib/fieldClass';
import { renumberSheet } from '../lib/numbering';
import { buildCopyTable, buildCsv, buildReport, type ReportRow } from '../lib/report';
import { isNoPlan, type Photo, type Pin, type ProjectData } from '../lib/types';
import { filledMeasures, formatMeasure, methodLabel } from '../lib/record';
import { RecordFields } from './RecordFields';
import { ClassPicker } from './ClassPicker';
import { PartChips } from './PartChips';
import { go, useDebouncedSave } from '../hooks';
import { PhotoViewer, type ViewerItem } from './PhotoViewer';
import { PlanViewer } from './PlanViewer';
import { Logo, confirmDialog, errorText, lessMotion, runBusy, toast } from './ui';

export function OfficeView(props: { data: ProjectData; sheetParam: string | null }) {
  const { data } = props;
  const { project, sheets } = data;
  const report = useMemo(() => buildReport(data), [data]);
  const names = deliverableNames(data);
  // 층을 고르지 않았으면 핀이 있는 첫 층을 연다
  const current = report.find((r) => r.sheet.id === props.sheetParam) ?? report.find((r) => r.rows.length > 0) ?? report[0];
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [viewer, setViewer] = useState<{ items: ViewerItem[]; start: number } | null>(null);

  const totals = useMemo(
    () => ({
      pins: report.reduce((s, r) => s + r.rows.filter((x) => !x.unplaced).length, 0),
      photos: report.reduce((s, r) => s + r.rows.reduce((t, x) => t + x.photos.length, 0), 0),
      audios: report.reduce((s, r) => s + r.rows.reduce((t, x) => t + x.audios.length, 0), 0),
    }),
    [report],
  );

  useEffect(() => {
    if (!selected) return;
    document.getElementById(`pin-${selected}`)?.scrollIntoView({ behavior: lessMotion() ? 'auto' : 'smooth', block: 'nearest' });
  }, [selected]);

  // 고른 층이 화면 밖에 있지 않게(층이 많은 건물)
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = tabsRef.current;
    const tab = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (box && tab) box.scrollLeft = tab.offsetLeft - box.offsetLeft - (box.clientWidth - tab.offsetWidth) / 2;
  }, [current?.sheet.id]);

  const download = async (kind: 'all' | 'photos' | 'plans' | 'hwpx' | 'docx' | 'csv') => {
    if (kind === 'csv') {
      saveFile(buildCsv(report), names.csv);
      return;
    }
    const blob = await runBusy('내려받을 파일 만드는 중', (progress) => {
      const p = (l: string, d: number, t: number) => progress(l, d, t);
      if (kind === 'all') return buildAllZip(data, p);
      if (kind === 'photos') return buildPhotosZip(data, p);
      if (kind === 'plans') return buildPlansZip(data, p);
      if (kind === 'hwpx') return buildHwpxBlob(data, report, p);
      return buildDocxBlob(data, report, p);
    });
    if (blob) {
      saveFile(blob, names[kind]);
      toast('내려받기를 시작했어요');
    }
  };

  const copy = async (sheetId?: string) => {
    try {
      const t = buildCopyTable(report, sheetId);
      await copyTable(t.html, t.text);
      toast('표를 복사했어요. 한글에서 붙여넣기(Ctrl+V) 하세요.');
    } catch (e) {
      toast(errorText(e), true);
    }
  };

  const renumber = async () => {
    if (!current) return;
    const changes = renumberSheet(data.pins, current.sheet.id);
    if (!changes.size) {
      toast('번호가 이미 1부터 차례대로예요');
      return;
    }
    const ok = await confirmDialog({
      title: `${current.sheet.name} 핀 번호를 다시 매길까요?`,
      message: `빈 번호 없이 1부터 차례대로 바꿔요(${changes.size}개 바뀜). 이미 내려받은 사진 파일 이름과 달라질 수 있어요.`,
      confirmLabel: '번호 다시 매기기',
    });
    if (ok) await applyNumbers(project.id, changes);
  };

  if (!current) {
    return (
      <div class="page">
        <header class="topbar" style="padding-left:0;padding-right:0">
          <Logo />
        </header>
        <h1>{project.name}</h1>
        <p class="empty">도면이 없어요.</p>
        <button class="btn btn-secondary" type="button" onClick={() => go(`/p/${project.id}/sheets`)}>
          도면 넣기
        </button>
      </div>
    );
  }

  // 「층 사진」(핀 없이 찍은 사진)은 핀이 아니다 — 도면과 핀 수에서 빼고 목록 맨 뒤에 사진만 보여 준다
  const pinsOnSheet = current.rows.filter((r) => !r.unplaced);
  const loose = current.rows.filter((r) => r.unplaced);
  const openPhoto = (row: ReportRow) => (i: number) => setViewer({ items: row.photos.map((p) => ({ photo: p.photo, fileName: p.fileName })), start: i });
  return (
    <div class="page wide">
      <header class="topbar topbar-nav" style="padding-left:0;padding-right:0">
        <Logo />
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => go(`/p/${project.id}?sheet=${current.sheet.id}`)}>
          현장 앱 ›
        </button>
      </header>
      <div class="office-head">
        <div class="meta">
          <h1>{project.name}</h1>
          <div class="kv num">
            <ProjectFields id={project.id} name={project.name} date={project.date} />
            <span>
              {formatDate(project.date)} · 층 {sheets.length}개 · 핀 {totals.pins}개 · 사진 {totals.photos}장{totals.audios ? ` · 녹음 ${totals.audios}개` : ''}
            </span>
          </div>
        </div>
      </div>
      <div class="downloads" role="group" aria-label="내려받기">
        <button class="btn btn-primary" type="button" onClick={() => download('all')}>
          보고서 자료 전부 받기
        </button>
      </div>
      {/* 받기 단추 일곱 개가 한꺼번에 보여 무엇을 누를지 몰랐다 → 하나만 두고 나머지는 접는다(2026-12-31) */}
      <details class="record-more office-each">
        <summary>하나씩 따로 받기</summary>
        <div class="downloads" role="group" aria-label="하나씩 따로 받기">
        <button class="btn btn-secondary" type="button" onClick={() => download('photos')}>
          원본 사진만
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => download('plans')}>
          핀 평면도
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => download('hwpx')}>
          한글 사진대지
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => download('docx')}>
          워드용 표
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => download('csv')}>
          엑셀용 표
        </button>
        <button class="btn btn-secondary" type="button" onClick={() => copy()}>
          표 복사
        </button>
        </div>
      <p class="field-note" style="margin:0 0 16px">
        한글 사진대지는 한글에서 바로 열려요(층마다 핀 평면도와 사진 표). 사진 파일 이름은 「층_핀번호_위치_순번」이에요(예: 1층_03_남자화장실천정_1.jpg). 한글에서 「그림 넣기」로 여러 장을 한꺼번에 고르면 돼요.
      </p>

      </details>
      <div class="tabs office-tabs" role="tablist" aria-label="층" ref={tabsRef} style="padding-left:0;padding-right:0">
        {report.map((r) => (
          <button
            key={r.sheet.id}
            class="tab"
            role="tab"
            type="button"
            aria-selected={r.sheet.id === current.sheet.id}
            onClick={() => {
              setSelected(null);
              go(`/p/${project.id}/office?sheet=${r.sheet.id}`);
            }}
          >
            {r.sheet.name}
            {r.rows.some((x) => x.photos.length) && <span class="count num">{r.rows.reduce((n, x) => n + x.photos.length, 0)}장</span>}
          </button>
        ))}
      </div>

      <div class="office-grid">
        <div class="office-plan">
          {isNoPlan(current.sheet) ? (
            <div class="noplan-box">
              <p style="margin:0;font-weight:600;color:var(--ink)">{current.sheet.name} — 도면 없는 곳</p>
              <p style="margin:0">기록 {pinsOnSheet.length}개는 오른쪽 목록에서 봐요.</p>
            </div>
          ) : (
            <PlanViewer
              label={`${current.sheet.name} 도면`}
              src={blobUrl(`sheet:${current.sheet.id}:${current.sheet.width}x${current.sheet.height}`, current.sheet.blob)}
              width={current.sheet.width}
              height={current.sheet.height}
              resetKey={`office:${current.sheet.id}`}
              pins={pinsOnSheet.map((r) => ({ id: r.pin.id, number: r.pin.number, x: r.pin.x, y: r.pin.y, hasPhoto: r.photos.length > 0 }))}
              selectedId={selected}
              onPinTap={(id) => setSelected(id)}
              focus={focus}
            />
          )}
        </div>
        <section aria-label={`${current.sheet.name} 핀 목록`}>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <h2 style="margin:0;flex:1">
              {current.sheet.name} 핀 {pinsOnSheet.length}개
            </h2>
            <button class="link" type="button" onClick={() => copy(current.sheet.id)}>
              이 층 표 복사
            </button>
          </div>
          {pinsOnSheet.length === 0 && !loose.length && <p class="empty">이 층에는 핀이 없어요.</p>}
          {pinsOnSheet.map((row) => (
            <PinCard
              key={row.pin.id}
              row={row}
              selected={row.pin.id === selected}
              onSelect={() => {
                setSelected(row.pin.id);
                setFocus({ id: row.pin.id, nonce: Date.now() });
              }}
              onOpenPhoto={openPhoto(row)}
            />
          ))}
          {loose.map((row) => (
            <article class="pin-card" key={row.pin.id} data-testid="floor-photos">
              <h3>
                {current.sheet.name} 사진 <span class="num">{row.photos.length}장</span> <span class="cap">핀 없이 찍은 사진</span>
              </h3>
              <PhotoGrid row={row} onOpen={openPhoto(row)} />
            </article>
          ))}
          {pinsOnSheet.length > 0 && (
            <button class="link" type="button" style="margin-top:24px" onClick={renumber}>
              핀 번호 1부터 다시 매기기
            </button>
          )}
        </section>
      </div>
      {viewer && (
        <PhotoViewer
          items={viewer.items}
          start={viewer.start}
          allowSave
          onClose={() => setViewer(null)}
          onDelete={async (p: Photo) => {
            const ok = await confirmDialog({ title: '이 사진을 지울까요?', message: '지운 사진은 되돌릴 수 없어요.', confirmLabel: '사진 지우기', danger: true });
            if (!ok) return;
            await deletePhoto(p.id);
            setViewer(null);
          }}
        />
      )}
    </div>
  );
}

function ProjectFields(props: { id: string; name: string; date: string }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(props.name);
  const [date, setDate] = useState(props.date);
  if (!editing)
    return (
      <button class="link" type="button" onClick={() => setEditing(true)}>
        이름·날짜 고치기
      </button>
    );
  return (
    <form
      style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;width:100%"
      onSubmit={async (e) => {
        e.preventDefault();
        await updateProject(props.id, { name: name.trim() || props.name, date: date || props.date });
        setEditing(false);
      }}
    >
      <input class="input" style="flex:2 1 200px" aria-label="건물 이름" value={name} onInput={(e) => setName(e.currentTarget.value)} />
      <input class="input" style="flex:1 1 140px" type="date" aria-label="점검일" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
      <button class="btn btn-secondary btn-sm" type="submit">
        저장하기
      </button>
    </form>
  );
}

function PhotoGrid(props: { row: ReportRow; onOpen(i: number): void }) {
  return (
    <div class="photo-grid">
      {props.row.photos.map((p, i) => (
        <button key={p.photo.id} type="button" class="thumb" onClick={() => props.onOpen(i)} aria-label={`${p.fileName} 크게 보기`}>
          <img src={blobUrl(`thumb:${p.photo.id}`, p.photo.thumb)} alt={p.fileName} loading="lazy" />
          <span class="n num">{i + 1}</span>
        </button>
      ))}
    </div>
  );
}

function PinCard(props: { row: ReportRow; selected: boolean; onSelect(): void; onOpenPhoto(i: number): void }) {
  const { pin, photos, audios } = props.row;
  const [location, setLocation] = useState(pin.location);
  const [memo, setMemo] = useState(pin.memo);
  const editing = useRef(false);
  // 세움터용 칸은 처음 열 때 값이 있으면 펼쳐 둔다(그 뒤에는 사용자가 연 대로 — 손가락 밑에서 닫히지 않게)
  const [moreOpen] = useState(() => !!(pin.place || (pin.method && pin.method !== 'direct') || pin.measures?.length));
  // 다른 곳에서 바뀐 내용은 받아오되, 지금 입력 중인 칸은 건드리지 않는다
  useEffect(() => {
    if (editing.current) return;
    setLocation(pin.location);
    setMemo(pin.memo);
  }, [pin.id, pin.updatedAt]);
  const saveLoc = useDebouncedSave<string>((v) => updatePin(pin.id, { location: v.trim() }));
  const saveMemo = useDebouncedSave<string>((v) => updatePin(pin.id, { memo: v }));

  const remove = async () => {
    const ok = await confirmDialog({
      title: `핀 ${pin.number}번을 지울까요?`,
      message: `위치 이름·분류·메모${audios.length ? `와 녹음 ${audios.length}개` : ''}는 지워지고 되돌릴 수 없어요.${photos.length ? ` 사진 ${photos.length}장은 지워지지 않고 ${props.row.sheet.name} 사진에 남아요.` : ''}`,
      confirmLabel: '핀 지우기',
      danger: true,
    });
    if (ok) await deletePin(pin.id);
  };

  return (
    <article id={`pin-${pin.id}`} class={`pin-card${props.selected ? ' selected' : ''}`}>
      <div class="head">
        <button class="badge" type="button" onClick={props.onSelect} aria-label={`핀 ${pin.number} 도면에서 보기`}>
          {pin.number}
        </button>
        <input
          class="input"
          aria-label={`핀 ${pin.number} 위치 이름`}
          value={location}
          placeholder="위치 이름"
          onFocus={() => {
            editing.current = true;
            props.onSelect();
          }}
          onInput={(e) => {
            setLocation(e.currentTarget.value);
            saveLoc.schedule(e.currentTarget.value);
          }}
          onBlur={() => {
            editing.current = false;
            saveLoc.flush();
          }}
        />
      </div>
      <ClassPicker pin={pin} />
      {!classOf(pin) && !!pin.parts?.length && <PartChips pin={pin} />}
      <textarea
        class="textarea"
        style="margin-top:8px;min-height:72px"
        aria-label={`핀 ${pin.number} 메모`}
        value={memo}
        placeholder="메모"
        onFocus={() => {
          editing.current = true;
          props.onSelect();
        }}
        onInput={(e) => {
          setMemo(e.currentTarget.value);
          saveMemo.schedule(e.currentTarget.value);
        }}
        onBlur={() => {
          editing.current = false;
          saveMemo.flush();
        }}
      />
      <details class="record-more" open={moreOpen}>
        <summary>보고서 위치·확인 방법·잰 값{recordSummary(pin) ? ` — ${recordSummary(pin)}` : ''}</summary>
        <RecordFields pin={pin} sheetName={props.row.sheet.name} />
      </details>
      {photos.length > 0 ? (
        <PhotoGrid row={props.row} onOpen={props.onOpenPhoto} />
      ) : (
        <p class="cap" style="margin:8px 0 0">사진 없음</p>
      )}
      {photos.length > 0 && <p class="files">{photos.map((p) => p.fileName).join(' · ')}</p>}
      {audios.map((a, i) => (
        <div class="audio-row" key={a.audio.id}>
          <span class="small num" style="min-width:96px">
            녹음 {i + 1} · {formatDuration(a.audio.durationMs)}
          </span>
          <audio controls preload="none" src={blobUrl(`audio:${a.audio.id}`, a.audio.blob)} />
          <button class="link" type="button" onClick={() => saveFile(a.audio.blob, a.fileName)}>
            받기
          </button>
          <button
            class="link danger"
            type="button"
            onClick={async () => {
              const ok = await confirmDialog({ title: '이 녹음을 지울까요?', message: '되돌릴 수 없어요.', confirmLabel: '녹음 지우기', danger: true });
              if (ok) await deleteAudio(a.audio.id);
            }}
          >
            지우기
          </button>
        </div>
      ))}
      <button class="link danger" type="button" onClick={remove}>
        핀 지우기
      </button>
    </article>
  );
}

/** 접힌 칸 제목에 보일 짧은 요약: 위치 낱말 · 확인 방법(직접이 아니면) · 잰 값 */
function recordSummary(p: Pin): string {
  const parts: string[] = [];
  if (p.place) parts.push(p.place);
  if (p.method && p.method !== 'direct') parts.push(methodLabel(p.method));
  const ms = filledMeasures(p);
  if (ms.length) parts.push(ms.map(formatMeasure).join(', '));
  return parts.join(' · ');
}
