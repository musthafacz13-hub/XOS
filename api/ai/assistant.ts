import {
  handleAssistantRequest,
  handleAssistantStreamRequest
} from '../_lib/aiHandler.js';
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
  on?: (event: string, listener: () => void) => void;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (data: Record<string, unknown>) => void;
  setHeader: (name: string, value: string) => void;
  write?: (chunk: string) => boolean;
  end?: () => void;
  flushHeaders?: () => void;
}

function wantsStreamingResponse(req: VercelReq, body: unknown): boolean {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if ((body as Record<string, unknown>).stream === true) {
      return true;
    }
  }
  const acceptHeader = req.headers.accept;
  const accept = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader || '';
  return accept.toLowerCase().includes('text/event-stream');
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

  const isStreaming =
    wantsStreamingResponse(req, parsed.body) &&
    typeof res.write === 'function' &&
    typeof res.end === 'function';

  if (isStreaming) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    req.on?.('close', () => {
      abortController.abort();
    });

    const writeEvent = (event: string, data: Record<string, unknown>) => {
      res.write?.(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      await handleAssistantStreamRequest({
        payload: parsed.body,
        authHeader: req.headers.authorization,
        deps: { abortSignal: abortController.signal },
        writeEvent
      });
    } catch (err) {
      console.error(JSON.stringify({
        event: 'ai_assistant_stream_unhandled',
        error: err instanceof Error ? err.message : 'Unhandled error'
      }));
      writeEvent('error', {
        error: 'AI service is temporarily unavailable. Please try again.',
        code: 'server_error',
        category: 'server_error',
        stage: 'vercel'
      });
    } finally {
      res.end?.();
    }
    return;
  }

  try {
    const result = await handleAssistantRequest(parsed.body, req.headers.authorization);
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error(JSON.stringify({
      event: 'ai_assistant_unhandled',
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
