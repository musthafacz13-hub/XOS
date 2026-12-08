import { handleTranscribeRequest } from '../_lib/aiHandler.js';
import {
  applyApiSecurityHeaders,
  enforceAiRateLimit,
  parseAndValidateJsonRequest
} from '../_lib/httpSecurity.js';

interface VercelReq {
  method?: string;
  body?: unknown;
  ip?: string;
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (data: Record<string, unknown>) => void;
  setHeader: (name: string, value: string) => void;
}

export default async function handler(req: VercelReq, res: VercelRes): Promise<void> {
  applyApiSecurityHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({
      error: 'Method not allowed.',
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

  const parsed = parseAndValidateJsonRequest(req);
  if (!parsed.ok) {
    res.status(parsed.status).json(parsed.body);
    return;
  }

  try {
    const result = await handleTranscribeRequest(parsed.body, req.headers.authorization);
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error(JSON.stringify({
      event: 'ai_transcribe_unhandled',
      error: err instanceof Error ? err.message : 'Unhandled error'
    }));
    res.status(500).json({
      error: 'AI service is temporarily unavailable. Please try again.',
      code: 'server_error',
      category: 'server_error',
      stage: 'vercel'
    });
  }
}
