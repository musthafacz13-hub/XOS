import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  handleAssistantRequest,
  handleSpeakRequest,
  handleTranscribeRequest
} from './api/_lib/aiHandler.js';

import { getGeminiApiKey } from './api/_lib/gemini.js';
import { getGroqApiKey } from './api/_lib/groq.js';
import {
  handleAdminAuditGetRequest,
  handleAdminAuditPostRequest,
  handleAdminSessionRequest
} from './api/_lib/adminAuth.js';
import {
  handleAdminDashboardRequest,
  handleAdminUsersRequest
} from './api/_lib/adminData.js';
import {
  handleAdminAnnouncementsDeleteRequest,
  handleAdminAnnouncementsGetRequest,
  handleAdminAnnouncementsPatchRequest,
  handleAdminAnnouncementsPostRequest,
  handleAdminPlansGetRequest,
  handleAdminPlansPatchRequest,
  handleAdminPlansPostRequest,
  handleAdminRolesGetRequest,
  handleAdminRolesPatchRequest,
  handleAdminRolesPostRequest,
  handleAdminSettingsGetRequest,
  handleAdminSettingsPutRequest,
  handleAdminSupportGetRequest,
  handleAdminSupportPatchRequest,
  handleAdminSupportPostRequest
} from './api/_lib/adminModules.js';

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
  '/auth/callback',
  '/admin'
]);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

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

  // Server-side Gemini AI endpoints (Bearer token verified inside handlers)
  app.post('/api/ai/assistant', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAssistantRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected AI assistant server error.', code: 'server_error', category: 'server_error' });
    }
  });

  app.post('/api/ai/transcribe', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleTranscribeRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected voice transcription server error.', code: 'server_error', category: 'server_error' });
    }
  });

  app.post('/api/ai/speak', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleSpeakRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unexpected voice synthesis server error.', code: 'server_error', category: 'server_error' });
    }
  });

  // Server-side OVELIS Admin Authorization & Audit endpoints
  app.get('/api/admin/session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSessionRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ authorized: false, code: 'server_error', error: 'Unable to verify administrator session.' });
    }
  });

  app.get('/api/admin/audit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminAuditGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load admin audit logs.', code: 'server_error' });
    }
  });

  app.post('/api/admin/audit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminAuditPostRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to record admin audit event.', code: 'server_error' });
    }
  });

  app.get('/api/admin/dashboard', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminDashboardRequest(req.query.days, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load admin dashboard metrics.', code: 'server_error' });
    }
  });

  app.get('/api/admin/users', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminUsersRequest(
        {
          search: req.query.search,
          page: req.query.page,
          pageSize: req.query.pageSize
        },
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load OVELIS user directory.', code: 'server_error' });
    }
  });

  app.get('/api/admin/roles', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminRolesGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load admin roles.', code: 'server_error' });
    }
  });

  app.post('/api/admin/roles', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminRolesPostRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to assign admin role.', code: 'server_error' });
    }
  });

  app.patch('/api/admin/roles', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminRolesPatchRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update admin role.', code: 'server_error' });
    }
  });

  app.get('/api/admin/announcements', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminAnnouncementsGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load announcements.', code: 'server_error' });
    }
  });

  app.post('/api/admin/announcements', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminAnnouncementsPostRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to create announcement.', code: 'server_error' });
    }
  });

  app.patch('/api/admin/announcements', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminAnnouncementsPatchRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update announcement.', code: 'server_error' });
    }
  });

  app.delete('/api/admin/announcements', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const targetId = req.query.id ?? (req.body as { id?: unknown } | undefined)?.id;
      const result = await handleAdminAnnouncementsDeleteRequest(targetId, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to delete announcement.', code: 'server_error' });
    }
  });

  app.get('/api/admin/support', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSupportGetRequest(req.query.status, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load support queue.', code: 'server_error' });
    }
  });

  app.post('/api/admin/support', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSupportPostRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to post support reply.', code: 'server_error' });
    }
  });

  app.patch('/api/admin/support', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSupportPatchRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update support ticket.', code: 'server_error' });
    }
  });

  app.get('/api/admin/plans', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminPlansGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load subscription plans.', code: 'server_error' });
    }
  });

  app.post('/api/admin/plans', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminPlansPostRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to save subscription record.', code: 'server_error' });
    }
  });

  app.patch('/api/admin/plans', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminPlansPatchRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update subscription record.', code: 'server_error' });
    }
  });

  app.get('/api/admin/settings', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSettingsGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load admin settings.', code: 'server_error' });
    }
  });

  app.put('/api/admin/settings', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSettingsPutRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to save admin settings.', code: 'server_error' });
    }
  });

  app.post('/api/admin/settings', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    try {
      const result = await handleAdminSettingsPutRequest(req.body, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to save admin settings.', code: 'server_error' });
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
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    const indexPath = path.join(distDir, 'index.html');
    const notFoundPath = path.join(distDir, '404.html');

    app.use(express.static(distDir, { index: false }));

    app.get('*', (req, res) => {
      const normalized = (req.path || '/').replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase() || '/';
      if ((KNOWN_SPA_PATHS.has(normalized) || normalized.startsWith('/admin/')) && fs.existsSync(indexPath)) {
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OVELIS server listening on http://0.0.0.0:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start OVELIS server:', err);
  process.exit(1);
});
