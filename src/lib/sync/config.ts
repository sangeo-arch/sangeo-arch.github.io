/** 서버 설정(앱 빌드 때 sync.config.json 에서 들어옴). null 이면 서버 기능이 없는 지금 앱 그대로. */
export interface SyncConfig {
  name: string;
  apiUrl: string;
  authUrl: string;
  clientId: string;
  fileOrigin: string;
  /** 이 앱이 열려도 되는 주소(sync.config.json appOrigin) */
  origins: string[];
}

const raw: SyncConfig | null = typeof __SYNC_CONFIG__ === 'undefined' ? null : __SYNC_CONFIG__;
const here = typeof location === 'undefined' ? null : location.origin;
/**
 * 설정한 앱 주소가 아닌 곳(옛 주소·다른 페이지)에서 열렸으면 서버 기능을 끈다 — 1년짜리 로그인 정보를
 * 다른 공개 페이지와 같은 주소에 두지 않게(2026-12-09 검토). 현장 기록은 그대로 된다.
 */
export const SYNC: SyncConfig | null = raw && (here === null || raw.origins.includes(here)) ? raw : null;

/** 이 기기의 「서버가 확인한 파일」 기록을 서버 주소마다 따로 둔다(dev·prod 가 섞이지 않게) */
export const serverKey = (): string => SYNC?.apiUrl ?? '';
