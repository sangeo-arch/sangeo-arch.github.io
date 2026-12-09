/** vite.config.ts 가 sync.config.json 에서 넣어 주는 서버 설정(없으면 null = 서버 기능 끔) */
declare const __SYNC_CONFIG__: { name: string; apiUrl: string; authUrl: string; clientId: string; fileOrigin: string; origins: string[] } | null;
