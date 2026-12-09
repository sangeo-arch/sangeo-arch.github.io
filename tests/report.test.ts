import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { buildCopyTable, buildCsv, buildReport } from '../src/lib/report';
import { buildDocx } from '../src/lib/docx';
import type { ProjectData } from '../src/lib/types';

const blob = (t = 'image/jpeg') => new Blob([new Uint8Array([1])], { type: t });
const data: ProjectData = {
  project: { id: 'p', name: '한빛빌딩', date: '2026-12-02', createdAt: 1, updatedAt: 1 },
  sheets: [
    { id: 's2', projectId: 'p', name: '2층', order: 1, blob: blob('image/png'), mime: 'image/png', width: 10, height: 10, createdAt: 1, updatedAt: 1 },
    { id: 's1', projectId: 'p', name: '1층', order: 0, blob: blob('image/png'), mime: 'image/png', width: 10, height: 10, createdAt: 1, updatedAt: 1 },
  ],
  pins: [
    { id: 'a', projectId: 'p', sheetId: 's1', number: 2, x: 0.1, y: 0.2, location: '남자 화장실', memo: '천장 "얼룩", 누수', createdAt: 1, updatedAt: 1 },
    { id: 'b', projectId: 'p', sheetId: 's1', number: 1, x: 0.3, y: 0.4, location: '남자 화장실', memo: '', createdAt: 1, updatedAt: 1 },
    { id: 'c', projectId: 'p', sheetId: 's2', number: 1, x: 0.5, y: 0.5, location: '', memo: '메모<b>', createdAt: 1, updatedAt: 1 },
  ],
  photos: [
    { id: 'ph2', projectId: 'p', pinId: 'a', blob: blob(), thumb: blob(), mime: 'image/jpeg', origName: 'x.jpg', size: 1, takenAt: 1, createdAt: 20 },
    { id: 'ph1', projectId: 'p', pinId: 'a', blob: blob(), thumb: blob(), mime: 'image/jpeg', origName: 'x.jpg', size: 1, takenAt: 1, createdAt: 10 },
  ],
  audios: [{ id: 'au', projectId: 'p', pinId: 'c', blob: blob('audio/mp4'), mime: 'audio/mp4', durationMs: 1, createdAt: 1 }],
};

describe('보고서 자료', () => {
  it('층 순서·핀 번호 순서·사진 이름', () => {
    const r = buildReport(data);
    expect(r.map((s) => s.sheet.name)).toEqual(['1층', '2층']);
    expect(r[0].rows.map((x) => x.pin.number)).toEqual([1, 2]);
    expect(r[0].rows[1].photos.map((p) => [p.photo.id, p.fileName, p.path])).toEqual([
      ['ph1', '1층_02_남자화장실_1.jpg', '사진/1층/1층_02_남자화장실_1.jpg'],
      ['ph2', '1층_02_남자화장실_2.jpg', '사진/1층/1층_02_남자화장실_2.jpg'],
    ]);
    expect(r[1].rows[0].audios[0].path).toBe('녹음/2층/2층_01_녹음1.m4a');
    expect(r[0].planPath).toBe('평면도/1층_핀평면도.png');
  });

  it('같은 이름의 층이 둘이어도 파일 이름이 겹치지 않는다', () => {
    const twin: ProjectData = { ...data, sheets: data.sheets.map((s) => ({ ...s, name: '1층' })) };
    const r = buildReport(twin);
    expect(r[0].planPath).not.toBe(r[1].planPath);
  });

  it('CSV: BOM, 따옴표·쉼표·줄바꿈 처리', async () => {
    const csv = buildCsv(buildReport(data));
    const bytes = new Uint8Array(await csv.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text).toContain('"천장 ""얼룩"", 누수"');
    expect(text.split('\r\n')[0]).toBe('﻿층,번호,위치,부위,메모,위치 낱말,확인 방법,사유,잰 값,사진 수,사진 파일 이름,녹음 파일 이름,가로 위치(%),세로 위치(%),기록 시각');
  });

  it('표 복사: HTML은 꺾쇠를 막고 탭 구분 글자도 만든다', () => {
    const { html, text } = buildCopyTable(buildReport(data));
    expect(html).toContain('메모&lt;b&gt;');
    expect(text.split('\n')[0]).toBe('층\t번호\t위치\t내용\t사진 파일 이름');
  });

  it('docx: 필요한 부품과 그림 연결이 맞다', () => {
    const img = { data: new Uint8Array([0xff, 0xd8, 0xff]), ext: 'jpeg' as const, widthPx: 400, heightPx: 300 };
    const bytes = buildDocx({
      title: '한빛빌딩 정기 점검 기록',
      subtitle: '점검일 2026.12.02',
      sections: [
        { title: '1층', plan: { ...img, ext: 'png' }, rows: [{ number: '1', location: '계단 & 복도', memo: '줄1\n줄2', fileNames: ['1층_01_계단_1.jpg'], images: [img, img] }] },
        { title: '2층', rows: [] },
      ],
    });
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels', 'word/media/image1.png', 'word/media/image2.jpg', 'word/media/image3.jpg']),
    );
    const doc = strFromU8(files['word/document.xml']);
    expect(doc).toContain('계단 &amp; 복도');
    expect(doc).toContain('이 층에는 핀이 없습니다.');
    const rels = strFromU8(files['word/_rels/document.xml.rels']);
    for (const id of doc.match(/r:embed="([^"]+)"/g)!.map((m) => m.slice(9, -1))) expect(rels).toContain(`Id="${id}"`);
  });
});
