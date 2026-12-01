import { handleAdminDashboardRequest } from '../_lib/adminData.js';

interface VercelReq {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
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
      error: 'Method not allowed.',
      code: 'method_not_allowed'
    });
    return;
  }

  try {
    const days = Array.isArray(req.query?.days) ? req.query?.days[0] : req.query?.days;
    const result = await handleAdminDashboardRequest(days, req.headers.authorization);
    res.status(result.status).json(result.body);
  } catch {
    res.status(500).json({
      error: 'Unable to load admin dashboard metrics.',
      code: 'server_error'
    });
  }
}
