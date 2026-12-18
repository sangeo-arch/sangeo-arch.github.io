/**
 * 사무실 화면 받기(2026-12-15): 전체 · 이 층 · 고른 사진 · 한 장.
 * 휴대폰에 있는 원본이 아니라 서버에 올라온 것을 받아 묶는다. 이름은 어느 것으로 받아도 같다(officePhotos.photoPlaces).
 * 못 받은 것이 있으면 받은 것만 묶고, 묶음 안 「빠진 사진.txt」와 화면에 적는다(모르고 지나가지 않게).
 */
import { buildHwpxBlob, buildPlanImages } from './deliverables';
import { audioPlaces, hasContent, officeFloors, orderEntries, photoPlaces, pinWord, withLost, type OfficeFloor } from './officePhotos';
import { downloadFiles, fkey, type OfficeClient, type WantFile } from './officeUpload';
import { formatDateTime, makeUniquePaths, projectFileStem } from './naming';
import { locationLabel, recordText } from './record';
import { buildCsv, csvBlob, type ReportRow, type ReportSheet } from './report';
import { groupBySeumteo, seumteoFileName } from './seumteo';
import type { Pin, Project, Sheet } from './types';
import { buildStoredZip, type ZipInput } from './zip';
import { tagCode, type FileKind, type ProjectView } from '../shared/sync-model';

export type ExportScope = { kind: 'all' } | { kind: 'floor'; sheetId: string } | { kind: 'photos'; ids: ReadonlySet<string> };

export interface ExportFile {
  /** 묶음 안 경로 */
  path: string;
  kind: FileKind;
  id: string;
  size?: number;
  modified?: number;
}
export interface ExportPlan {
  /** 내려받기 폴더에 생길 이름 */
  fileName: string;
  files: ExportFile[];
  /** 핀 평면도를 그릴 층 */
  plans: { floor: OfficeFloor; path: string }[];
  /**
   * 사진대지·점검표·핀 목록도 넣는가(전체 받기·이 층 받기). 이 층 받기는 그 층 것만 — 1GB 가 넘는 점검은 「전체 받기」가 막히므로,
   * 층마다 받아도 사진대지가 나오게(2026-12-18 재검토: 실제 점검 881장은 약 4GB 라 사진대지를 받을 길이 없었다)
   */
  documents: boolean;
  /** 이 층 받기일 때 문서에 넣을 층 id(없으면 모든 층) */
  docSheetId?: string;
  /** 사진 수(같은 사진이 항목별 폴더에 또 들어가도 한 번만) */
  photos: number;
  /** 아직 휴대폰에서 안 올라와 못 넣는 사진·녹음 이름 */
  notUploaded: string[];
  /** 받을 양(바이트, 같은 파일은 한 번) */
  bytes: number;
}

/** 한 번에 받는 양의 한도 — 넘으면 나눠 받게 안내(PC 메모리·zip 4GB) */
export const EXPORT_MAX_BYTES = 1024 * 1024 * 1024;

export function planExport(view: ProjectView, scope: ExportScope): ExportPlan {
  const floors = officeFloors(view);
  const names = photoPlaces(view, floors);
  const sounds = audioPlaces(view, floors);
  const stem = projectFileStem(view.project?.name ?? '', view.project?.date ?? '');
  const all = scope.kind === 'all';
  const inScope = floors.filter((f) => scope.kind !== 'floor' || f.sheet.id === scope.sheetId);
  const plan: ExportPlan = {
    fileName: '',
    files: [],
    plans: [],
    documents: all || scope.kind === 'floor',
    ...(scope.kind === 'floor' ? { docSheetId: scope.sheetId } : {}),
    photos: 0,
    notUploaded: [],
    bytes: 0,
  };

  for (const f of inScope) {
    for (const p of f.photos) {
      if (scope.kind === 'photos' && !scope.ids.has(p.id)) continue;
      const name = names.get(p.id)!.name;
      if (!p.uploaded) {
        plan.notUploaded.push(name);
        continue;
      }
      plan.photos += 1;
      plan.files.push({ path: all ? `사진/${f.folder}/${name}` : name, kind: 'photo', id: p.id, size: p.size, modified: p.takenAt || p.createdAt });
    }
    if (scope.kind === 'photos') continue;
    for (const a of f.groups.flatMap((g) => g.audios)) {
      const name = sounds.get(a.id)!.name;
      if (a.uploaded) plan.files.push({ path: all ? `녹음/${f.folder}/${name}` : name, kind: 'audio', id: a.id, modified: a.createdAt });
      else plan.notUploaded.push(name);
    }
    // 핀이 하나라도 찍힌 층만(빈 도면은 넣지 않는다)
    if (f.sheet.kind === 'plan' && f.groups.some((g) => g.placed)) {
      const name = `${f.folder}_핀평면도.png`;
      if (f.sheet.uploaded) plan.plans.push({ floor: f, path: all ? `평면도/${name}` : name });
      else plan.notUploaded.push(name);
    }
  }
  if (all) {
    // 세움터 항목을 붙인 사진만, 보고서 초안 도구가 읽는 이름(앞 = 항목 번호, 끝 = -번호)
    for (const g of groupBySeumteo(orderEntries(view)))
      g.photos.forEach((x, i) => {
        const path = `보고서항목별/${seumteoFileName(g.item.code, x.caption, i + 1, x.ext)}`;
        if (x.uploaded) plan.files.push({ path, kind: x.kind, id: x.id, size: x.size });
        else if (x.kind === 'page') plan.notUploaded.push(path.slice(path.indexOf('/') + 1));
      });
  }
  const only = scope.kind === 'floor' ? inScope[0] : undefined;
  plan.fileName = all ? `${stem}.zip` : only ? `${stem}_${only.folder}.zip` : plan.photos === 1 && !plan.notUploaded.length ? plan.files[0].path : `${stem}_고른사진_${plan.photos}장.zip`;
  const uniq = new Map(plan.files.map((x) => [fkey(x), x.size ?? 0]));
  plan.bytes = [...uniq.values()].reduce((s, n) => s + n, 0);
  const paths = makeUniquePaths(plan.files.map((x) => x.path));
  plan.files.forEach((x, i) => (x.path = paths[i]));
  return plan;
}

export type ExportProgress = (label: string, done: number, total: number) => void;
export interface ExportResult {
  blob: Blob;
  fileName: string;
  /** 넣은 사진 수 */
  photos: number;
  /** 빠진 것의 이름(아직 안 올라옴 + 받다 실패) */
  notUploaded: string[];
  failed: string[];
}

export async function buildExport(pid: string, view: ProjectView, plan: ExportPlan, client: OfficeClient, onProgress?: ExportProgress): Promise<ExportResult> {
  const want: WantFile[] = [...plan.files.map(({ kind, id, size }) => ({ kind, id, size })), ...plan.plans.map((p) => ({ kind: 'sheet' as const, id: p.floor.sheet.id }))];
  const total = new Set(want.map(fkey)).size;
  onProgress?.('사진 받는 중', 0, total);
  const { blobs, missing } = await downloadFiles(pid, want, client, (n) => onProgress?.('사진 받는 중', n, total));
  const lost = new Set(missing.map(fkey));
  const got = plan.files.filter((f) => blobs.has(fkey(f)));
  // 같은 사진이 항목별 폴더에도 들어가므로 파일마다 한 번만 센다
  const seen = new Set<string>();
  const failed = plan.files.filter((f) => lost.has(fkey(f)) && !seen.has(fkey(f)) && seen.add(fkey(f))).map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  failed.push(...plan.plans.filter((p) => lost.has(`sheet|${p.floor.sheet.id}`)).map((p) => p.path.slice(p.path.lastIndexOf('/') + 1)));
  const photos = new Set(got.filter((f) => f.kind === 'photo').map((f) => f.id)).size;
  if (total > 0 && blobs.size === 0) throw new Error('사진을 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.');

  // 고른 사진 한 장은 묶지 않고 그대로
  if (!plan.fileName.endsWith('.zip')) return { blob: blobs.get(fkey(plan.files[0]))!, fileName: plan.fileName, photos, notUploaded: plan.notUploaded, failed };

  const report = reportSheets(view, blobs);
  const entries: ZipInput[] = [];
  const planBlobs = new Map<string, Blob>();
  const drawn = report.filter((r) => plan.plans.some((p) => p.floor.sheet.id === r.sheet.id) && blobs.has(`sheet|${r.sheet.id}`));
  for (const r of drawn) {
    try {
      const [img] = await buildPlanImages([r]);
      if (!img) continue;
      planBlobs.set(r.sheet.id, img.data);
      entries.push({ path: plan.plans.find((p) => p.floor.sheet.id === r.sheet.id)!.path, data: img.data });
    } catch {
      failed.push(`${r.sheet.name} 핀 평면도`);
    }
    onProgress?.('핀 평면도 그리는 중', entries.length, drawn.length);
  }
  if (plan.documents) {
    // 이 층 받기면 그 층만(다른 층 사진은 받지 않았으므로 넣으면 「받지 못함」으로 나온다), 파일 이름 끝에 층 이름
    const docReport = plan.docSheetId ? report.filter((r) => r.sheet.id === plan.docSheetId) : report;
    const floorName = plan.docSheetId ? officeFloors(view).find((f) => f.sheet.id === plan.docSheetId)?.folder : undefined;
    const stem = projectFileStem(view.project!.name, view.project!.date) + (floorName ? `_${floorName}` : '');
    const withRows = docReport.filter((r) => r.rows.length > 0);
    if (withRows.length) {
      entries.push({ path: `점검표_${stem}.csv`, data: buildCsv(withRows) });
      const pins = pinListCsv(view, docReport);
      if (pins) entries.push({ path: `핀 찍은 것 목록_${stem}.csv`, data: pins });
      try {
        entries.push({ path: `사진대지_${stem}.hwpx`, data: await buildHwpxBlob({ project: view.project as Project, sheets: [], pins: [], photos: [], audios: [] }, docReport, (_l, d, t) => onProgress?.('사진대지 만드는 중', d, t), planBlobs) });
      } catch {
        // 문서를 못 만들어도 사진은 받게
        failed.push('사진대지(한글 파일)');
      }
    }
  }
  for (const f of got) entries.push({ path: f.path, data: blobs.get(fkey(f))!, ...(f.modified ? { modified: new Date(f.modified) } : {}) });
  if (failed.length || plan.notUploaded.length) entries.unshift({ path: '빠진 사진.txt', data: missingNote(failed, plan.notUploaded) });
  const blob = await buildStoredZip(entries, (d, t) => onProgress?.('한 파일로 묶는 중', d, t));
  return { blob, fileName: plan.fileName, photos, notUploaded: plan.notUploaded, failed };
}

function missingNote(failed: string[], notUploaded: string[]): Blob {
  const lines: string[] = ['이 묶음에 들어가지 못한 것이에요.', ''];
  if (failed.length) lines.push('[받다가 실패한 것 - 다시 받아 주세요]', ...failed, '');
  if (notUploaded.length) lines.push('[아직 휴대폰에서 올라오지 않은 것 - 휴대폰을 와이파이에 연결하고 앱을 열어 두세요]', ...notUploaded, '');
  return new Blob(['﻿' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' });
}

/** 서버에서 받은 것으로 보고서용 표·사진대지 자료를 만든다(휴대폰의 buildReport 와 같은 모양) */
export function reportSheets(view: ProjectView, blobs: ReadonlyMap<string, Blob>): ReportSheet[] {
  const pid = view.project?.id ?? '';
  const floors = officeFloors(view);
  const names = photoPlaces(view, floors);
  const sounds = audioPlaces(view, floors);
  const none = new Blob([]);
  return floors.map((f): ReportSheet => {
    const plan = blobs.get(`sheet|${f.sheet.id}`);
    const sheet: Sheet = {
      id: f.sheet.id,
      projectId: pid,
      name: f.sheet.name,
      order: f.sheet.order,
      // 도면을 못 받았으면 도면 없는 곳처럼(표는 그대로 나온다)
      kind: f.sheet.kind === 'plan' && plan ? 'plan' : 'noplan',
      blob: plan ?? none,
      mime: plan?.type ?? '',
      width: 0,
      height: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    const rows = f.groups
      .filter((g) => g.placed || hasContent(g))
      .map((g): ReportRow => {
        const pin: Pin = { ...g.pin, projectId: pid, ...(g.placed || locationLabel(g.pin) ? {} : { location: '층 사진' }) };
        return {
          sheet,
          pin,
          label: g.label,
          unplaced: !g.placed,
          photos: g.photos.map((p) => {
            const at = names.get(p.id)!;
            const { uploaded: _u, thumb: _t, tags: _g, ...rest } = p;
            return { photo: { ...rest, projectId: pid, blob: blobs.get(fkey({ kind: 'photo', id: p.id })) ?? none, thumb: none }, fileName: at.name, path: `사진/${at.folder}/${at.name}` };
          }),
          audios: g.audios.map((a) => {
            const at = sounds.get(a.id)!;
            return { audio: { id: a.id, projectId: pid, pinId: a.pinId, blob: none, mime: a.mime, durationMs: a.durationMs, createdAt: a.createdAt }, fileName: at.name, path: `녹음/${at.folder}/${at.name}` };
          }),
        };
      });
    return { sheet, rows, planPath: `평면도/${f.folder}_핀평면도.png` };
  });
}

const PIN_LIST_HEADERS = ['층', '핀', '위치', '내용', '지난번 지적', '보고서 항목', '사진 수', '사진 파일 이름', '기록 시각'];
/** 「핀 찍은 것 목록」 — 중요해서 핀을 찍은 곳만. 보고서 종합의견에서 빠지지 않았는지 견주는 표 */
export function pinListCsv(view: ProjectView, report: ReportSheet[]): Blob | null {
  const tags = new Map(view.photos.map((p) => [p.id, p.tags]));
  const rows = report.flatMap((s) =>
    s.rows
      .filter((r) => !r.unplaced)
      .map((r) => {
        const items = [...new Set(r.photos.flatMap((p) => tags.get(p.photo.id) ?? []))];
        const kind = withLost(view).sheets.find((x) => x.id === s.sheet.id)?.kind ?? 'plan';
        return [
          s.sheet.name,
          `${pinWord({ kind })} ${r.label}`,
          locationLabel(r.pin),
          recordText(r.pin),
          r.pin.prior ? [r.pin.prior.tags.map(tagCode).join(', '), r.pin.prior.text].filter(Boolean).join(' ') : '',
          items.join('\n'),
          String(r.photos.length),
          r.photos.map((p) => p.fileName).join('\n'),
          formatDateTime(r.pin.createdAt),
        ];
      }),
  );
  return rows.length ? csvBlob([PIN_LIST_HEADERS, ...rows]) : null;
}
