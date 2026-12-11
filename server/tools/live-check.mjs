#!/usr/bin/env node
/**
 * 실제 AWS 서버 확인 — server/README.md 「dev 에서 꼭 실제로 확인할 것」 1~4 (5 = 앱 화면 CSP 는 브라우저에서).
 *
 *   node server/tools/live-check.mjs dev          (로그인 없이 1번만: --no-login)
 *
 * 1 사전 확인(OPTIONS)·CORS — 앱 주소(sync.config.json appOrigin)는 통과, 다른 주소는 막힘. API·사진 저장소 둘 다.
 * 2 서명 주소 PUT — 앱이 보내는 머리말(Content-Type·x-amz-checksum-sha256·Content-Length·Origin)으로 받고,
 *   다른 내용(같은 크기)·다른 크기·다른 형식은 거절. 주소가 sync.config.json fileOrigin(CSP 에 들어가는 값)과 같은지.
 * 3 files/done — 서버가 HeadObject(ChecksumMode)로 SHA-256 을 대조해 verified. 받기 주소로 같은 바이트가 오는지.
 * 4 ID 토큰으로 부르면 403, 사용 토큰은 200.
 * 6 진행 상태(2026-12-09): PATCH /stage 경로가 있고(로그인 없이 401), 바꾸면 보기·목록에 나오고, 휴대폰 기록이 다시 와도 남음, 틀린 값 400.
 * 7 사무실 자료·지난번 지적·받을 서류(2026-12-11): 새 경로 4개(PATCH /docs·PUT·GET /prior·PUT /check)가 있고(로그인 없이 401),
 *   현장 기록 답에 priorOk, 지난번 지적 저장·읽기, 받을 서류 저장, 자료 알리기 → 쪽 한 장 실제 S3 올리기 → 만들기 → 보기에 나옴.
 *
 * 로그인: 아이디·비밀번호는 이 창에서 직접 입력(비밀번호는 화면에 안 보임) 또는 표준 입력 JSON {"u","p"}
 * (server/tools/new-shared-user.ps1 -Check 가 넘김). 비밀번호·토큰·서명 주소는 화면·파일에 남기지 않고, 끝나면 갱신 토큰을 취소한다.
 * 서버는 지우지 못하므로 「시험 점검(서버 확인용)」 하나가 남는다(사진 1장, 8×8 그림). prod 에서는 --yes-prod 가 있어야 돈다.
 * 결과(비밀값 없음): test-output/live-check/{서버}-{시각}.json
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const profileName = args.find((a) => !a.startsWith('--')) ?? 'dev';
const noLogin = args.includes('--no-login');
const cfg = JSON.parse(readFileSync(resolve(root, 'sync.config.json'), 'utf8'));
const P = cfg.profiles[profileName];
if (!P || !P.apiUrl || !P.clientId || !P.fileOrigin) {
  console.error(`sync.config.json profiles.${profileName} 에 apiUrl·clientId·fileOrigin 이 없습니다.`);
  process.exit(2);
}
if (profileName === 'prod' && !args.includes('--yes-prod')) {
  console.error('prod 에서는 시험 점검이 실제 목록에 남습니다. 그래도 하려면 --yes-prod');
  process.exit(2);
}
const APP = cfg.appOrigin;
const OTHERS = ['https://nuguliguli-sketch.github.io', 'https://example.com'];
const results = [];
const T = (ms) => AbortSignal.timeout(ms);

function check(no, name, ok, detail = '') {
  results.push({ no, name, ok: !!ok, detail });
  console.log(`${ok ? '  통과' : '  실패'}  [${no}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function preflight(url, origin, method, headers) {
  const r = await fetch(url, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': headers },
    signal: T(15000),
  });
  return { status: r.status, allow: r.headers.get('access-control-allow-origin'), methods: r.headers.get('access-control-allow-methods') ?? '', hdrs: (r.headers.get('access-control-allow-headers') ?? '').toLowerCase() };
}

// ── 1. 사전 확인·CORS(로그인 없이) ─────────────────────────
async function corsChecks() {
  console.log(`\n1. 사전 확인(OPTIONS)·CORS — 앱 주소 ${APP}`);
  const apiPath = `${P.apiUrl}/p/check-cors-0001/field`;
  const a = await preflight(apiPath, APP, 'PUT', 'authorization,content-type');
  check(1, 'API 사전 확인: 앱 주소 통과', a.status >= 200 && a.status < 300 && a.allow === APP && /PUT/i.test(a.methods) && a.hdrs.includes('authorization'), `상태 ${a.status}, 허용 출처 ${a.allow}, 메서드 ${a.methods}`);
  for (const o of OTHERS) {
    const b = await preflight(apiPath, o, 'PUT', 'authorization,content-type');
    check(1, `API 사전 확인: 다른 주소 막힘(${o})`, b.allow !== o && b.allow !== '*', `상태 ${b.status}, 허용 출처 ${b.allow ?? '없음'}`);
  }
  const noAuth = await fetch(`${P.apiUrl}/p`, { headers: { origin: APP }, signal: T(15000) });
  check(1, 'API: 로그인 없이 부르면 401', noAuth.status === 401, `상태 ${noAuth.status}`);

  const s3Path = `${P.fileOrigin}/p/check-cors-0001/photo/x/0`;
  const s = await preflight(s3Path, APP, 'PUT', 'content-type,x-amz-checksum-sha256');
  check(1, '사진 저장소 사전 확인(PUT): 앱 주소 통과', s.status === 200 && s.allow === APP && s.hdrs.includes('x-amz-checksum-sha256'), `상태 ${s.status}, 허용 출처 ${s.allow}, 머리말 ${s.hdrs}`);
  for (const o of OTHERS) {
    const b = await preflight(s3Path, o, 'PUT', 'content-type,x-amz-checksum-sha256');
    check(1, `사진 저장소 사전 확인: 다른 주소 막힘(${o})`, b.allow !== o && b.allow !== '*', `상태 ${b.status}, 허용 출처 ${b.allow ?? '없음'}`);
  }
  const pub = await fetch(`${P.fileOrigin}/`, { signal: T(15000) });
  check(1, '사진 저장소: 로그인·서명 없이 목록 안 보임', pub.status === 403, `상태 ${pub.status}`);
  // 진행 상태 경로(2026-12-09): 있는 경로는 로그인 없이 401(없는 경로면 404), 앱 주소의 PATCH 사전 확인 통과
  const stagePath = `${P.apiUrl}/p/check-cors-0001/stage`;
  const sNo = await fetch(stagePath, { method: 'PATCH', headers: { origin: APP, 'content-type': 'application/json' }, body: '{"stage":"report"}', signal: T(15000) });
  check(1, '진행 상태 경로가 있음(로그인 없이 401)', sNo.status === 401, `상태 ${sNo.status}`);
  const sPre = await preflight(stagePath, APP, 'PATCH', 'authorization,content-type');
  check(1, '진행 상태 사전 확인(PATCH): 앱 주소 통과', sPre.status >= 200 && sPre.status < 300 && sPre.allow === APP && /PATCH/i.test(sPre.methods), `상태 ${sPre.status}, 메서드 ${sPre.methods}`);
  // 사무실 자료·지난번 지적·받을 서류 경로(2026-12-11)
  for (const [method, path, body] of [
    ['PATCH', 'docs', '{"doc":{}}'],
    ['PUT', 'prior', '{"items":[],"base":0}'],
    ['GET', 'prior', null],
    ['PUT', 'check', '{"items":[],"base":0}'],
  ]) {
    const url = `${P.apiUrl}/p/check-cors-0001/${path}`;
    const r = await fetch(url, { method, headers: { origin: APP, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ?? undefined, signal: T(15000) });
    check(1, `${method} /${path} 경로가 있음(로그인 없이 401)`, r.status === 401, `상태 ${r.status}`);
  }
  const dPre = await preflight(`${P.apiUrl}/p/check-cors-0001/prior`, APP, 'PUT', 'authorization,content-type');
  check(1, '지난번 지적 사전 확인(PUT): 앱 주소 통과', dPre.status >= 200 && dPre.status < 300 && dPre.allow === APP && /PUT/i.test(dPre.methods), `상태 ${dPre.status}, 메서드 ${dPre.methods}`);
}

// ── 로그인 ─────────────────────────────────────────────────
async function readStdinJson() {
  let s = '';
  for await (const c of process.stdin) s += c;
  const j = JSON.parse(s.trim());
  return { u: String(j.u ?? ''), p: String(j.p ?? '') };
}

function ask(q, hidden) {
  return new Promise((done) => {
    process.stdout.write(q);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let s = '';
    const on = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', on);
          process.stdout.write('\n');
          done(s);
          return;
        }
        if (c === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (c === '\b' || c === '\u007f') {
          if (s.length && !hidden) process.stdout.write('\b \b');
          s = s.slice(0, -1);
          continue;
        }
        s += c;
        if (!hidden) process.stdout.write(c);
      }
    };
    stdin.on('data', on);
  });
}

async function cognito(target, body) {
  const r = await fetch(P.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(body),
    signal: T(15000),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}

async function login() {
  const c = process.stdin.isTTY ? { u: (await ask('아이디: ', false)).trim(), p: await ask('비밀번호(화면에 안 보임): ', true) } : await readStdinJson();
  const r = await cognito('InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: P.clientId, AuthParameters: { USERNAME: c.u, PASSWORD: c.p } });
  c.p = '';
  const res = r.j.AuthenticationResult;
  if (!res) {
    check(0, '로그인', false, r.j.ChallengeName ? `추가 단계 ${r.j.ChallengeName}(첫 로그인 비밀번호 — --permanent 확인)` : `상태 ${r.status} ${r.j.__type ?? ''}`);
    return null;
  }
  check(0, '로그인(아이디·비밀번호)', true, '토큰 3종 받음(화면에 안 찍음)');
  return { access: res.AccessToken, id: res.IdToken, refresh: res.RefreshToken };
}

async function api(tok, method, path, body) {
  const r = await fetch(`${P.apiUrl}${path}`, {
    method,
    headers: { origin: APP, authorization: `Bearer ${tok}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: T(20000),
  });
  const text = await r.text();
  let j = {};
  try {
    j = JSON.parse(text);
  } catch {}
  return { status: r.status, j, allow: r.headers.get('access-control-allow-origin') };
}

// 8×8 한 가지 색 PNG(대시보드에서 깨진 그림으로 안 보이게)
function tinyPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const [r, g, b] = randomBytes(3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(8, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array.from({ length: 8 }, () => [r, g, b]).flat()])));
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

async function s3Put(url, headers, data) {
  const r = await fetch(url, { method: 'PUT', headers: { ...headers, origin: APP }, body: data, signal: T(60000) });
  const text = await r.text();
  return { status: r.status, code: (text.match(/<Code>([^<]+)<\/Code>/) ?? [])[1] ?? '', allow: r.headers.get('access-control-allow-origin') };
}

// ── 2·3·4 (로그인 필요) ────────────────────────────────────
async function liveChecks(tok) {
  console.log('\n4. 토큰 종류');
  const byId = await api(tok.id, 'GET', '/p');
  check(4, 'ID 토큰으로 부르면 403', byId.status === 403, `상태 ${byId.status} ${byId.j.error ?? ''}`);
  const byAccess = await api(tok.access, 'GET', '/p');
  check(4, '사용 토큰으로 부르면 200', byAccess.status === 200 && Array.isArray(byAccess.j.projects), `상태 ${byAccess.status}, 점검 ${byAccess.j.projects?.length ?? '?'}건, 허용 출처 ${byAccess.allow}`);
  check(1, 'API 실제 응답에 앱 주소 허용 머리말', byAccess.allow === APP, `${byAccess.allow}`);

  console.log('\n2. 서명 주소 PUT');
  const now = Date.now();
  const tag = `${now.toString(36)}-${randomBytes(3).toString('hex')}`;
  const pid = `check-${tag}`;
  const sheetId = `sheet-${tag}`;
  const pinId = `pin-${tag}`;
  const photoId = `photo-${tag}`;
  const data = tinyPng();
  const sha = createHash('sha256').update(data).digest('hex');
  const shaB64 = Buffer.from(sha, 'hex').toString('base64');
  const mime = 'image/png';
  const today = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  const field = {
    project: { id: pid, name: '시험 점검(서버 확인용)', date: today, createdAt: now, updatedAt: now, metaUpdatedAt: now },
    sheets: [{ id: sheetId, name: '1층', order: 0, kind: 'noplan', mime: '', width: 0, height: 0, createdAt: now, updatedAt: now }],
    pins: [{ id: pinId, sheetId, number: 1, x: 0.5, y: 0.5, location: '서버 확인', memo: '', createdAt: now, updatedAt: now }],
    photos: [{ id: photoId, pinId, mime, origName: 'check.png', size: data.length, takenAt: now, createdAt: now, updatedAt: now }],
    files: [{ kind: 'photo', id: photoId, size: data.length, mime }],
  };
  const f1 = await api(tok.access, 'PUT', `/p/${pid}/field`, field);
  check(2, '현장 기록 보내기(PUT /field)', f1.status === 200 && f1.j.missing?.some((m) => m.id === photoId), `상태 ${f1.status}, 없는 파일 ${f1.j.missing?.length ?? '?'}개`);
  const fileArgs = { kind: 'photo', id: photoId, sha256: sha, size: data.length };
  const t = await api(tok.access, 'POST', `/p/${pid}/files/upload-url`, { ...fileArgs, mime });
  if (t.status !== 200 || !t.j.url) {
    check(2, '올리기 주소 받기', false, `상태 ${t.status} ${t.j.error ?? ''}`);
    return pid;
  }
  const u = new URL(t.j.url);
  const signed = (u.searchParams.get('X-Amz-SignedHeaders') ?? '').split(';');
  check(2, '올리기 주소가 fileOrigin(CSP 에 넣은 주소)과 같음', u.origin === P.fileOrigin, `${u.origin === P.fileOrigin ? '같음' : `다름: ${u.origin}`}`);
  check(2, '서명에 형식·크기·해시가 묶임', ['content-type', 'content-length', 'x-amz-checksum-sha256'].every((h) => signed.includes(h)), `서명 머리말 ${signed.join(';')}`);
  const hdrNames = Object.keys(t.j.headers ?? {}).sort().join(',');
  check(2, '앱이 보낼 머리말 = content-type·x-amz-checksum-sha256', hdrNames === 'content-type,x-amz-checksum-sha256' && t.j.headers['x-amz-checksum-sha256'] === shaB64, hdrNames);

  const other = Uint8Array.from(data);
  other[other.length - 20] ^= 0xff; // 같은 크기, 다른 내용
  const p1 = await s3Put(t.j.url, t.j.headers, other);
  check(2, '다른 내용(같은 크기) 거절', p1.status === 400 && /BadDigest|Checksum/i.test(p1.code), `상태 ${p1.status} ${p1.code}`);
  const bigger = new Uint8Array(data.length + 1);
  bigger.set(data);
  const p2 = await s3Put(t.j.url, t.j.headers, bigger);
  check(2, '다른 크기 거절', p2.status >= 400, `상태 ${p2.status} ${p2.code}`);
  const p3 = await s3Put(t.j.url, { ...t.j.headers, 'content-type': 'text/html' }, data);
  check(2, '다른 형식(text/html) 거절', p3.status >= 400, `상태 ${p3.status} ${p3.code}`);
  const early = await api(tok.access, 'POST', `/p/${pid}/files/done`, fileArgs);
  check(3, '올리기 전 done 은 거절(absent)', early.status === 409 && early.j.error === 'absent', `상태 ${early.status} ${early.j.error ?? ''}`);
  const ok = await s3Put(t.j.url, t.j.headers, data);
  check(2, '앱과 같은 머리말로 PUT → 받음', ok.status === 200, `상태 ${ok.status} ${ok.code}`);
  check(1, '사진 저장소 실제 응답에 앱 주소 허용 머리말', ok.allow === APP, `${ok.allow}`);

  console.log('\n3. 서버 확인(files/done → HeadObject SHA-256)');
  const d = await api(tok.access, 'POST', `/p/${pid}/files/done`, fileArgs);
  check(3, 'done → verified(서버가 S3 SHA-256·크기 대조)', d.status === 200 && d.j.verified === true, `상태 ${d.status} ${JSON.stringify(d.j)}`);
  const wrong = await api(tok.access, 'POST', `/p/${pid}/files/done`, { ...fileArgs, sha256: createHash('sha256').update(other).digest('hex') });
  check(3, '다른 해시로 done → 거절', wrong.status === 409, `상태 ${wrong.status} ${wrong.j.error ?? ''}`);
  const again = await api(tok.access, 'POST', `/p/${pid}/files/upload-url`, { ...fileArgs, mime });
  check(3, '같은 사진 다시 → 바로 「확인됨」(다시 안 올림)', again.status === 200 && again.j.done === true, `상태 ${again.status} done=${again.j.done}`);
  const f2 = await api(tok.access, 'PUT', `/p/${pid}/field`, { ...field, verify: true });
  check(3, '지우기 전 확인(verify): 서버에 없는 파일 0', f2.status === 200 && Array.isArray(f2.j.missing) && f2.j.missing.length === 0, `상태 ${f2.status}, 없는 파일 ${f2.j.missing?.length ?? '?'}개`);
  const v = await api(tok.access, 'GET', `/p/${pid}`);
  check(3, '점검 보기: 사진 1장 중 1장 올라감', v.status === 200 && v.j.view?.counts?.photos === 1 && v.j.view?.counts?.photosUp === 1, `상태 ${v.status} ${JSON.stringify(v.j.view?.counts ?? {})}`);
  const urls = await api(tok.access, 'POST', `/p/${pid}/files/urls`, { files: [{ kind: 'photo', id: photoId }] });
  const getUrl = urls.j.urls?.[0]?.url;
  if (getUrl) {
    const g = await fetch(getUrl, { headers: { origin: APP }, signal: T(30000) });
    const got = new Uint8Array(await g.arrayBuffer());
    const same = got.length === data.length && got.every((x, i) => x === data[i]);
    check(3, '받기 주소 → 올린 것과 같은 바이트', g.status === 200 && same, `상태 ${g.status}, ${got.length}바이트, ${same ? '같음' : '다름'}`);
    check(1, '받기 응답에 앱 주소 허용 머리말 + no-store', g.headers.get('access-control-allow-origin') === APP && /no-store/.test(g.headers.get('cache-control') ?? ''), `허용 출처 ${g.headers.get('access-control-allow-origin')}, cache-control ${g.headers.get('cache-control')}`);
    check(1, '받기 주소도 fileOrigin', new URL(getUrl).origin === P.fileOrigin, new URL(getUrl).origin === P.fileOrigin ? '같음' : '다름');
  } else check(3, '받기 주소', false, `상태 ${urls.status}`);

  console.log('\n6. 진행 상태(2026-12-09 분류)');
  const st = await api(tok.access, 'PATCH', `/p/${pid}/stage`, { stage: 'report' });
  check(6, '진행 상태 바꾸기(PATCH /stage)', st.status === 200 && st.j.stage === 'report', `상태 ${st.status} ${st.j.error ?? ''}`);
  const badSt = await api(tok.access, 'PATCH', `/p/${pid}/stage`, { stage: '점검 중' });
  check(6, '틀린 상태 값은 400', badSt.status === 400, `상태 ${badSt.status} ${badSt.j.error ?? ''}`);
  const later = Date.now();
  const f3 = await api(tok.access, 'PUT', `/p/${pid}/field`, { ...field, project: { ...field.project, updatedAt: later, metaUpdatedAt: later } });
  const v2 = await api(tok.access, 'GET', `/p/${pid}`);
  check(6, '휴대폰 기록이 다시 와도 진행 상태가 남음', f3.status === 200 && v2.j.view?.project?.stage === 'report', `${v2.j.view?.project?.stage ?? '없음'}`);
  // 목록 색인(PLIST)은 조금 늦게 바뀔 수 있어 몇 번 다시 본다
  let row;
  for (let i = 0; i < 6 && row?.stage !== 'report'; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000));
    row = (await api(tok.access, 'GET', '/p')).j.projects?.find((x) => x.id === pid);
  }
  check(6, '목록(GET /p)에 진행 상태가 나옴', row?.stage === 'report', `${row?.stage ?? '없음'}`);

  console.log('\n7. 사무실 자료·지난번 지적·받을 서류(2026-12-11)');
  check(7, '현장 기록 답에 priorOk(새 서버 — 「지난번 지적」 칸을 받음)', f1.j.priorOk === true, `${f1.j.priorOk}`);
  const pr = await api(tok.access, 'PUT', `/p/${pid}/prior`, { items: [{ id: `prior-${tag}`, tags: ['3.2.2 배수성능'], text: '서버 확인용 한 줄' }], base: 0 });
  const prGet = await api(tok.access, 'GET', `/p/${pid}/prior`);
  check(7, '지난번 지적 저장(PUT /prior) → 휴대폰 읽기(GET /prior) 같음', pr.status === 200 && prGet.status === 200 && prGet.j.prior?.items?.[0]?.text === '서버 확인용 한 줄' && prGet.j.prior.items[0].tags[0] === '3.2.2 배수성능', `상태 ${pr.status}/${prGet.status} ${pr.j.error ?? ''}`);
  const prStale = await api(tok.access, 'PUT', `/p/${pid}/prior`, { items: [], base: 0 });
  check(7, '지난번 지적: 예전 시각으로 저장하면 409 stale', prStale.status === 409 && prStale.j.error === 'stale', `상태 ${prStale.status} ${prStale.j.error ?? ''}`);
  const ck = await api(tok.access, 'PUT', `/p/${pid}/check`, { items: [{ id: `check-${tag}`, name: '정화조 청소', got: true, date: today }], base: 0 });
  check(7, '받을 서류 저장(PUT /check)', ck.status === 200, `상태 ${ck.status} ${ck.j.error ?? ''}`);
  const docId = `doc-${tag}`;
  const pageId = `page-${tag}`;
  const doc = { id: docId, title: '서버 확인 자료', method: 'document', pages: [{ id: pageId, mime, size: data.length, sha256: sha, width: 8, height: 8 }] };
  const dDec = await api(tok.access, 'PATCH', `/p/${pid}/docs`, { doc, declare: true });
  const dEarly = await api(tok.access, 'PATCH', `/p/${pid}/docs`, { doc });
  check(7, '자료 알리기 200, 파일 올리기 전 만들기는 409 not-uploaded', dDec.status === 200 && dEarly.status === 409 && dEarly.j.error === 'not-uploaded', `상태 ${dDec.status} ${dDec.j.error ?? ''} / ${dEarly.status} ${dEarly.j.error ?? ''}`);
  const pArgs = { kind: 'page', id: pageId, sha256: sha, size: data.length };
  const pt = await api(tok.access, 'POST', `/p/${pid}/files/upload-url`, { ...pArgs, mime });
  const pPut = pt.status === 200 && pt.j.url ? await s3Put(pt.j.url, pt.j.headers, data) : { status: pt.status, code: pt.j.error ?? '' };
  const pDone = await api(tok.access, 'POST', `/p/${pid}/files/done`, pArgs);
  check(7, '쪽 그림 한 장 실제 S3 에 올림(upload-url → PUT → done)', pPut.status === 200 && pDone.status === 200, `PUT ${pPut.status} ${pPut.code ?? ''}, done ${pDone.status} ${pDone.j.error ?? ''}`);
  const dMake = await api(tok.access, 'PATCH', `/p/${pid}/docs`, { doc });
  const v3 = await api(tok.access, 'GET', `/p/${pid}`);
  const shown = v3.j.view?.docs?.find((d) => d.id === docId);
  check(7, '자료 만들기 → 보기(view.docs)에 쪽이 올라간 채로 나옴', dMake.status === 200 && shown?.pages?.[0]?.uploaded === true, `상태 ${dMake.status} ${dMake.j.error ?? ''}, ${shown ? '보임' : '없음'}`);
  check(7, '보기에 지난번 지적·받을 서류가 나옴', v3.j.view?.prior?.items?.length === 1 && v3.j.view?.check?.items?.[0]?.got === true, `${v3.j.view?.prior?.items?.length ?? '없음'} / ${v3.j.view?.check?.items?.length ?? '없음'}`);
  return pid;
}

// ── 실행 ───────────────────────────────────────────────────
console.log(`서버 확인: ${profileName} (${P.apiUrl})`);
let pid = null;
try {
  await corsChecks();
  if (!noLogin) {
    console.log('\n로그인');
    const tok = await login();
    if (tok) {
      try {
        pid = await liveChecks(tok);
      } finally {
        const rv = await cognito('RevokeToken', { Token: tok.refresh, ClientId: P.clientId });
        check(0, '끝난 뒤 이 확인의 로그인 취소(갱신 토큰)', rv.status === 200, `상태 ${rv.status}`);
        tok.access = tok.id = tok.refresh = '';
      }
    }
  }
} catch (e) {
  check(0, '실행 중 오류', false, e instanceof Error ? `${e.name}: ${e.message}` : String(e));
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${bad.length ? `실패 ${bad.length}개` : '모두 통과'} — ${results.length}개 확인${pid ? `, 시험 점검 id ${pid}` : ''}`);
const outDir = resolve(root, 'test-output/live-check');
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, `${profileName}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ profile: profileName, at: new Date().toISOString(), appOrigin: APP, testProject: pid, results }, null, 1));
console.log(`결과 파일: ${out}`);
process.exit(bad.length ? 1 : 0);
