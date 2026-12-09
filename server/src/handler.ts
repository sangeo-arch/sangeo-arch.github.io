/** Lambda 입구(함수 1개). 환경 값은 template.yaml 이 넣는다. */
import { handle, type HttpEvent } from './app';
import { DynamoStore, S3Files } from './aws';

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`환경 값 ${k} 없음`);
  return v;
};

const deps = {
  store: DynamoStore.create(env('TABLE')),
  files: S3Files.create(env('BUCKET')),
  now: () => Date.now(),
  clientId: env('CLIENT_ID'),
  // 메모·설명 글은 남기지 않는다(경로와 오류 이름만)
  log: (m: string) => console.log(m),
};

export const handler = (event: HttpEvent) => handle(event, deps);
