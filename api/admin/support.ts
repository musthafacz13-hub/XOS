import {
  handleAdminSupportGetRequest,
  handleAdminSupportPatchRequest,
  handleAdminSupportPostRequest
} from '../_lib/adminModules.js';

interface VercelReq {
  method?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (data: Record<string, unknown>) => void;
  setHeader: (name: string, value: string) => void;
}

function normalizeBody(raw: unknown): unknown {
  if (Buffer.isBuffer(raw)) {
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      return null;
    }
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

export default async function handler(req: VercelReq, res: VercelRes): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');

  if (req.method === 'GET') {
    try {
      const status = Array.isArray(req.query?.status) ? req.query?.status[0] : req.query?.status;
      const result = await handleAdminSupportGetRequest(status, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load support queue.', code: 'server_error' });
    }
    return;
  }

  if (req.method === 'POST') {
    try {
      const result = await handleAdminSupportPostRequest(
        normalizeBody(req.body),
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to post support reply.', code: 'server_error' });
    }
    return;
  }

  if (req.method === 'PATCH') {
    try {
      const result = await handleAdminSupportPatchRequest(
        normalizeBody(req.body),
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update support ticket.', code: 'server_error' });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  res.status(405).json({ error: 'Method not allowed.', code: 'method_not_allowed' });
}
