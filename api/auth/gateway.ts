import { handleAuthGatewayRequest } from '../_lib/authSecurity.js';
import { applyApiSecurityHeaders, stripDangerousKeys } from '../_lib/httpSecurity.js';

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

const MAX_AUTH_JSON_BODY_BYTES = 16 * 1024;

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) {
    return typeof direct[0] === 'string' ? direct[0] : '';
  }
  return typeof direct === 'string' ? direct : '';
}

function parseBoundedAuthJsonBody(req: VercelReq):
  | { ok: true; body: unknown }
  | { ok: false; status: number; body: Record<string, unknown> } {
  const contentType = getHeaderValue(req.headers, 'content-type').trim().toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return {
      ok: false,
      status: 415,
      body: { error: 'Content-Type must be application/json.', code: 'invalid_request' }
    };
  }

  const contentLengthRaw = getHeaderValue(req.headers, 'content-length').trim();
  if (contentLengthRaw) {
    const contentLength = Number(contentLengthRaw);
    if (Number.isFinite(contentLength) && contentLength > MAX_AUTH_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: { error: 'Request payload is too large.', code: 'payload_too_large' }
      };
    }
  }

  const raw = req.body;
  if (Buffer.isBuffer(raw)) {
    if (raw.byteLength > MAX_AUTH_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: { error: 'Request payload is too large.', code: 'payload_too_large' }
      };
    }
    const text = raw.toString('utf8').trim();
    if (!text) {
      return {
        ok: false,
        status: 400,
        body: { error: 'Request body cannot be empty.', code: 'invalid_request' }
      };
    }
    try {
      return { ok: true, body: stripDangerousKeys(JSON.parse(text)) };
    } catch {
      return {
        ok: false,
        status: 400,
        body: { error: 'Malformed JSON request body.', code: 'invalid_request' }
      };
    }
  }

  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_AUTH_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        body: { error: 'Request payload is too large.', code: 'payload_too_large' }
      };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return {
        ok: false,
        status: 400,
        body: { error: 'Request body cannot be empty.', code: 'invalid_request' }
      };
    }
    try {
      return { ok: true, body: stripDangerousKeys(JSON.parse(trimmed)) };
    } catch {
      return {
        ok: false,
        status: 400,
        body: { error: 'Malformed JSON request body.', code: 'invalid_request' }
      };
    }
  }

  if (raw === undefined || raw === null) {
    return {
      ok: false,
      status: 400,
      body: { error: 'Request body cannot be empty.', code: 'invalid_request' }
    };
  }

  const serializedSize = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  if (serializedSize > MAX_AUTH_JSON_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      body: { error: 'Request payload is too large.', code: 'payload_too_large' }
    };
  }

  return { ok: true, body: stripDangerousKeys(raw) };
}

export default async function handler(req: VercelReq, res: VercelRes): Promise<void> {
  applyApiSecurityHeaders(res);

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed.', code: 'method_not_allowed' });
    return;
  }

  const parsed = parseBoundedAuthJsonBody(req);
  if (!parsed.ok) {
    res.status(parsed.status).json(parsed.body);
    return;
  }

  try {
    const result = await handleAuthGatewayRequest(
      {
        method: req.method,
        body: parsed.body,
        ip: req.ip,
        socket: req.socket,
        headers: req.headers
      },
      res
    );

    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) {
        res.setHeader(k, v);
      }
    }

    res.status(result.status).json(result.body);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'auth_gateway_unhandled',
        error: err instanceof Error ? err.message : 'Unhandled error'
      })
    );
    res.status(503).json({
      error: 'Authentication verification service is temporarily unavailable. Please try again.',
      code: 'upstream_unavailable'
    });
  }
}
