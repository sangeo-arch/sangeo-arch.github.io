import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

// public/ 폴더에서 그대로 복사되는 파일 — 오프라인 저장 목록에 같이 넣는다.
const PUBLIC_FILES = [
  'manifest.webmanifest',
  'sangeo-mark.png',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
];

// ── 서버 설정(sync.config.json 한 곳) ─────────────────────────
interface SyncProfile {
  name: string;
  apiUrl: string;
  authUrl: string;
  clientId: string;
  fileOrigin: string;
  /** 이 앱이 열려도 되는 주소(그 밖이면 앱이 서버 기능을 끈다 — 로그인 정보를 다른 주소에 두지 않게) */
  origins: string[];
}
/** `--mode fake` 면 가짜 서버, 아니면 sync.config.json 의 build 값(none = 서버 기능 끔) */
function syncProfile(mode: string): SyncProfile | null {
  const cfg = JSON.parse(readFileSync(resolve('sync.config.json'), 'utf8'));
  const name: string = mode === 'fake' ? 'fake' : cfg.build;
  if (!name || name === 'none' || mode === 'test') return null;
  let p = cfg.profiles?.[name];
  if (!p?.apiUrl || !p.authUrl || !p.clientId || !p.fileOrigin) throw new Error(`sync.config.json 의 profiles.${name} 값이 비어 있어요(apiUrl·authUrl·clientId·fileOrigin).`);
  // 가짜 서버만: 환경 값 FAKE_PORT 가 있으면 포트만 바꾼다(5190 을 다른 세션이 쓰고 있을 때 — scripts/fake-profile.mjs 와 같은 규칙)
  if (name === 'fake' && process.env.FAKE_PORT) {
    const u = new URL(p.apiUrl);
    const to = `${u.protocol}//${u.hostname}:${process.env.FAKE_PORT}`;
    p = { ...p, apiUrl: p.apiUrl.replace(u.origin, to), authUrl: p.authUrl.replace(u.origin, to), fileOrigin: p.fileOrigin.replace(u.origin, to) };
  }
  const origins: string[] = (name === 'fake' ? cfg.fakeAllowedOrigins : [cfg.appOrigin]) ?? [];
  if (!origins.length) throw new Error('sync.config.json 의 appOrigin(가짜 서버면 fakeAllowedOrigins)이 비어 있어요.');
  return { name, apiUrl: p.apiUrl.replace(/\/$/, ''), authUrl: p.authUrl, clientId: p.clientId, fileOrigin: p.fileOrigin.replace(/\/$/, ''), origins };
}

/**
 * 보안 규칙(CSP) 메타 태그 — 바깥 스크립트 0, 연결은 이 앱·API·로그인·사진 저장소만.
 * 앱 주소(github.io)에 1년짜리 로그인 정보가 생기므로(설계 §4-6).
 */
function contentSecurityPolicy(sync: SyncProfile | null): Plugin {
  return {
    name: 'inspection-csp',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const origin = (u: string) => new URL(u).origin;
        const files = sync ? [sync.fileOrigin] : [];
        const connect = sync ? [...new Set([origin(sync.apiUrl), origin(sync.authUrl), sync.fileOrigin])] : [];
        const dev = !!ctx.server;
        const policy = [
          "default-src 'self'",
          "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          ["img-src 'self' blob: data:", ...files].join(' '),
          ["media-src 'self' blob: data:", ...files].join(' '),
          "font-src 'self' data:",
          ["connect-src 'self'", ...connect, ...(dev ? ['ws:'] : [])].join(' '),
          "worker-src 'self' blob:",
          "manifest-src 'self'",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; ');
        // 글자 인코딩 바로 다음(스크립트보다 앞)에. 자리를 못 찾으면 보안 규칙 없이 배포되지 않게 빌드를 멈춘다(2026-12-18 재검토)
        const at = /<meta charset="utf-8">/i;
        if (!at.test(html)) throw new Error('index.html 에 <meta charset="utf-8"> 가 없어 보안 규칙(CSP)을 넣지 못했어요.');
        return html.replace(at, (m) => `${m}\n<meta http-equiv="Content-Security-Policy" content="${policy}">`);
      },
    },
  };
}

/**
 * PDF 도면용 pdf.js 부품(글꼴·cMap·wasm·색 정보)을 바깥 CDN 대신 앱 안 `pdfjs/` 에 둔다.
 * 개발 서버에서는 node_modules 에서 바로 주고, 빌드 때는 dist/pdfjs/ 로 복사한다.
 */
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
function pdfjsAssets(): Plugin {
  const root = resolve('node_modules/pdfjs-dist');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  return {
    name: 'inspection-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '');
        const [dir] = rel.split('/');
        if (!PDFJS_DIRS.includes(dir) || rel.includes('..')) return next();
        try {
          const body = readFileSync(join(root, rel));
          res.setHeader('content-type', extname(rel) === '.wasm' ? 'application/wasm' : 'application/octet-stream');
          res.end(body);
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const dir of PDFJS_DIRS)
        for (const file of walk(join(root, dir))) {
          const rel = file.slice(root.length + 1).replace(/\\/g, '/');
          this.emitFile({ type: 'asset', fileName: `pdfjs/${rel}`, source: readFileSync(file) });
        }
    },
  };
}

/**
 * 도면 제목에서 층 이름을 읽는 부품(tesseract.js, 한글)을 앱 안 `ocr/` 에 둔다 — 도면도 부품도 바깥 서버를 거치지 않는다.
 * 도면을 넣을 때만 받는다(처음 열 때 받는 목록에는 넣지 않음).
 */
const OCR_FILES: Record<string, string> = {
  'worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'tesseract-core-simd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  'kor.traineddata.gz': 'node_modules/@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz',
};
/** 부품 판을 폴더 이름에 넣는다 — 한 번 받은 파일은 계속 저장해 쓰므로, 판을 올리면 주소도 바뀌어야 새로 받는다 */
const versionOf = (pkg: string): string => JSON.parse(readFileSync(resolve(`node_modules/${pkg}/package.json`), 'utf8')).version;
const ocrDir = () => `ocr/${versionOf('tesseract.js')}-${versionOf('@tesseract.js-data/kor')}`;
function ocrAssets(): Plugin {
  return {
    name: 'inspection-ocr-assets',
    configureServer(server) {
      server.middlewares.use(`/${ocrDir()}`, (req, res, next) => {
        const file = OCR_FILES[(req.url ?? '').split('?')[0].replace(/^\/+/, '')];
        if (!file) return next();
        res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        res.end(readFileSync(resolve(file)));
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(OCR_FILES)) this.emitFile({ type: 'asset', fileName: `${ocrDir()}/${name}`, source: readFileSync(resolve(file)) });
    },
  };
}

/**
 * 오프라인용 서비스 워커(sw.js)를 빌드 결과에 맞춰 만든다.
 * - 앱 파일은 처음 열 때 모두 저장해 두고, 인터넷이 없어도 저장본으로 연다.
 * - 글꼴 조각(.woff2)·pdf.js 부품·글자 읽기 부품(ocr/)은 크므로 처음에 다 받지 않고, 쓸 때 받아 저장해 둔다.
 * - 새 버전은 사용자가 「다시 열기」를 눌렀을 때만 바뀐다(녹음·입력 중 갑자기 새로고침되지 않게).
 * - 다른 주소(API·사진 저장소·로그인) 요청은 건드리지 않는다.
 */
function serviceWorker(): Plugin {
  return {
    name: 'inspection-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'sw.js');
      const precache = built.filter((f) => !f.startsWith('pdfjs/') && !f.startsWith('ocr/') && !f.endsWith('.woff2'));
      // index.html 은 이 단계 뒤에 만들어지므로 직접 넣는다
      const assets = Array.from(new Set(['./', './index.html', ...precache.map((f) => './' + f), ...PUBLIC_FILES.map((f) => './' + f)]));
      const hash = createHash('sha256');
      for (const name of built.sort()) {
        const item = bundle[name];
        hash.update(name);
        hash.update(item.type === 'chunk' ? item.code : typeof item.source === 'string' ? item.source : Buffer.from(item.source));
      }
      const version = hash.digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: swSource(version, assets) });
    },
  };
}

function swSource(version: string, assets: string[]): string {
  return `// 자동 생성 파일 — vite.config.ts 의 serviceWorker() 가 만든다.
const VERSION = ${JSON.stringify(version)};
const CACHE = 'inspect-app-' + VERSION;
const EXTRA_CACHE = 'inspect-extra';
const ASSETS = ${JSON.stringify(assets)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => (k.startsWith('inspect-app-') && k !== CACHE) || k === 'inspect-cdn').map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 다른 주소(API·사진 저장소·로그인)는 건드리지 않는다
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const opts = { ignoreSearch: true, ignoreVary: true };
      const hit = (await caches.match(req, opts)) || (await caches.match('./', opts)) || (await caches.match('./index.html', opts));
      return hit || fetch(req);
    })());
    return;
  }
  // 글꼴 조각·pdf.js 부품·글자 읽기 부품: 쓸 때 받아 저장(다음부터는 인터넷 없이도)
  if (url.pathname.includes('/pdfjs/') || url.pathname.includes('/ocr/') || url.pathname.endsWith('.woff2')) {
    event.respondWith((async () => {
      const cache = await caches.open(EXTRA_CACHE);
      const hit = await cache.match(req, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  // ignoreVary: 서버가 'Vary: Origin' 을 붙이면 모듈 스크립트 요청(Origin 포함)과 저장본이 안 맞는 문제를 피한다
  event.respondWith(caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(req)));
});
`;
}

/**
 * 개발할 때만: 앱이 내려받으려는 파일을 test-output/ 에 저장해 바깥 프로그램(한글 등)으로 확인하는 용도.
 * `npm run dev`(127.0.0.1)에서만 켜지고, 배포 파일에는 들어가지 않는다.
 */
function devSaveEndpoint(): Plugin {
  return {
    name: 'dev-save-endpoint',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev_save', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        // 이 개발 서버에서 연 페이지만(다른 사이트가 몰래 파일을 쓰지 못하게)
        const origin = String(req.headers.origin ?? '');
        if (!/^http:\/\/(127\.0\.0\.1|localhost):5180$/.test(origin)) {
          res.statusCode = 403;
          res.end();
          return;
        }
        const raw = new URL(req.url ?? '', 'http://localhost').searchParams.get('name') ?? 'download.bin';
        const name = basename(raw).replace(/[\\/:*?"<>|]/g, '_') || 'download.bin';
        const chunks: Uint8Array[] = [];
        for await (const c of req) chunks.push(c as Uint8Array);
        mkdirSync(resolve('test-output'), { recursive: true });
        writeFileSync(resolve('test-output', name), Buffer.concat(chunks));
        res.end('saved ' + name);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const sync = syncProfile(mode);
  return {
    base: './',
    define: { __SYNC_CONFIG__: JSON.stringify(sync), __OCR_DIR__: JSON.stringify(ocrDir()) },
    plugins: [preact(), contentSecurityPolicy(sync), pdfjsAssets(), ocrAssets(), serviceWorker(), devSaveEndpoint()],
    build: {
      target: 'es2020',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts', 'server/tests/**/*.test.ts'],
    },
  };
});
