import { useEffect, useState } from 'preact/hooks';
import { blobUrl, saveFile } from '../lib/browser';
import type { Photo } from '../lib/types';
import { useBackToClose } from './ui';

export interface ViewerItem {
  photo: Photo;
  /** 보고서용 파일 이름 */
  fileName: string;
}

/** 사진 크게 보기(원본). 지우기·내려받기 단추는 넘겨준 것만 보인다. */
export function PhotoViewer(props: {
  items: ViewerItem[];
  start: number;
  onClose(): void;
  onDelete?(photo: Photo): void;
  allowSave?: boolean;
  /** 사진마다 다른 큰 단추(「이 사진에 핀」·「핀 3 열기」) */
  action?(photo: Photo): { label: string; run(): void } | null;
}) {
  const [i, setI] = useState(props.start);
  // 안드로이드 「뒤로」 = 사진만 닫기(아래 기록 창은 그대로 — 2026-12-19 60대 재검토)
  useBackToClose(true, props.onClose);
  const item = props.items[Math.min(i, props.items.length - 1)];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
      if (e.key === 'ArrowRight') setI((x) => Math.min(props.items.length - 1, x + 1));
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.items.length]);
  if (!item) return null;
  const action = props.action?.(item.photo);
  return (
    <div class="viewer" role="dialog" aria-modal="true" aria-label="사진 크게 보기">
      <div class="vbar">
        <span class="name">{item.fileName}</span>
        {props.allowSave && (
          <button type="button" onClick={() => saveFile(item.photo.blob, item.fileName)}>
            원본 받기
          </button>
        )}
        <button type="button" onClick={props.onClose}>
          닫기
        </button>
      </div>
      <div class="vimg">
        <img src={blobUrl(`orig:${item.photo.id}`, item.photo.blob)} alt={item.fileName} />
      </div>
      {action && (
        <div class="vact">
          <button class="btn btn-primary btn-block" type="button" onClick={action.run}>
            {action.label}
          </button>
        </div>
      )}
      {props.items.length > 1 && (
        <div class="vnav">
          <button type="button" disabled={i === 0} onClick={() => setI(i - 1)}>
            이전 사진
          </button>
          <span style="color:#f8f7f2;align-self:center" class="num">
            {i + 1} / {props.items.length}
          </span>
          <button type="button" disabled={i >= props.items.length - 1} onClick={() => setI(i + 1)}>
            다음 사진
          </button>
        </div>
      )}
      {/* 지우기는 「닫기」에서 멀리, 맨 아래에(2026-12-19 60대 재검토 — 닫으려다 누르지 않게. 확인 창은 그대로) */}
      {props.onDelete && (
        <div class="vdel">
          <button type="button" onClick={() => props.onDelete!(item.photo)}>
            사진 지우기
          </button>
        </div>
      )}
    </div>
  );
}
