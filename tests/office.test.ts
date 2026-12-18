/** 2026-12-11 사무실 화면: 서류·사진 올리기 · 지난번 지적 · 받을 서류 — 순수 함수와 「PC로 보낼 파일」 형식 3 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '../src/lib/db';
import { defaultPages, docFileName, docPageName, findSameDoc, pickedKind, titleFromName, toDocInput } from '../src/lib/docs';
import { exportProjectPackage, importProjectPackage, PACKAGE_VERSION } from '../src/lib/pkg';
import { parsePriorLines, todayYmd } from '../src/lib/prior';
import { docCaption, groupBySeumteo, seumteoFileName } from '../src/lib/seumteo';
import { readZip, buildStoredZip } from '../src/lib/zip';
import {
  DEFAULT_CHECK,
  SEUMTEO_ITEMS,
  computeView,
  isId,
  mergePin,
  parseCheckItems,
  parseDocInput,
  parsePinPrior,
  sanitizePrior,
  tagOf,
  visibleTags,
  type ServerState,
  type ViewDoc,
  type WirePin,
} from '../src/shared/sync-model';

const tag = (code: string) => tagOf(SEUMTEO_ITEMS.find((i) => i.code === code)!);
const SHA = 'a'.repeat(64);

describe('지난번 지적 붙여 넣기', () => {
  it('줄마다 세움터 항목 번호를 찾아 나누고, 글머리·번호는 떼며, 없는 번호는 글로 남긴다', () => {
    const r = parsePriorLines(
      ['- 3.2.2 정화조 청소 기록 없음', '', '② 3.2.9, 3.2.1 승강기·저수조 확인 필요', '1. 옥상 방수층 들뜸', '9.9.9 이상한 번호', '3.2.2'].join('\r\n'),
    );
    expect(r).toEqual([
      { tags: [tag('3.2.2')], text: '정화조 청소 기록 없음' },
      { tags: [tag('3.2.9'), tag('3.2.1')], text: '승강기·저수조 확인 필요' },
      { tags: [], text: '옥상 방수층 들뜸' },
      { tags: [], text: '9.9.9 이상한 번호' },
      { tags: [tag('3.2.2')], text: '' },
    ]);
  });
  it('글에 남은 항목 이름은 빼고, 이름이 아닌 글은 그대로', () => {
    const r = parsePriorLines(
      [
        '- 3.1.1 대지의 조경 / 3.1.8 대지 안의 공지: 서측 화단 훼손',
        '3.2.6 피뢰성능: 피뢰침 녹 / 3.2.7 방송수신: 안테나 녹',
        '3.4.3 지반침하 / 3.4.5 구조부재: 바닥 균열',
        '3.2.2 배수성능 - 배수로 막힘 / 맨홀 녹',
        '3.2.2 배수성능',
        '기능유지: 저수조 덮개',
      ].join('\n'),
    );
    expect(r.map((x) => x.text)).toEqual(['서측 화단 훼손', '피뢰침 녹 / 안테나 녹', '바닥 균열', '배수로 막힘 / 맨홀 녹', '배수성능', '기능유지: 저수조 덮개']);
    expect(r[0].tags).toEqual([tag('3.1.1'), tag('3.1.8')]);
  });
  it('한 줄 200자·항목 5개까지', () => {
    const codes = SEUMTEO_ITEMS.slice(0, 7).map((i) => i.code).join(' ');
    const [l] = parsePriorLines(`${codes} ${'가'.repeat(300)}`);
    expect(l.tags).toHaveLength(5);
    expect(l.text).toHaveLength(200);
  });
  it('오늘 날짜는 YYYY-MM-DD', () => {
    expect(todayYmd(new Date(2026, 11, 1))).toBe('2026-12-01');
  });
});

describe('서류·사진 올리기 도우미', () => {
  it('PDF·JPG·PNG 만 받는다(이름만 있는 파일도), HEIC·WEBP 는 안 받음', () => {
    expect(pickedKind({ type: 'application/pdf', name: 'a' })).toEqual({ kind: 'pdf', mime: 'application/pdf' });
    expect(pickedKind({ type: '', name: '영수증.PDF' })).toEqual({ kind: 'pdf', mime: 'application/pdf' });
    expect(pickedKind({ type: 'application/octet-stream', name: 'x.jpeg' })).toEqual({ kind: 'image', mime: 'image/jpeg' });
    expect(pickedKind({ type: 'image/png', name: 'x' })).toEqual({ kind: 'image', mime: 'image/png' });
    expect(pickedKind({ type: 'image/heic', name: 'x.heic' })).toBeNull();
    expect(pickedKind({ type: 'image/webp', name: 'x.webp' })).toBeNull();
    expect(pickedKind({ type: 'text/plain', name: 'x.pdf' })).toBeNull();
  });
  it('제목·받을 이름', () => {
    expect(titleFromName('승강기_정기검사_합격증.pdf')).toBe('승강기 정기검사 합격증');
    expect(titleFromName('.pdf')).toBe('자료');
    expect(docPageName('정화조: 청소/영수증', 2, 'jpg')).toBe('정화조 청소영수증 2쪽.jpg');
    expect(docFileName('영수증')).toBe('영수증.pdf');
    expect(docFileName('a<b>.PDF')).toBe('ab.PDF');
    expect(defaultPages(3)).toEqual([1, 2, 3]);
    expect(defaultPages(45)).toHaveLength(30);
  });
  it('세움터 설명: 서류는 제목만, 소유자 제공은 「제목 현황」 + 꼬리말', () => {
    expect(docCaption({ title: '정화조 청소 영수증', method: 'document' })).toBe('정화조 청소 영수증');
    expect(docCaption({ title: '  ', method: 'document' })).toBe('자료');
    expect(docCaption({ title: '저수조 청소 사진', method: 'owner' })).toBe('저수조 청소 사진 현황(건축물소유자제공자료)');
    expect(seumteoFileName('3.2.2', docCaption({ title: '정화조 청소 영수증', method: 'document' }), 1, 'jpg')).toBe('3.2.2 정화조 청소 영수증 -1.jpg');
  });
  it('같은 파일 찾기: PDF 는 원본 해시, 그림은 한 쪽짜리 쪽 해시', () => {
    const docs = [
      { id: 'd1', title: 'PDF', file: { sha256: 'p1' }, pages: [{ sha256: 'x' }, { sha256: 'y' }] },
      { id: 'd2', title: '사진', pages: [{ sha256: 'i1' }] },
    ] as unknown as ViewDoc[];
    expect(findSameDoc('p1', 'pdf', docs)?.id).toBe('d1');
    expect(findSameDoc('i1', 'image', docs)?.id).toBe('d2');
    expect(findSameDoc('x', 'image', docs)).toBeUndefined();
    expect(findSameDoc('i1', 'pdf', docs)).toBeUndefined();
  });
  it('보낼 모양(toDocInput)은 서버 검사를 통과한다', () => {
    const blob = (n: number) => new Blob([new Uint8Array(n)]);
    const input = toDocInput({
      id: 'doc-0001-aaaa',
      title: '영수증',
      method: 'document',
      file: { blob: blob(10), name: '영수증.pdf', mime: 'application/pdf', sha256: SHA },
      pages: [{ id: 'page-0001-aaaa', blob: blob(5), mime: 'image/jpeg', width: 10, height: 14, sha256: SHA, thumb: { blob: blob(2), sha256: SHA } }],
    });
    expect(parseDocInput(input)).toEqual(input);
  });
});

describe('공용 검사·합치기', () => {
  it('자료 검사: 쪽 id 겹침·쪽 수·형식', () => {
    const page = (id: string) => ({ id, mime: 'image/jpeg', size: 5, sha256: SHA, width: 1, height: 1 });
    const ok = { id: 'doc-0001-aaaa', title: '', method: 'owner', pages: [page('page-0001-aaaa')] };
    expect(parseDocInput(ok).title).toBe('자료');
    expect(() => parseDocInput({ ...ok, pages: [page('page-0001-aaaa'), page('page-0001-aaaa')] })).toThrow('doc.page');
    expect(() => parseDocInput({ ...ok, pages: [page('doc-0001-aaaa')] })).toThrow('doc.page');
    expect(() => parseDocInput({ ...ok, pages: Array.from({ length: 31 }, (_, i) => page(`page-${String(i).padStart(6, '0')}`)) })).toThrow('doc.pages');
    expect(() => parseDocInput({ ...ok, pages: [{ ...page('page-0001-aaaa'), mime: 'image/heic' }] })).toThrow('doc.page');
    expect(() => parseDocInput({ ...ok, file: { name: 'a.pdf', mime: 'application/pdf', size: 60 * 1024 * 1024, sha256: SHA } })).toThrow('doc.file.size');
    expect(() => parseDocInput({ ...ok, method: 'direct' })).toThrow('doc.method');
  });
  it('기록의 지난번 지적 칸 검사', () => {
    expect(parsePinPrior({ id: 'prior-0001-aa', tags: [tag('3.2.2')], text: 'a' })).toEqual({ prior: { id: 'prior-0001-aa', tags: [tag('3.2.2')], text: 'a' }, cut: false });
    expect(parsePinPrior({ id: 'prior-0001-aa', tags: ['엉터리'], text: 'a' })?.cut).toBe(true);
    expect(parsePinPrior({ id: 'x', tags: [], text: '' })).toBeNull();
    expect(parsePinPrior('나쁨')).toBeNull();
  });
  it('휴대폰은 받은 목록을 너그럽게 받는다(예전 앱도 모양만 보고)', () => {
    expect(sanitizePrior(null)).toBeNull();
    expect(sanitizePrior({ items: [] })).toBeNull();
    expect(sanitizePrior({ items: [{ id: 'prior-0001-aa', tags: ['3.9.9 새 항목'], text: ' a ' }, { id: 'bad' }], at: 3 })).toEqual({ items: [{ id: 'prior-0001-aa', tags: ['3.9.9 새 항목'], text: 'a' }], at: 3 });
  });
  it('받을 서류: 처음 목록 10개(id 가 정해져 있음), 이름 없는 줄은 뺀다', () => {
    expect(DEFAULT_CHECK.map((x) => x.name)).toEqual(['승강기 검사', '전기 정기검사', '도시가스', '보일러 등 검사대상기기', '소방 자체점검', '정화조 청소', '저수조 청소', '건축물대장', '구조안전확인서', '구조계산서']);
    expect(DEFAULT_CHECK.every((x) => isId(x.id))).toBe(true);
    expect(parseCheckItems([{ id: 'check-aaaa0001', name: ' ', got: true, date: '' }])).toEqual([]);
  });
  it('기록 합치기: 지난번 지적은 한쪽에만 있어도 남는다(같은 시각·순서 무관), 시각이 늦은 쪽의 다른 칸은 그대로 이긴다', () => {
    const base: WirePin = { id: 'pin-0001-aaaa', sheetId: 's', number: 1, x: 0, y: 0, location: 'a', memo: '', createdAt: 1, updatedAt: 10 };
    const prior = { id: 'prior-0001-aa', tags: [tag('3.2.2')], text: 't' };
    const withP = { ...base, prior };
    expect(mergePin(withP, base).prior).toEqual(prior);
    expect(mergePin(base, withP).prior).toEqual(prior);
    const newer = { ...base, memo: '나중', updatedAt: 20 };
    expect(mergePin(withP, newer)).toEqual({ ...newer, prior });
  });
  it('보기 계산: 기록에서 따라온 항목 + 붙인 항목 − 뺀 항목, 자료 쪽은 현장 사진 수에 안 듦', () => {
    expect(visibleTags([tag('3.2.9')], [tag('3.2.2')], [])).toEqual([tag('3.2.2'), tag('3.2.9')]);
    expect(visibleTags([], [tag('3.2.2')], [tag('3.2.2')])).toEqual([]);
    const s: ServerState = {
      sheets: [],
      pins: [{ id: 'pin-0001-aaaa', sheetId: 's1', number: 1, x: 0, y: 0, location: '', memo: '', prior: { id: 'prior-0001-aa', tags: [tag('3.2.2')], text: '' }, createdAt: 1, updatedAt: 1 }],
      photos: [{ id: 'photo-0001-aa', pinId: 'pin-0001-aaaa', mime: 'image/jpeg', origName: '', size: 1, takenAt: 1, createdAt: 1, updatedAt: 1 }],
      audios: [],
      tombs: [],
      files: [{ kind: 'page', id: 'page-0001-aaaa', ok: [`${SHA}:5`], dec: [] }],
      tags: [{ photoId: 'page-0001-aaaa', tags: [tag('3.2.9')] }],
      docs: [{ id: 'doc-0001-aaaa', title: '합격증', method: 'document', pages: [{ id: 'page-0001-aaaa', mime: 'image/jpeg', size: 5, sha256: SHA, width: 1, height: 1 }], createdAt: 5, updatedAt: 5 }],
    };
    const v = computeView(s);
    expect(v.photos[0].tags).toEqual([tag('3.2.2')]);
    expect(v.docs![0].pages[0]).toMatchObject({ uploaded: true, tags: [tag('3.2.9')] });
    expect(v.counts.photos).toBe(1);
    // 세움터 순서: 현장 사진이 먼저, 자료 쪽은 뒤
    const g = groupBySeumteo([...v.photos.map((p) => ({ k: 'photo', tags: p.tags })), ...v.docs![0].pages.map((p) => ({ k: 'page', tags: p.tags }))]);
    expect(g.map((x) => [x.item.code, x.photos.map((p) => p.k)])).toEqual([
      ['3.2.2', ['photo']],
      ['3.2.9', ['page']],
    ]);
  });
});

describe('「PC로 보낼 파일」 형식 3 — 지난번 지적', () => {
  type G = { indexedDB: IDBFactory };
  beforeEach(() => {
    db.resetDbConnection();
    (globalThis as unknown as G).indexedDB = new IDBFactory();
  });

  async function seedPin(prior?: { id: string; tags: string[]; text: string }) {
    const p = await db.createProject('한빛빌딩', '2026-12-11');
    const t0 = Date.now() - 100000;
    await db.putSheet({ id: 'sheet-0001-aaaa', projectId: p.id, name: '1층', order: 0, blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), mime: 'image/png', width: 10, height: 10, createdAt: t0, updatedAt: t0 });
    await db.putPin({ id: 'pin-0001-aaaa', projectId: p.id, sheetId: 'sheet-0001-aaaa', number: 1, x: 0.2, y: 0.3, location: '지하', memo: '', ...(prior ? { prior } : {}), createdAt: t0, updatedAt: t0 });
    return p;
  }

  it('지난번 지적을 쓴 파일은 형식 3, 안 쓴 파일은 낮은 형식 그대로. 가져오면 지난번 지적이 남는다', async () => {
    expect(PACKAGE_VERSION).toBe(4);
    const prior = { id: 'prior-0001-aa', tags: [tag('3.2.2')], text: '정화조 청소 기록 없음' };
    const p = await seedPin(prior);
    const { blob } = await exportProjectPackage(p.id);
    const m = JSON.parse(await (await (await readZip(blob)).get('inspection.json')!.blob()).text());
    expect(m.version).toBe(3);
    db.resetDbConnection();
    (globalThis as unknown as G).indexedDB = new IDBFactory();
    await importProjectPackage(blob);
    const d = (await db.loadProjectData(p.id))!;
    expect(d.pins[0].prior).toEqual(prior);

    const q = await seedPin();
    const m2 = JSON.parse(await (await (await readZip((await exportProjectPackage(q.id)).blob)).get('inspection.json')!.blob()).text());
    expect(m2.version).toBe(1);
  });

  it('지난번 지적 칸이 없는 예전 파일을 가져와도(더 늦게 고쳤어도) 이 기기의 지난번 지적은 남는다', async () => {
    const prior = { id: 'prior-0001-aa', tags: [tag('3.2.2')], text: '정화조' };
    const p = await seedPin(prior);
    const entries = await readZip((await exportProjectPackage(p.id)).blob);
    const m = JSON.parse(await (await entries.get('inspection.json')!.blob()).text());
    m.version = 2;
    delete m.pins[0].prior;
    m.pins[0].memo = '옛 앱에서 고침';
    m.pins[0].updatedAt += 5000;
    m.project.updatedAt += 5000;
    const files = await Promise.all([...entries.values()].map(async (e) => ({ path: e.path, data: e.path === 'inspection.json' ? new Blob([JSON.stringify(m)]) : await e.blob() })));
    await importProjectPackage(await buildStoredZip(files));
    const d = (await db.loadProjectData(p.id))!;
    expect(d.pins[0].memo).toBe('옛 앱에서 고침');
    expect(d.pins[0].prior).toEqual(prior);
  });
});
