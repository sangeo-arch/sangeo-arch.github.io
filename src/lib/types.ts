/** 점검 한 건(건물 한 곳의 한 번 방문). */
export interface Project {
  id: string;
  name: string;
  /** 점검일 YYYY-MM-DD */
  date: string;
  createdAt: number;
  updatedAt: number;
  /** 마지막으로 「PC로 보낼 파일」을 만든 시각 */
  lastExportedAt?: number;
  /** 이름·점검일을 마지막으로 고친 시각(없으면 만든 때로 본다) — 서버·가져오기에서 옛 이름이 새 이름을 덮지 않게 */
  metaUpdatedAt?: number;
  /**
   * 서버에서 받은 때(첫 화면 목록에서 처음 연 때, 2026-12-14). 이 기기에만 있는 표시(서버·zip 으로 보내지 않음).
   * 받은 층(이때보다 먼저 만든 층)은 이 기기에서 이름·순서·그림·지우기를 막는다 — 사무실이 그사이 바꾼 도면을 옛 그림으로 되돌리지 않게.
   */
  pulledAt?: number;
}

/** 층 하나의 도면 그림. */
export interface Sheet {
  id: string;
  projectId: string;
  /** 층 이름 — 사진 파일 이름 앞에 붙는다(예: 1층, 지하1층, 옥상) */
  name: string;
  order: number;
  /**
   * 'plan' = 도면 그림이 있는 층(기본, 없으면 plan으로 본다)
   * 'noplan' = 도면 없는 곳(외부·옥상·세대 내부 등) — 그림 없이 기록 목록만. blob 은 빈 Blob, 크기 0.
   */
  kind?: 'plan' | 'noplan';
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  createdAt: number;
  updatedAt: number;
}

export function isNoPlan(s: Pick<Sheet, 'kind'>): boolean {
  return s.kind === 'noplan';
}

/** 확인 방법 — 세움터 보고서의 「직접 조사하지 못함」「건축물소유자제공자료」 등에 대응 */
export type CheckMethod = 'direct' | 'distant' | 'owner' | 'document' | 'unseen';

export const CHECK_METHODS: { value: CheckMethod; label: string }[] = [
  { value: 'direct', label: '직접 확인' },
  { value: 'distant', label: '멀리서 확인' },
  { value: 'owner', label: '소유자 제공' },
  { value: 'document', label: '서류 확인' },
  { value: 'unseen', label: '직접 못 봄' },
];

/** 잰 값(이름: 값 단위) — 예: 균열폭 0.3mm */
export interface Measure {
  name: string;
  value: string;
  unit: string;
}

/** 부위 — 여러 개 고를 수 있다(사장님이 정한 말 그대로) */
export const PARTS = ['벽', '천정', '바닥', '창호', '설비', '기타'] as const;

/** 현장에서 자주 재는 값 — 빠른 단추 */
export const QUICK_MEASURES: { name: string; unit: string }[] = [
  { name: '균열폭', unit: 'mm' },
  { name: '높이', unit: 'm' },
  { name: '급수시간', unit: '초' },
  { name: '기울기', unit: '°' },
  { name: '높이차', unit: 'cm' },
  { name: '반자높이', unit: 'm' },
];

/**
 * 「지난번 지적」에서 시작한 기록이 기억하는 그 지적(누른 때의 모습 — 사무실이 나중에 목록을 고쳐도 이 기록은 그대로).
 * 세움터 항목(tags)은 사무실이 정해 둔 것이 따라온 것이다(현장에서 항목을 고르지 않음 — 2026-12-09·12-11).
 */
export interface PinPrior {
  id: string;
  /** 세움터 항목 꼬리표(「3.2.2 배수성능」 꼴), 0~5개 */
  tags: string[];
  text: string;
}

/** 도면 위 핀(=기록 하나). 위치는 도면 크기에 대한 비율(0~1)이라 도면을 바꿔도 제자리. 도면 없는 곳이면 x·y 는 쓰지 않는다. */
export interface Pin {
  id: string;
  projectId: string;
  sheetId: string;
  /** 층마다 1부터 */
  number: number;
  x: number;
  y: number;
  /** 위치 이름(예: 남자 화장실 천장) */
  location: string;
  memo: string;
  /** 부위(여러 개): 벽·천정·바닥·창호·설비·기타 (2026-12-09 사장님) */
  parts?: string[];
  /** 세움터 「(위치: …)」 낱말: 지하·지상·N층·옥상·외부·내부·계단실·기타/개별 */
  place?: string;
  /** 확인 방법(없으면 직접 확인) */
  method?: CheckMethod;
  /** 직접 못 봄 등일 때 사유 */
  reason?: string;
  /** 잰 값 */
  measures?: Measure[];
  /** 「지난번 지적」에서 시작한 기록이면 그 지적(2026-12-11) — 고칠 수 없음 */
  prior?: PinPrior;
  createdAt: number;
  updatedAt: number;
}

export interface Photo {
  id: string;
  projectId: string;
  pinId: string;
  /** 찍은 원본 그대로 */
  blob: Blob;
  /** 화면용 작은 그림 */
  thumb: Blob;
  mime: string;
  origName: string;
  size: number;
  takenAt: number;
  createdAt: number;
  /** 작은 그림·촬영 시각을 나중에 고친 시각(없으면 createdAt) */
  updatedAt?: number;
}

export interface AudioNote {
  id: string;
  projectId: string;
  pinId: string;
  blob: Blob;
  mime: string;
  durationMs: number;
  createdAt: number;
}

export type ItemKind = 'sheet' | 'pin' | 'photo' | 'audio';

/** 지운 기록 — 다른 기기에서 파일을 다시 열어도 지운 것이 되살아나지 않게. */
export interface Tombstone {
  id: string;
  projectId: string;
  kind: ItemKind;
  deletedAt: number;
}

export interface ProjectData {
  /** 360 자리(lib/panoPin.ts) — 화면이 쓰는 자료(useProjectData)에서만 pins 와 갈라져 여기 있다. 저장소를 바로 읽으면(loadProjectData) pins 안에 함께 있다 */
  panos?: Pin[];
  project: Project;
  sheets: Sheet[];
  pins: Pin[];
  photos: Photo[];
  audios: AudioNote[];
}
