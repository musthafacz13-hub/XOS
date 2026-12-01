import { handleAdminUsersRequest } from '../_lib/adminData.js';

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
    const search = Array.isArray(req.query?.search) ? req.query?.search[0] : req.query?.search;
    const page = Array.isArray(req.query?.page) ? req.query?.page[0] : req.query?.page;
    const pageSize = Array.isArray(req.query?.pageSize)
      ? req.query?.pageSize[0]
      : req.query?.pageSize;

    const result = await handleAdminUsersRequest(
      { search, page, pageSize },
      req.headers.authorization
    );
    res.status(result.status).json(result.body);
  } catch {
    res.status(500).json({
      error: 'Unable to load OVELIS user directory.',
      code: 'server_error'
    });
  }
}
