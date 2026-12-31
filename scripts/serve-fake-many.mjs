// 확인 스크립트를 나란히 돌릴 때 쓰는 앱 서버. 파일 지켜보기를 끈다
//   (vite 를 여러 벌 켜면 서로 지켜보느라 가만히 있어도 CPU 를 다 써서 확인이 시간 초과로 떨어졌다, 2026-12-31).
//   src 를 고치면 다시 켜야 한다.
// 사용: 앱 하나에 한 번씩  node scripts/serve-fake-many.mjs 5181:5191   (앱 포트:가짜 서버 포트)
//       가짜 서버는 따로  FAKE_PORT=5191 node server/run-fake.mjs
//       가짜 서버 포트를 안 적으면 로그인 없는 앱(--mode test, hwpx-check 용)
import { createServer } from 'vite';

const [port, fake] = (process.argv[2] ?? '5180:5190').split(':');
if (fake) process.env.FAKE_PORT = fake;
const s = await createServer({
  mode: fake ? 'fake' : 'test',
  server: { host: '127.0.0.1', port: Number(port), strictPort: true, watch: null, hmr: false },
});
await s.listen();
console.log(`앱 ${port} ← ${fake ? `가짜 서버 ${fake}` : '로그인 없음'}`);
