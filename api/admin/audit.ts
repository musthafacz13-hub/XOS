import {
  handleAdminAuditGetRequest,
  handleAdminAuditPostRequest
} from '../_lib/adminAuth.js';

interface VercelReq {
  method?: string;
  body?: unknown;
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
      const result = await handleAdminAuditGetRequest(req.headers.authorization);
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({
        error: 'Unable to load admin audit logs.',
        code: 'server_error'
      });
    }
    return;
  }

  if (req.method === 'POST') {
    try {
      const result = await handleAdminAuditPostRequest(
        normalizeBody(req.body),
        req.headers.authorization
      );
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({
        error: 'Unable to record admin audit event.',
        code: 'server_error'
      });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST');
  res.status(405).json({
    error: 'Method not allowed.',
    code: 'method_not_allowed'
  });
}
