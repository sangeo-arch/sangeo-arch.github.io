// 시험 스크립트가 쓰는 가짜 서버 주소(sync.config.json profiles.fake).
// 환경 값 FAKE_PORT 가 있으면 포트만 바꾼다 — 5190 을 다른 세션의 가짜 서버가 쓰고 있을 때
// `FAKE_PORT=5191 npm run fake-server` · `FAKE_PORT=5191 npx vite … --mode fake` 와 같이 쓴다.
import { readFileSync } from 'node:fs';

export function fakeProfile() {
  const p = JSON.parse(readFileSync('sync.config.json', 'utf8')).profiles.fake;
  const port = process.env.FAKE_PORT;
  if (!port) return p;
  const u = new URL(p.apiUrl);
  const from = u.origin;
  const to = `${u.protocol}//${u.hostname}:${port}`;
  return { ...p, apiUrl: p.apiUrl.replace(from, to), authUrl: p.authUrl.replace(from, to), fileOrigin: p.fileOrigin.replace(from, to) };
}
