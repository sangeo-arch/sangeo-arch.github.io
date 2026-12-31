/** 찍거나 고른 사진을 이 기기에 저장한다 — 기록 창·카메라·층 화면이 같이 쓴다. */
import { addPhotoTo, newId, updatePhoto, type PhotoTarget } from './db';
import { readExifTakenAt } from './exif';
import { makeThumb } from './images';

/** 저장하지 못한 사진 — 번호와 갈 곳을 같이 들고 있어 다시 저장해도 두 장이 되지 않는다 */
export interface UnsavedPhoto {
  file: File;
  id: string;
  to: PhotoTarget;
}

export interface SavePhotosResult {
  saved: number;
  unsaved: UnsavedPhoto[];
  /** 마지막으로 난 저장 오류(화면 글용) */
  error?: unknown;
}

const isImage = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name);

/**
 * 원본을 **먼저** 저장하고(작은 그림 자리에는 원본을 잠시 둠), 작은 그림은 그다음에 만든다.
 * 큰 사진을 줄이는 동안 브라우저가 꺼져도 원본은 남게.
 * to = 사진이 갈 곳(셔터를 누른 순간에 정한 값). ids 를 주면 그 번호로 저장한다(다시 저장해도 두 장이 되지 않게).
 * thumbs = 이미 만들어 둔 작은 그림(앱 안 카메라가 찍을 때 같이 만듦). 있으면 원본과 함께 저장하고 아래 일을 하지 않는다.
 * 한 장이 실패해도 나머지는 저장하고, 못 한 사진은 `unsaved` 로 돌려준다(2026-12-18 재검토 — 예전에는 알림만 뜨고 사진이 사라졌다).
 */
export async function savePhotoFilesKeep(files: File[], to: PhotoTarget, ids: string[] = [], thumbs: (Blob | null)[] = []): Promise<SavePhotosResult> {
  const saved: { id: string; file: File; done: boolean }[] = [];
  const unsaved: UnsavedPhoto[] = [];
  let error: unknown;
  for (const [i, f] of files.entries()) {
    if (!isImage(f)) continue;
    const now = Date.now();
    const id = ids[i] ?? newId();
    try {
      await addPhotoTo(to, {
        id,
        blob: f,
        thumb: thumbs[i] ?? f,
        mime: f.type || 'image/jpeg',
        origName: f.name,
        size: f.size,
        takenAt: f.lastModified || now,
        createdAt: now + saved.length,
      });
      saved.push({ id, file: f, done: !!thumbs[i] });
    } catch (e) {
      error = e;
      unsaved.push({ file: f, id, to });
    }
  }
  // 원본이 저장되면 「저장됨」이다 — 아래(촬영 시각·작은 그림)가 실패해도 오류로 알리지 않는다(같은 사진을 또 찍지 않게)
  for (const { id, file, done } of saved) {
    if (done) continue;
    try {
      // 앨범·카톡으로 받은 사진은 파일 시각이 받은 때라, 사진 속 촬영 정보(EXIF)로 고친다(원본 저장 뒤에)
      const exifAt = await readExifTakenAt(file);
      if (exifAt !== null) await updatePhoto(id, { takenAt: exifAt });
    } catch {
      /* 촬영 시각은 파일 시각 그대로 */
    }
    try {
      await updatePhoto(id, { thumb: await makeThumb(file) });
    } catch {
      /* 브라우저가 못 여는 형식(HEIC 등) — 작은 그림 없이 원본만 둔다 */
    }
  }
  return { saved: saved.length, unsaved, ...(unsaved.length ? { error } : {}) };
}

/** 한 장이라도 못 하면 오류를 던진다(앱 안 카메라 — 찍은 한 장씩 부르고, 실패한 사진은 카메라가 들고 있다) */
export async function savePhotoFiles(files: File[], to: PhotoTarget, ids: string[] = [], thumbs: (Blob | null)[] = []): Promise<number> {
  const r = await savePhotoFilesKeep(files, to, ids, thumbs);
  if (r.unsaved.length) throw r.error;
  return r.saved;
}
