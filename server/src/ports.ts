/**
 * 서버 함수가 바깥(표·사진 저장소)을 쓰는 창구. 실제는 aws.ts(DynamoDB·S3), 시험은 memory.ts(가짜).
 * 이 창구만 바꿔 끼우면 같은 함수(app.ts)를 시험·가짜 서버·AWS 에서 그대로 돌린다.
 */

/** 표 한 줄. 기록 내용은 `d`(JSON 글자), 집합은 문자열 배열로 다룬다. */
export interface Item {
  PK: string;
  SK: string;
  /** 읽고-고치고-쓰기 할 때 겹침 확인용 번호 */
  rev?: number;
  /** 기록 내용(JSON) */
  d?: string;
  /** 휴대폰이 알린 파일 판(「크기:형식」) */
  dec?: string[];
  /** 서버가 확인한 파일 판(「sha256:크기」) */
  ok?: string[];
  /** 세움터 항목 꼬리표 */
  tags?: string[];
  [k: string]: unknown;
}

export interface UpdateOp {
  /** 칸 값 바꾸기 */
  set?: Record<string, unknown>;
  /** 집합에 더하기(동시에 더해도 둘 다 남음) */
  add?: Record<string, string[]>;
  /** 집합에서 빼기 */
  remove?: Record<string, string[]>;
  /** null = 아직 없을 때만, 숫자 = rev 가 그 값일 때만, 없으면 조건 없음 */
  ifRev?: number | null;
}

export interface Store {
  /** 점검 하나의 모든 줄 */
  query(pk: string): Promise<Item[]>;
  get(pk: string, sk: string): Promise<Item | undefined>;
  /** 조건이 안 맞으면 false(쓰지 않음) */
  update(pk: string, sk: string, op: UpdateOp): Promise<boolean>;
  /** 점검 목록(점검일 최근 순) */
  listProjects(): Promise<Item[]>;
}

export interface FileHead {
  size: number;
  /** S3 가 저장할 때 확인한 SHA-256(base64). 없으면 null */
  sha256b64: string | null;
}

export interface FileStore {
  /** 올리기 15분 주소 — 형식·해시·크기를 서명에 묶는다 */
  presignPut(key: string, o: { contentType: string; sha256b64: string; size: number }): Promise<{ url: string; headers: Record<string, string> }>;
  /** 받기 15분 주소(no-store) */
  presignGet(key: string): Promise<string>;
  head(key: string): Promise<FileHead | null>;
}
