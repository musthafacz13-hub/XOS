import { handleAdminSessionRequest } from '../_lib/adminAuth.js';

interface VercelReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (data: Record<string, unknown>) => void;
  setHeader: (name: string, value: string) => void;
}

export default async function handler(req: VercelReq, res: VercelRes): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({
      authorized: false,
      code: 'method_not_allowed',
      error: 'Method not allowed.'
    });
    return;
  }

  try {
    const result = await handleAdminSessionRequest(req.headers.authorization);
    res.status(result.status).json(result.body);
  } catch {
    res.status(500).json({
      authorized: false,
      code: 'server_error',
      error: 'Unable to verify administrator session.'
    });
  }
}
