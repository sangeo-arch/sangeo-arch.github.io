// 가짜 서버 켜기(노트북 시험용): 저장소 맨 위에서 `npm run fake-server`.
// server/src/fake-server.ts 를 esbuild 로 묶어 test-output/ 에 두고 실행한다(배포 묶음과는 상관없음).
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'test-output/fake-server/fake-server.mjs');
await build({
  entryPoints: [resolve(root, 'server/src/fake-server.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  logLevel: 'warning',
});
process.chdir(root);
await import(pathToFileURL(out).href);
