import {
  handleAdminAnnouncementsDeleteRequest,
  handleAdminAnnouncementsGetRequest,
  handleAdminAnnouncementsPatchRequest,
  handleAdminAnnouncementsPostRequest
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
      const result = await handleAdminAnnouncementsGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to load announcements.', code: 'server_error' });
    }
    return;
  }

  if (req.method === 'POST') {
    try {
      const result = await handleAdminAnnouncementsPostRequest(
        normalizeBody(req.body),
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to create announcement.', code: 'server_error' });
    }
    return;
  }

  if (req.method === 'PATCH') {
    try {
      const result = await handleAdminAnnouncementsPatchRequest(
        normalizeBody(req.body),
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to update announcement.', code: 'server_error' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    try {
      const idParam = Array.isArray(req.query?.id) ? req.query?.id[0] : req.query?.id;
      const bodyObj = normalizeBody(req.body) as { id?: unknown } | null;
      const targetId = idParam || bodyObj?.id;
      const result = await handleAdminAnnouncementsDeleteRequest(targetId, req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ error: 'Unable to delete announcement.', code: 'server_error' });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
  res.status(405).json({ error: 'Method not allowed.', code: 'method_not_allowed' });
}
