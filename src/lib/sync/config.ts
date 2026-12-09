/** 서버 설정(앱 빌드 때 sync.config.json 에서 들어옴). null 이면 서버 기능이 없는 지금 앱 그대로. */
export interface SyncConfig {
  name: string;
  apiUrl: string;
  authUrl: string;
  clientId: string;
  fileOrigin: string;
}

export const SYNC: SyncConfig | null = typeof __SYNC_CONFIG__ === 'undefined' ? null : __SYNC_CONFIG__;

/** 이 기기의 「서버가 확인한 파일」 기록을 서버 주소마다 따로 둔다(dev·prod 가 섞이지 않게) */
export const serverKey = (): string => SYNC?.apiUrl ?? '';
