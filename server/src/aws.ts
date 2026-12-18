/**
 * 실제 AWS 창구: DynamoDB(표 1개) · S3(사진 저장소). app.ts 는 ports.ts 모양으로만 쓴다.
 * 이 함수에는 S3 지우기 권한이 없다(template.yaml) — 여기에도 지우기 코드가 없다.
 */
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ROWS_READ_MAX } from '../../src/shared/sync-model';
import type { FileHead, FileStore, Item, Store, UpdateOp } from './ports';

const URL_SECONDS = 15 * 60;

/** 점검 하나의 줄이 읽기 상한을 넘음(서버 기록에 이 이름으로 남는다) */
export class TooManyRows extends Error {
  override name = 'TooManyRows';
}

/** DynamoDB 문자열 집합(Set) → 정렬한 배열 */
function plain(raw: Record<string, unknown> | undefined): Item | undefined {
  if (!raw) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v instanceof Set ? [...v].map(String).sort() : v;
  return out as Item;
}

export class DynamoStore implements Store {
  constructor(
    private doc: DynamoDBDocumentClient,
    private table: string,
  ) {}

  static create(table: string): DynamoStore {
    return new DynamoStore(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), table);
  }

  /** 여러 쪽을 이어 읽는다. cap 을 넘으면 over 가 'error' 면 오류, 'cut' 이면 거기까지 */
  private async all(input: QueryCommandInput, cap: number, over: 'error' | 'cut'): Promise<Item[]> {
    const out: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.doc.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
      for (const it of r.Items ?? []) out.push(plain(it)!);
      start = r.LastEvaluatedKey;
      if (out.length > cap) {
        if (over === 'error') throw new TooManyRows();
        return out.slice(0, cap);
      }
    } while (start);
    return out;
  }

  /**
   * 점검 하나의 모든 줄. 상한(ROWS_READ_MAX)을 넘으면 일부만 돌려주지 않고 오류 — 일부만 읽으면 점검 줄(META)이
   * 빠져 「없는 점검」이 되거나, 있는 기록을 없는 것으로 보고 쓰게 된다. 새 줄은 ROWS_MAX 에서 막히므로 평소엔 닿지 않는다.
   */
  query(pk: string): Promise<Item[]> {
    return this.all(
      { TableName: this.table, KeyConditionExpression: '#pk = :pk', ExpressionAttributeNames: { '#pk': 'PK' }, ExpressionAttributeValues: { ':pk': pk }, ConsistentRead: true },
      ROWS_READ_MAX,
      'error',
    );
  }

  async get(pk: string, sk: string): Promise<Item | undefined> {
    const r = await this.doc.send(new GetCommand({ TableName: this.table, Key: { PK: pk, SK: sk }, ConsistentRead: true }));
    return plain(r.Item);
  }

  async update(pk: string, sk: string, op: UpdateOp): Promise<boolean> {
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    const adds: string[] = [];
    const dels: string[] = [];
    let n = 0;
    for (const [k, v] of Object.entries(op.set ?? {})) {
      names[`#n${n}`] = k;
      values[`:v${n}`] = v;
      sets.push(`#n${n} = :v${n}`);
      n++;
    }
    for (const [k, v] of Object.entries(op.add ?? {})) {
      if (!v.length) continue;
      names[`#n${n}`] = k;
      values[`:v${n}`] = new Set(v);
      adds.push(`#n${n} :v${n}`);
      n++;
    }
    for (const [k, v] of Object.entries(op.remove ?? {})) {
      if (!v.length) continue;
      names[`#n${n}`] = k;
      values[`:v${n}`] = new Set(v);
      dels.push(`#n${n} :v${n}`);
      n++;
    }
    const expr = [sets.length ? `SET ${sets.join(', ')}` : '', adds.length ? `ADD ${adds.join(', ')}` : '', dels.length ? `DELETE ${dels.join(', ')}` : ''].filter(Boolean).join(' ');
    if (!expr) return true;
    let cond: string | undefined;
    if (op.ifRev === null) {
      names['#pk'] = 'PK';
      cond = 'attribute_not_exists(#pk)';
    } else if (typeof op.ifRev === 'number') {
      names['#rev'] = 'rev';
      values[':rev'] = op.ifRev;
      cond = op.ifRev === 0 ? '(attribute_not_exists(#rev) OR #rev = :rev)' : '#rev = :rev';
    }
    try {
      await this.doc.send(
        new UpdateCommand({ TableName: this.table, Key: { PK: pk, SK: sk }, UpdateExpression: expr, ConditionExpression: cond, ExpressionAttributeNames: names, ExpressionAttributeValues: values }),
      );
      return true;
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException || (e as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  }

  listProjects(): Promise<Item[]> {
    return this.all(
      { TableName: this.table, IndexName: 'PLIST', KeyConditionExpression: '#g = :g', ExpressionAttributeNames: { '#g': 'GPK' }, ExpressionAttributeValues: { ':g': 'PLIST' }, ScanIndexForward: false },
      // 점검 목록은 점검일 최근 순으로 5,000개까지(넘으면 가장 오래된 점검이 목록에서 빠짐 — 아직 먼 이야기)
      5000,
      'cut',
    );
  }
}

export class S3Files implements FileStore {
  constructor(
    private s3: S3Client,
    private bucket: string,
  ) {}

  static create(bucket: string): S3Files {
    // WHEN_REQUIRED: SDK 가 빈 CRC32 를 서명에 넣지 않게(넣으면 브라우저 올리기가 실패) — 해시는 아래에서 직접 지정
    return new S3Files(new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }), bucket);
  }

  async presignPut(key: string, o: { contentType: string; sha256b64: string; size: number }) {
    const cmd = new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: o.contentType, ContentLength: o.size, ChecksumSHA256: o.sha256b64 });
    const url = await getSignedUrl(this.s3, cmd, {
      expiresIn: URL_SECONDS,
      // 형식·크기·해시를 서명에 묶는다 → 다른 내용·다른 크기는 S3 가 거절
      signableHeaders: new Set(['content-type', 'content-length', 'x-amz-checksum-sha256']),
      unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
    });
    return { url, headers: { 'content-type': o.contentType, 'x-amz-checksum-sha256': o.sha256b64 } };
  }

  presignGet(key: string): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseCacheControl: 'no-store' }), { expiresIn: URL_SECONDS });
  }

  async head(key: string): Promise<FileHead | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: 'ENABLED' }));
      return { size: r.ContentLength ?? -1, sha256b64: r.ChecksumSHA256 ?? null };
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name === 'NotFound' || err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }
}
