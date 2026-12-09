// Lambda 에 올릴 묶음 만들기: src/handler.ts → dist/handler.js (앱과 같이 쓰는 ../src/shared 도 함께 묶임)
import { build } from 'esbuild';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
rmSync(resolve(here, 'dist'), { recursive: true, force: true });
await build({
  entryPoints: [resolve(here, 'src/handler.ts')],
  outfile: resolve(here, 'dist/handler.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  legalComments: 'none',
  logLevel: 'info',
});
// 이 폴더(server/)의 "type": "module" 을 따르지 않고 CommonJS 로 읽히게
writeFileSync(resolve(here, 'dist/package.json'), '{ "type": "commonjs" }\n');
