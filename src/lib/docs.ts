/**
 * 사무실 화면 ① 서류·사진 올리기(2026-12-11, docs/설계-서류·지난지적·확인표.md §3).
 * - PDF: 고른 쪽만 JPG(긴 변 2,000px) + 작은 그림. 원본 PDF 도 같이 둔다(50MB 넘으면 원본은 빼고 쪽만)
 * - JPG·PNG: 원본 그대로 한 쪽(다시 압축하지 않음) + 작은 그림
 * - 올리기: 파일 알리기 → 모두 올리기 → 자료 만들기(서버 PATCH /docs 두 단계). 끊기면 같은 id 로 다시 보내면 이어서 된다
 * 서류는 사무실 화면에만 — 휴대폰 현장 앱·「PC로 보낼 파일」에는 넣지 않는다.
 */
import { newId } from './db';
import { imageSize, makeThumb, pdfPagesAt } from './images';
import { api, putFile } from './sync/api';
import { sha256Hex } from './sync/files';
import { NetError, StatusError } from './sync/http';
import { DOC_PAGES_MAX, DOC_TITLE_MAX, MAX_BYTES, cleanLine, type DocInput, type DocMethod, type FileKind, type ViewDoc } from '../shared/sync-model';

export type PickedKind = 'pdf' | 'image';

/** 고른 파일이 PDF·JPG·PNG 인지(HEIC·WEBP 등은 null — 세움터·한글에서 못 여는 경우가 있어 받지 않음) */
export function pickedKind(f: { type: string; name: string }): { kind: PickedKind; mime: string } | null {
  const t = (f.type || '').toLowerCase();
  const byName = !t || t === 'application/octet-stream';
  if (t === 'application/pdf' || (byName && /\.pdf$/i.test(f.name))) return { kind: 'pdf', mime: 'application/pdf' };
  if (t === 'image/jpeg' || t === 'image/jpg' || (byName && /\.jpe?g$/i.test(f.name))) return { kind: 'image', mime: 'image/jpeg' };
  if (t === 'image/png' || (byName && /\.png$/i.test(f.name))) return { kind: 'image', mime: 'image/png' };
  return null;
}

/** 파일 이름에서 제목: 확장자를 떼고 밑줄은 빈칸으로 */
export function titleFromName(name: string): string {
  return cleanLine(name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/_/g, ' '), DOC_TITLE_MAX) || '자료';
}

/** 처음 고를 쪽: 앞에서부터 30쪽까지 */
export const defaultPages = (total: number): number[] => Array.from({ length: Math.min(total, DOC_PAGES_MAX) }, (_, i) => i + 1);

export interface PreparedPage {
  id: string;
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  sha256: string;
  thumb?: { blob: Blob; sha256: string };
}
export interface PreparedDoc {
  id: string;
  title: string;
  method: DocMethod;
  file?: { blob: Blob; name: string; mime: string; sha256: string };
  pages: PreparedPage[];
}

async function preparePage(blob: Blob, mime: string, width: number, height: number): Promise<PreparedPage> {
  const sha256 = await sha256Hex(blob);
  const page: PreparedPage = { id: newId(), blob, mime, width, height, sha256 };
  try {
    const t = await makeThumb(blob);
    if (t.size <= MAX_BYTES.thumb) page.thumb = { blob: t, sha256: await sha256Hex(t) };
  } catch {
    // 작은 그림을 못 만들면 쪽 그림을 그대로 보여 준다
  }
  return page;
}

/**
 * 올릴 자료 만들기. PDF 는 pages(1부터) 쪽만 그림으로 바꾼다.
 * 원본 PDF 가 50MB 를 넘으면 원본은 빼고 쪽만(withFile=false 로 알려 줌).
 */
export async function prepareDoc(
  file: File,
  opts: { title: string; method: DocMethod; pages?: number[] },
  onProgress?: (done: number, total: number) => void,
): Promise<PreparedDoc> {
  const k = pickedKind(file);
  if (!k) throw new Error('PDF나 사진(JPG·PNG) 파일만 올릴 수 있어요.');
  const doc: PreparedDoc = { id: newId(), title: cleanLine(opts.title, DOC_TITLE_MAX) || '자료', method: opts.method, pages: [] };
  if (k.kind === 'image') {
    if (file.size > MAX_BYTES.page) throw new Error(`「${file.name}」 파일이 너무 커요(30MB까지).`);
    const { width, height } = await imageSize(file).catch(() => {
      throw new Error(`「${file.name}」 그림을 열 수 없어요. 다른 파일로 해 주세요.`);
    });
    doc.pages.push(await preparePage(file, k.mime, width, height));
    onProgress?.(1, 1);
    return doc;
  }
  const want = (opts.pages ?? []).slice(0, DOC_PAGES_MAX);
  if (!want.length) throw new Error(`「${opts.title}」에서 올릴 쪽을 하나 이상 골라 주세요.`);
  const rendered = await pdfPagesAt(file, want, onProgress);
  for (const r of rendered) doc.pages.push(await preparePage(r.blob, 'image/jpeg', r.width, r.height));
  if (file.size <= MAX_BYTES.doc) doc.file = { blob: file, name: file.name || '자료.pdf', mime: k.mime, sha256: await sha256Hex(file) };
  return doc;
}

export function toDocInput(d: PreparedDoc): DocInput {
  return {
    id: d.id,
    title: d.title,
    method: d.method,
    ...(d.file ? { file: { name: d.file.name, mime: d.file.mime, size: d.file.blob.size, sha256: d.file.sha256 } } : {}),
    pages: d.pages.map((p) => ({
      id: p.id,
      mime: p.mime,
      size: p.blob.size,
      sha256: p.sha256,
      width: p.width,
      height: p.height,
      ...(p.thumb ? { thumb: { size: p.thumb.blob.size, sha256: p.thumb.sha256 } } : {}),
    })),
  };
}

/** 사람이 읽을 오류 글 */
export function uploadErrorText(e: unknown): string {
  if (e instanceof NetError) return '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 「다시 올리기」를 눌러 주세요.';
  if (e instanceof StatusError) {
    if (e.status === 409 && e.code === 'too-many') return '이 점검에 올린 자료가 너무 많아요(자료 100개·쪽 합계 300쪽까지). 안 쓰는 자료를 「이 자료 지우기」로 지운 뒤 다시 해 주세요.';
    if (e.status === 409 && e.code === 'too-many-loose') return '올리다 멈춘 자료가 너무 많아요. 하루 지나면 다시 올릴 수 있어요.';
    if (e.status === 409 && e.code === 'too-many-all') return '이 점검에는 자료를 더 올릴 수 없어요(휴지통에 있는 자료까지 세어 자료 200개·쪽 600쪽까지). 사무소에 알려 주세요.';
    if (e.status === 413) return '파일이 너무 커요. 쪽을 줄여 다시 해 주세요.';
    if (e.status === 404) return '이 점검을 찾지 못했어요. 점검 목록의 「휴지통」에 있으면 되살린 뒤 올려 주세요.';
  }
  if (e instanceof Error && /[가-힣]/.test(e.message)) return e.message;
  return '올리지 못했어요. 「다시 올리기」를 눌러 주세요.';
}

/**
 * 작은 동시 실행(한 번에 n 개). 하나가 실패하면 새 일은 시작하지 않고, **돌던 일이 모두 끝난 뒤에** 그 오류를 던진다
 * (먼저 던지면 남은 일이 끝나며 「올리는 중」 진행을 다시 띄워 화면이 멈춘 것처럼 됨 — 2026-12-11 2차 검토)
 */
async function pool(n: number, tasks: (() => Promise<void>)[]): Promise<void> {
  let i = 0;
  let failure: { e: unknown } | null = null;
  const run = async () => {
    while (!failure && i < tasks.length) {
      try {
        await tasks[i++]();
      } catch (e) {
        failure ??= { e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, run));
  if (failure) throw (failure as { e: unknown }).e;
}

/** 서버에 올린다(알리기 → 파일 → 만들기). 같은 자료로 다시 부르면 이미 올라간 파일은 건너뛴다 */
export async function uploadDoc(pid: string, d: PreparedDoc, onFile?: (done: number, total: number) => void): Promise<void> {
  const input = toDocInput(d);
  await api.doc(pid, input, true);
  const files: { kind: FileKind; id: string; blob: Blob; mime: string; sha256: string }[] = [];
  if (d.file) files.push({ kind: 'doc', id: d.id, blob: d.file.blob, mime: d.file.mime, sha256: d.file.sha256 });
  for (const p of d.pages) {
    files.push({ kind: 'page', id: p.id, blob: p.blob, mime: p.mime, sha256: p.sha256 });
    if (p.thumb) files.push({ kind: 'thumb', id: p.id, blob: p.thumb.blob, mime: 'image/jpeg', sha256: p.thumb.sha256 });
  }
  let n = 0;
  onFile?.(0, files.length);
  await pool(
    3,
    files.map((f) => async () => {
      const t = await api.uploadUrl(pid, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.blob.size, mime: f.mime });
      if (!t.done) {
        await putFile(t.url!, t.headers ?? {}, f.blob);
        await api.done(pid, { kind: f.kind, id: f.id, sha256: f.sha256, size: f.blob.size });
      }
      onFile?.(++n, files.length);
    }),
  );
  await api.doc(pid, input);
}

/** 이미 올린 같은 파일(원본 PDF 해시, 그림이면 쪽 해시가 같은 것) — 휴지통에 있는 것도 */
export function findSameDoc(sha256: string, kind: PickedKind, docs: readonly ViewDoc[]): ViewDoc | undefined {
  return docs.find((d) => (kind === 'pdf' ? d.file?.sha256 === sha256 : d.pages.length === 1 && d.pages[0].sha256 === sha256));
}

// 윈도우 파일 이름에 못 쓰는 글자
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
/** 크게 볼 때·받을 때 쪽 이름: 「정화조 청소 영수증 1쪽.jpg」 */
export function docPageName(title: string, n: number, ext: string): string {
  const body = Array.from(title.normalize('NFC').replace(FORBIDDEN, '').replace(/\s+/g, ' ').trim() || '자료')
    .slice(0, 80)
    .join('')
    .replace(/[. ]+$/, '');
  return `${body} ${n}쪽.${ext}`;
}
/** 원본 PDF 받을 이름(끝이 .pdf 가 아니면 붙임) */
export function docFileName(name: string): string {
  const clean = name.normalize('NFC').replace(FORBIDDEN, '').trim() || '자료.pdf';
  return /\.pdf$/i.test(clean) ? clean : `${clean}.pdf`;
}
