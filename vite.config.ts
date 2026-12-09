import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

// public/ 폴더에서 그대로 복사되는 파일 — 오프라인 저장 목록에 같이 넣는다.
const PUBLIC_FILES = [
  'manifest.webmanifest',
  'sangeo-mark.png',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
];

/**
 * 오프라인용 서비스 워커(sw.js)를 빌드 결과에 맞춰 만든다.
 * - 앱 파일은 처음 열 때 모두 저장해 두고, 인터넷이 없어도 저장본으로 연다.
 * - 새 버전은 사용자가 「다시 열기」를 눌렀을 때만 바뀐다(녹음·입력 중 갑자기 새로고침되지 않게).
 */
function serviceWorker(): Plugin {
  return {
    name: 'inspection-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'sw.js');
      // index.html 은 이 단계 뒤에 만들어지므로 직접 넣는다
      const assets = Array.from(new Set(['./', './index.html', ...built.map((f) => './' + f), ...PUBLIC_FILES.map((f) => './' + f)]));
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
const CDN_CACHE = 'inspect-cdn';
const ASSETS = ${JSON.stringify(assets)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('inspect-app-') && k !== CACHE).map((k) => caches.delete(k)));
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
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith((async () => {
        const opts = { ignoreSearch: true, ignoreVary: true };
        const hit = (await caches.match(req, opts)) || (await caches.match('./', opts)) || (await caches.match('./index.html', opts));
        return hit || fetch(req);
      })());
      return;
    }
    // ignoreVary: 서버가 'Vary: Origin' 을 붙이면 모듈 스크립트 요청(Origin 포함)과 저장본이 안 맞는 문제를 피한다
    event.respondWith(caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(req)));
    return;
  }
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(CDN_CACHE);
      const hit = await cache.match(req);
      const net = fetch(req)
        .then((res) => {
          if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit || Response.error());
      return hit || net;
    })());
  }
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

export default defineConfig({
  base: './',
  plugins: [preact(), serviceWorker(), devSaveEndpoint()],
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'server/tests/**/*.test.ts'],
  },
});
