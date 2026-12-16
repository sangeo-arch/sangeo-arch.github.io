/** vite.config.ts 가 sync.config.json 에서 넣어 주는 서버 설정(없으면 null = 서버 기능 끔) */
declare const __SYNC_CONFIG__: { name: string; apiUrl: string; authUrl: string; clientId: string; fileOrigin: string; origins: string[] } | null;
/** 글자 읽기 부품(tesseract.js)이 놓인 폴더 — 판 번호가 들어 있다 */
declare const __OCR_DIR__: string;
