/**
 * 노트북 시험용 가짜 서버 — **배포하지 않는다**(Lambda 묶음에 들어가지 않음).
 * 진짜 함수 본체(app.ts)를 가짜 표·가짜 S3(memory.ts)로 돌리고, 앞에 가짜 로그인(Cognito 흉내)과
 * API Gateway 흉내(JWT 검사·CORS)를 붙인다. 주소는 sync.config.json 의 profiles.fake.
 *
 *   POST /cognito/            InitiateAuth(USER_PASSWORD_AUTH·REFRESH_TOKEN_AUTH)·RevokeToken
 *   /api/p...                 API 7개(Authorization: Bearer 사용 토큰)
 *   PUT·GET /files/...        가짜 S3(서명 주소)
 *   /__test/...               시험 조종(초기화·파일 빼기·응답 멈추기 등)
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { handle, type Deps } from './app';
import { MemoryFiles, MemoryStore } from './memory';

const cfg = JSON.parse(readFileSync(resolve(process.cwd(), 'sync.config.json'), 'utf8'));
const fake = withFakePort(cfg.profiles.fake as { apiUrl: string; authUrl: string; clientId: string; fileOrigin: string });
/** 환경 값 FAKE_PORT 가 있으면 포트만 바꾼다(5190 을 다른 세션의 가짜 서버가 쓰고 있을 때 — scripts/fake-profile.mjs 와 같은 규칙) */
function withFakePort<T extends { apiUrl: string; authUrl: string; fileOrigin: string }>(p: T): T {
  const port = process.env.FAKE_PORT;
  if (!port) return p;
  const u = new URL(p.apiUrl);
  const to = `${u.protocol}//${u.hostname}:${port}`;
  return { ...p, apiUrl: p.apiUrl.replace(u.origin, to), authUrl: p.authUrl.replace(u.origin, to), fileOrigin: p.fileOrigin.replace(u.origin, to) };
}
const api = new URL(fake.apiUrl);
const PORT = Number(api.port);
const API_PREFIX = api.pathname.replace(/\/$/, '');
const AUTH_PATH = new URL(fake.authUrl).pathname;
const ORIGINS = new Set<string>(cfg.fakeAllowedOrigins ?? []);
const USER = process.env.FAKE_USER ?? 'tester';
const PASS = process.env.FAKE_PASS ?? 'fake-password-1234';
const SECRET = randomBytes(32);

let clockOffset = 0;
const now = () => Date.now() + clockOffset;
let store = new MemoryStore();
let files = new MemoryFiles(fake.fileOrigin, now);
let refresh = new Map<string, { user: string; exp: number }>();
let accessTtlMs = 30 * 60_000;
let hang = false;
let failNext = 0;
const stats: Record<string, number> = {};
const hanging = new Set<ServerResponse>();

const deps = (): Deps => ({ store, files, now, clientId: fake.clientId, log: (m) => console.log('[fake-server]', m) });

// ── 가짜 JWT(HS256) ─────────────────────────────────────
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
function sign(payload: Record<string, unknown>): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
function verify(token: string): Record<string, unknown> | null {
  const [h, b, s] = token.split('.');
  if (!h || !b || !s) return null;
  const want = createHmac('sha256', SECRET).update(`${h}.${b}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
  // API Gateway JWT 검사와 같게: 만료, 앱 id(aud 또는 client_id). token_use 는 검사하지 않는다(함수가 함)
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < now()) return null;
  if (claims.aud !== fake.clientId && claims.client_id !== fake.clientId) return null;
  return claims;
}
function tokens(user: string) {
  const iat = Math.floor(now() / 1000);
  const exp = Math.floor((now() + accessTtlMs) / 1000);
  return {
    AccessToken: sign({ sub: user, token_use: 'access', client_id: fake.clientId, iat, exp, jti: randomBytes(8).toString('hex') }),
    IdToken: sign({ sub: user, token_use: 'id', aud: fake.clientId, iat, exp }),
    ExpiresIn: Math.round(accessTtlMs / 1000),
    TokenType: 'Bearer',
  };
}

// ── 도우미 ─────────────────────────────────────────────
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, { 'content-type': isBuf ? 'application/octet-stream' : 'application/json', ...headers });
  res.end(isBuf ? body : JSON.stringify(body));
}
/** 노트북 시험 주소(fakeAllowedOrigins)에서 연 페이지만 — 다른 사이트가 시험 자료를 읽지 못하게 */
function cors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  if (origin && ORIGINS.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
  }
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-amz-target, x-amz-user-agent, x-amz-checksum-sha256');
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, OPTIONS, HEAD');
  res.setHeader('access-control-max-age', '600');
}

const ROUTES: [string, RegExp, string][] = [
  ['GET', /^\/p$/, 'GET /p'],
  ['GET', /^\/p\/([^/]+)$/, 'GET /p/{pid}'],
  ['PUT', /^\/p\/([^/]+)\/field$/, 'PUT /p/{pid}/field'],
  ['POST', /^\/p\/([^/]+)\/files\/upload-url$/, 'POST /p/{pid}/files/upload-url'],
  ['POST', /^\/p\/([^/]+)\/files\/done$/, 'POST /p/{pid}/files/done'],
  ['POST', /^\/p\/([^/]+)\/files\/urls$/, 'POST /p/{pid}/files/urls'],
  ['PATCH', /^\/p\/([^/]+)\/tags$/, 'PATCH /p/{pid}/tags'],
  ['PATCH', /^\/p\/([^/]+)\/building$/, 'PATCH /p/{pid}/building'],
  ['PATCH', /^\/p\/([^/]+)\/stage$/, 'PATCH /p/{pid}/stage'],
  ['PATCH', /^\/p\/([^/]+)\/trash$/, 'PATCH /p/{pid}/trash'],
  ['PATCH', /^\/p\/([^/]+)\/hide$/, 'PATCH /p/{pid}/hide'],
  ['GET', /^\/trash$/, 'GET /trash'],
  ['PATCH', /^\/p\/([^/]+)\/docs$/, 'PATCH /p/{pid}/docs'],
  ['PUT', /^\/p\/([^/]+)\/prior$/, 'PUT /p/{pid}/prior'],
  ['GET', /^\/p\/([^/]+)\/prior$/, 'GET /p/{pid}/prior'],
  ['PUT', /^\/p\/([^/]+)\/check$/, 'PUT /p/{pid}/check'],
];

async function onCognito(req: IncomingMessage, res: ServerResponse) {
  const target = String(req.headers['x-amz-target'] ?? '').split('.').pop();
  const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  const fail = (type: string, message: string) => send(res, 400, { __type: type, message }, { 'x-amzn-errortype': type });
  if (body.ClientId !== fake.clientId) return fail('ResourceNotFoundException', 'User pool client does not exist.');
  if (target === 'InitiateAuth') {
    if (body.AuthFlow === 'USER_PASSWORD_AUTH') {
      const p = body.AuthParameters ?? {};
      if (String(p.USERNAME ?? '').toLowerCase() !== USER.toLowerCase() || p.PASSWORD !== PASS) return fail('NotAuthorizedException', 'Incorrect username or password.');
      const rt = randomBytes(24).toString('base64url');
      refresh.set(rt, { user: USER, exp: now() + 365 * 86400_000 });
      return send(res, 200, { AuthenticationResult: { ...tokens(USER), RefreshToken: rt }, ChallengeParameters: {} });
    }
    if (body.AuthFlow === 'REFRESH_TOKEN_AUTH') {
      const r = refresh.get(body.AuthParameters?.REFRESH_TOKEN ?? '');
      if (!r || r.exp < now()) return fail('NotAuthorizedException', 'Refresh Token has been revoked');
      return send(res, 200, { AuthenticationResult: tokens(r.user), ChallengeParameters: {} });
    }
    return fail('InvalidParameterException', 'Unsupported flow');
  }
  if (target === 'RevokeToken') {
    refresh.delete(body.Token ?? '');
    return send(res, 200, {});
  }
  return fail('UnknownOperationException', 'Unknown');
}

async function onApi(req: IncomingMessage, res: ServerResponse, path: string) {
  if (hang) {
    hanging.add(res); // 응답 없는 서버 흉내: 끝까지 답하지 않는다
    return;
  }
  if (failNext > 0) {
    failNext -= 1;
    return send(res, 503, { message: 'Service Unavailable' });
  }
  const m = ROUTES.map(([method, re, key]) => (req.method === method ? { key, match: path.match(re) } : null)).find((x) => x?.match);
  if (!m) return send(res, 404, { message: 'Not Found' });
  const auth = String(req.headers.authorization ?? '');
  const claims = auth.startsWith('Bearer ') ? verify(auth.slice(7)) : null;
  if (!claims) return send(res, 401, { message: 'Unauthorized' });
  stats[m.key] = (stats[m.key] ?? 0) + 1;
  const body = await readBody(req);
  const out = await handle(
    {
      routeKey: m.key,
      pathParameters: m.match![1] ? { pid: decodeURIComponent(m.match![1]) } : {},
      body: body.length ? body.toString('utf8') : null,
      requestContext: { authorizer: { jwt: { claims } } },
    },
    deps(),
  );
  res.writeHead(out.statusCode, out.headers);
  res.end(out.body);
}

async function onFiles(req: IncomingMessage, res: ServerResponse) {
  const url = `${fake.fileOrigin}${req.url}`;
  if (req.method === 'PUT') {
    stats['S3 PUT'] = (stats['S3 PUT'] ?? 0) + 1;
    const body = await readBody(req);
    const h: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) h[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    const r = await files.put(url, h, new Uint8Array(body));
    res.writeHead(r.status, { 'content-type': 'application/xml' });
    return res.end(r.code ? `<Error><Code>${r.code}</Code></Error>` : '');
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const r = await files.get(url);
    if (!r.object) return send(res, r.status, Buffer.from(''));
    res.writeHead(200, { 'content-type': r.object.contentType, 'cache-control': 'no-store', 'content-length': String(r.object.bytes.length) });
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(r.object.bytes));
  }
  send(res, 405, {});
}

async function onTest(_req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams) {
  switch (path) {
    case '/__test/reset':
      for (const r of hanging) r.destroy();
      hanging.clear();
      store = new MemoryStore();
      files = new MemoryFiles(fake.fileOrigin, now);
      refresh = new Map();
      accessTtlMs = 30 * 60_000;
      hang = false;
      failNext = 0;
      clockOffset = 0;
      for (const k of Object.keys(stats)) delete stats[k];
      return send(res, 200, { ok: true });
    case '/__test/objects':
      return send(res, 200, [...files.objects].map(([key, o]) => ({ key, size: o.bytes.length, sha256b64: o.sha256b64, contentType: o.contentType })));
    case '/__test/object': {
      const o = files.objects.get(q.get('key') ?? '');
      return o ? send(res, 200, Buffer.from(o.bytes)) : send(res, 404, {});
    }
    case '/__test/delete-object':
      return send(res, 200, { deleted: files.objects.delete(q.get('key') ?? '') });
    case '/__test/hang':
      hang = q.get('on') === '1';
      if (!hang) {
        for (const r of hanging) r.destroy();
        hanging.clear();
      }
      return send(res, 200, { hang });
    case '/__test/fail':
      failNext = Number(q.get('n') ?? 1);
      return send(res, 200, { failNext });
    case '/__test/access-ttl':
      accessTtlMs = Number(q.get('ms') ?? 1800_000);
      return send(res, 200, { accessTtlMs });
    case '/__test/revoke-all':
      refresh = new Map();
      return send(res, 200, { ok: true });
    case '/__test/stats':
      return send(res, 200, stats);
    case '/__test/items':
      return send(res, 200, store.dump());
    default:
      return send(res, 404, {});
  }
}

createServer(async (req, res) => {
  try {
    const u = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    const path = u.pathname;
    const isAuth = path === AUTH_PATH || path === AUTH_PATH.replace(/\/$/, '');
    const isTest = path.startsWith('/__test/');
    // 시험 조종은 시험 스크립트(node)만: 브라우저 페이지는 보낼 수 없는 머리말을 요구한다
    if (isTest && req.headers['x-fake-test'] !== '1') return send(res, 403, { message: 'test header required' });
    cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    if (isAuth && req.method === 'POST') return await onCognito(req, res);
    if (isTest) return await onTest(req, res, path, u.searchParams);
    if (path.startsWith('/files/')) return await onFiles(req, res);
    if (path.startsWith(`${API_PREFIX}/`)) return await onApi(req, res, path.slice(API_PREFIX.length));
    send(res, 404, { message: 'Not Found' });
  } catch (e) {
    console.error('[fake-server]', e);
    if (!res.headersSent) send(res, 500, { message: 'fake server error' });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[fake-server] http://127.0.0.1:${PORT}  (가짜 아이디: ${USER})`);
});
