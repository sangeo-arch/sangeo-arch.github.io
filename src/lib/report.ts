/**
 * 보고서용 자료 정리 — 층·핀 순서, 사진·녹음 파일 이름, 표(CSV·복사용 HTML).
 * 화면·캔버스와 무관한 순수 함수만 둔다.
 */
import { partsText } from './fieldClass';
import { isUnplaced } from './floorPin';
import { audioFileName, cleanForFileName, extFromMime, formatDateTime, makeUniquePaths, padNumber, photoFileName } from './naming';
import { isNoPlan, type AudioNote, type Photo, type Pin, type ProjectData, type Sheet } from './types';
import { fileLocation, filledMeasures, formatMeasure, locationLabel, methodLabel, recordText } from './record';

export interface ReportPhoto {
  photo: Photo;
  /** 파일 이름만: 1층_03_남자화장실천장_1.jpg */
  fileName: string;
  /** 묶음 안 경로: 사진/1층/1층_03_남자화장실천장_1.jpg */
  path: string;
}

export interface ReportAudio {
  audio: AudioNote;
  fileName: string;
  path: string;
}

export interface ReportRow {
  sheet: Sheet;
  pin: Pin;
  photos: ReportPhoto[];
  audios: ReportAudio[];
  /** 번호 칸에 쓸 글자(사무실 화면: 「1-2」, 자리 없는 사진은 빈 칸). 없으면 핀 번호 */
  label?: string;
  /** 도면에 자리가 없는 기록 — 핀 평면도에 그리지 않고 가로·세로 위치도 비운다 */
  unplaced?: boolean;
}
export const rowNumber = (r: ReportRow): string => r.label ?? String(r.pin.number);

export interface ReportSheet {
  sheet: Sheet;
  rows: ReportRow[];
  /** 핀 평면도 그림 경로: 평면도/1층_핀평면도.png */
  planPath: string;
}

export function buildReport(data: ProjectData): ReportSheet[] {
  const photosByPin = groupBy(data.photos, (p) => p.pinId);
  const audiosByPin = groupBy(data.audios, (a) => a.pinId);
  const sheets = [...data.sheets].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);

  const result: ReportSheet[] = [];
  const pathSlots: { set(path: string): void; path: string }[] = [];
  for (const sheet of sheets) {
    const floor = cleanForFileName(sheet.name, 12) || '도면';
    const rows: ReportRow[] = [];
    const pins = data.pins.filter((p) => p.sheetId === sheet.id).sort((a, b) => Number(isUnplaced(a)) - Number(isUnplaced(b)) || a.number - b.number);
    for (const pin of pins) {
      // 「층 사진」(도면에 자리가 없는 사진): 번호 없이 맨 뒤에, 파일 이름은 사무실 화면과 같은 「8층_001.jpg」
      const loose = isUnplaced(pin);
      const photos = (photosByPin.get(pin.id) ?? [])
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((photo, i): ReportPhoto => {
          const ext = extFromMime(photo.mime, photo.origName);
          const fileName = loose ? `${floor}_${padNumber(i + 1, 3)}.${ext}` : photoFileName(sheet.name, pin.number, fileLocation(pin), i + 1, ext);
          return { photo, fileName, path: `사진/${floor}/${fileName}` };
        });
      const audios = (audiosByPin.get(pin.id) ?? [])
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((audio, i): ReportAudio => {
          const ext = extFromMime(audio.mime);
          const fileName = loose ? `${floor}_녹음${i + 1}.${ext}` : audioFileName(sheet.name, pin.number, fileLocation(pin), i + 1, ext);
          return { audio, fileName, path: `녹음/${floor}/${fileName}` };
        });
      for (const item of [...photos, ...audios]) {
        pathSlots.push({
          get path() {
            return item.path;
          },
          set(path: string) {
            item.path = path;
            item.fileName = path.slice(path.lastIndexOf('/') + 1);
          },
        });
      }
      if (loose && !photos.length && !audios.length) continue;
      rows.push(loose ? { sheet, pin, photos, audios, label: '', unplaced: true } : { sheet, pin, photos, audios });
    }
    const rs: ReportSheet = { sheet, rows, planPath: `평면도/${floor}_핀평면도.png` };
    pathSlots.push({
      get path() {
        return rs.planPath;
      },
      set(path: string) {
        rs.planPath = path;
      },
    });
    result.push(rs);
  }
  // 층 이름이 같거나 위치 이름이 겹쳐도 파일 이름이 겹치지 않게
  const unique = makeUniquePaths(pathSlots.map((s) => s.path));
  unique.forEach((p, i) => {
    if (p !== pathSlots[i].path) pathSlots[i].set(p);
  });
  return result;
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(it);
  }
  return m;
}

export const TABLE_HEADERS = ['층', '번호', '위치', '부위', '메모', '위치 낱말', '확인 방법', '사유', '잰 값', '사진 수', '사진 파일 이름', '녹음 파일 이름', '가로 위치(%)', '세로 위치(%)', '기록 시각'];

function rowValues(r: ReportRow): string[] {
  return [
    r.sheet.name,
    // 엑셀이 「1-2」를 1월 2일로 바꾸지 않게 글자를 붙인다
    rowNumber(r).includes('-') ? `핀 ${rowNumber(r)}` : rowNumber(r),
    r.pin.location,
    partsText(r.pin.parts),
    r.pin.memo,
    r.pin.place ?? '',
    methodLabel(r.pin.method),
    r.pin.method && r.pin.method !== 'direct' ? r.pin.reason ?? '' : '',
    filledMeasures(r.pin).map(formatMeasure).join(', '),
    String(r.photos.length),
    r.photos.map((p) => p.fileName).join('\n'),
    r.audios.map((a) => a.fileName).join('\n'),
    isNoPlan(r.sheet) || r.unplaced ? '' : (r.pin.x * 100).toFixed(1),
    isNoPlan(r.sheet) || r.unplaced ? '' : (r.pin.y * 100).toFixed(1),
    formatDateTime(r.pin.createdAt),
  ];
}

function csvCell(v: string): string {
  // "-누수 흔적", "=1+1" 처럼 = + - @ 로 시작하면 엑셀이 수식으로 읽는다 → 앞에 빈칸 하나(글자로 읽게)
  const safe = /^[=+\-@\t\r]/.test(v) ? ` ${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 엑셀에서 한글이 깨지지 않게 BOM을 붙인 CSV */
export function buildCsv(sheets: ReportSheet[]): Blob {
  return csvBlob([TABLE_HEADERS, ...sheets.flatMap((s) => s.rows.map(rowValues))]);
}
export function csvBlob(rows: string[][]): Blob {
  const lines = rows.map((r) => r.map(csvCell).join(','));
  return new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const COPY_HEADERS = ['층', '번호', '위치', '내용', '사진 파일 이름'];

/** 「표 복사」용: 한글·엑셀에 붙여넣을 HTML 표와 탭 구분 글자 */
export function buildCopyTable(sheets: ReportSheet[], onlySheetId?: string): { html: string; text: string } {
  const rows = sheets.filter((s) => !onlySheetId || s.sheet.id === onlySheetId).flatMap((s) => s.rows);
  const cell = 'border:1px solid #000;padding:4px 6px;vertical-align:top';
  const head = COPY_HEADERS.map((h) => `<th style="${cell};background:#e8e8e8">${esc(h)}</th>`).join('');
  const body = rows
    .map((r) => {
      const vals = [r.sheet.name, rowNumber(r), locationLabel(r.pin) || (r.unplaced ? '층 사진' : ''), recordText(r.pin), r.photos.map((p) => p.fileName).join('\n')];
      return `<tr>${vals.map((v) => `<td style="${cell}">${esc(v).replace(/\n/g, '<br>')}</td>`).join('')}</tr>`;
    })
    .join('');
  const html = `<table style="border-collapse:collapse;font-family:'맑은 고딕',sans-serif;font-size:10pt"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  const tsvCell = (v: string) => v.replace(/[\t\r\n]+/g, ' ');
  const text = [COPY_HEADERS.join('\t'), ...rows.map((r) => [r.sheet.name, rowNumber(r), locationLabel(r.pin) || (r.unplaced ? '층 사진' : ''), recordText(r.pin), r.photos.map((p) => p.fileName).join(', ')].map(tsvCell).join('\t'))].join('\n');
  return { html, text };
}
