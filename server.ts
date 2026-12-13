import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import {
  handleAssistantRequest,
  handleAssistantStreamRequest,
  handleSpeakRequest,
  handleTranscribeRequest
} from './api/_lib/aiHandler.js';
import {
  applyApiSecurityHeaders,
  enforceAiRateLimit,
  stripDangerousKeys
} from './api/_lib/httpSecurity.js';
import { getGeminiApiKey } from './api/_lib/gemini.js';
import { getGroqApiKey } from './api/_lib/groq.js';

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const KNOWN_SPA_PATHS = new Set([
  '/',
  '/login',
  '/signup',
  '/magic-link',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/auth/callback'
]);

const PRODUCTION_CSP_STRICT =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.supabase.co; media-src 'self' blob: data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com https://fonts.googleapis.com https://fonts.gstatic.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; upgrade-insecure-requests";

const PRODUCTION_CSP_AI_STUDIO_PREVIEW =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.supabase.co; media-src 'self' blob: data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com https://fonts.googleapis.com https://fonts.gstatic.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'self' https://aistudio.google.com; upgrade-insecure-requests";

function isPreviewFramingContext(hostHeader: string | undefined): boolean {
  if (!IS_PRODUCTION) return true;
  const appUrl = (process.env.APP_URL || '').trim().toLowerCase();
  if (appUrl.includes('.run.app') || appUrl.includes('localhost') || appUrl.includes('127.0.0.1')) {
    return true;
  }
  const host = (hostHeader || '').split(':')[0].trim().toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.run.app');
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const allowPreviewFrame = isPreviewFramingContext(req.headers.host);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (allowPreviewFrame) {
      // Allow AI Studio Preview iframe on dev/Cloud Run preview hosts while vercel.json enforces DENY in production
      res.setHeader(
        'Content-Security-Policy',
        IS_PRODUCTION ? PRODUCTION_CSP_AI_STUDIO_PREVIEW : "frame-ancestors 'self' https://aistudio.google.com"
      );
    } else {
      res.setHeader('X-Frame-Options', 'DENY');
      if (IS_PRODUCTION) {
        res.setHeader('Content-Security-Policy', PRODUCTION_CSP_STRICT);
      }
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (IS_PRODUCTION) {
      res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    }
    next();
  });
  app.use(express.json({ limit: '4.5mb' }));

  app.use('/api/ai', (req, res, next) => {
    applyApiSecurityHeaders(res);
    if (req.method === 'POST' && !req.is('application/json')) {
      res.status(415).json({
        error: 'Content-Type must be application/json.',
        code: 'invalid_request',
        category: 'invalid_request',
        stage: 'validation'
      });
      return;
    }

    const rateCheck = enforceAiRateLimit(req, res);
    if (!rateCheck.allowed) {
      res.status(rateCheck.status).json(rateCheck.body);
      return;
    }

    next();
  });

  // Lightweight health endpoint (no secret disclosure)
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const groqConfigured = Boolean(getGroqApiKey());
    const geminiConfigured = Boolean(getGeminiApiKey());
    res.json({
      ok: true,
      aiConfigured: groqConfigured || geminiConfigured,
      primaryProvider: groqConfigured ? 'groq' : geminiConfigured ? 'gemini' : 'unconfigured',
      fallbackConfigured: geminiConfigured
    });
  });

  app.post('/api/ai/assistant', async (req, res) => {
    const cleanBody = stripDangerousKeys(req.body);
    const wantsStream =
      (cleanBody && typeof cleanBody === 'object' && !Array.isArray(cleanBody) && (cleanBody as Record<string, unknown>).stream === true) ||
      String(req.headers.accept || '').toLowerCase().includes('text/event-stream');

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const abortController = new AbortController();
      req.on('close', () => {
        abortController.abort();
      });

      const writeEvent = (event: string, data: Record<string, unknown>) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        await handleAssistantStreamRequest({
          payload: cleanBody,
          authHeader: req.headers.authorization,
          deps: { abortSignal: abortController.signal },
          writeEvent
        });
      } catch {
        writeEvent('error', {
          error: 'Unexpected AI assistant server error.',
          code: 'server_error',
          category: 'server_error'
        });
      } finally {
        res.end();
      }
      return;
    }

    applyApiSecurityHeaders(res);
    try {
      const result = await handleAssistantRequest(cleanBody, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected AI assistant server error.', code: 'server_error', category: 'server_error' });
    }
  });

  app.post('/api/ai/transcribe', async (req, res) => {
    applyApiSecurityHeaders(res);
    try {
      const result = await handleTranscribeRequest(stripDangerousKeys(req.body), req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected voice transcription server error.', code: 'server_error', category: 'server_error' });
    }
  });

  app.post('/api/ai/speak', async (req, res) => {
    applyApiSecurityHeaders(res);
    try {
      const result = await handleSpeakRequest(stripDangerousKeys(req.body), req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected voice synthesis server error.', code: 'server_error', category: 'server_error' });
    }
  });

  // Explicit 404 JSON for unknown /api/* routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'not_found', category: 'server_error' });
  });

  // Ensure JSON parse/body errors on /api/* return structured JSON instead of HTML
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 400;
    res.status(status).json({
      error: 'Invalid request payload.',
      code: 'invalid_request',
      category: 'invalid_request',
      stage: 'validation'
    });
  });

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const previewHosts: string[] = [];
    const rawAppUrl = (process.env.APP_URL || '').trim();
    if (rawAppUrl) {
      try {
        const parsedAppHost = new URL(rawAppUrl).hostname;
        if (parsedAppHost) {
          previewHosts.push(parsedAppHost);
          if (parsedAppHost.endsWith('.run.app')) {
            previewHosts.push('.run.app');
          }
        }
      } catch {
        // Ignore malformed APP_URL
      }
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        ...(previewHosts.length > 0 ? { allowedHosts: previewHosts } : {})
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    const indexPath = path.join(distDir, 'index.html');
    const notFoundPath = path.join(distDir, '404.html');

    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          const baseName = path.basename(filePath);
          if (baseName === 'llms.txt' || baseName === 'robots.txt') {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
          } else if (baseName === 'sitemap.xml') {
            res.setHeader('Content-Type', 'application/xml; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
          } else if (baseName === 'sw.js') {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          }
        }
      })
    );

    app.get('*', (req, res) => {
      const normalized = (req.path || '/').replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase() || '/';
      if (normalized === '/llms.txt' || normalized === '/robots.txt' || normalized === '/sitemap.xml') {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      if (KNOWN_SPA_PATHS.has(normalized) && fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
        return;
      }
      if (fs.existsSync(notFoundPath)) {
        res.status(404).sendFile(notFoundPath);
        return;
      }
      if (fs.existsSync(indexPath)) {
        res.status(404).sendFile(indexPath);
        return;
      }
      res.status(404).send('Not Found');
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OVELIS server listening on http://0.0.0.0:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start OVELIS server:', err);
  process.exit(1);
});
