import {
  AdminAuthDeps,
  AdminHandlerResponse,
  DEFAULT_AUTH_TIMEOUT_MS,
  fetchWithTimeout,
  verifyAdminRequest
} from './adminAuth.js';

function isGroqServerConfigured(): boolean {
  const raw = (process.env.GROQ_API_KEY ?? '').trim();
  return Boolean(raw && raw !== 'MY_GROQ_API_KEY');
}

function isGeminiServerConfigured(): boolean {
  const raw = (process.env.GEMINI_API_KEY ?? '').trim();
  return Boolean(raw && raw !== 'MY_GEMINI_API_KEY');
}

function parseWindowDays(raw: unknown): 7 | 30 | 90 {
  const num = Number(raw);
  if (num === 7) return 7;
  if (num === 90) return 90;
  return 30;
}

function parsePositiveInt(raw: unknown, fallback: number, max: number): number {
  const num = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(num, max);
}

export async function handleAdminDashboardRequest(
  daysRaw: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: {
        error: verification.error || 'Administrator authorization failed.',
        code: verification.code
      }
    };
  }

  const days = parseWindowDays(daysRaw);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const { url, anonKey } = verification.config;

  const groqConfigured = isGroqServerConfigured();
  const geminiConfigured = isGeminiServerConfigured();
  const aiStatus = {
    aiConfigured: groqConfigured || geminiConfigured,
    primaryProvider: groqConfigured ? 'groq' : geminiConfigured ? 'gemini' : 'unconfigured',
    fallbackConfigured: geminiConfigured,
    groqConfigured,
    geminiConfigured
  };

  try {
    const rpcResp = await fetchWithTimeout(
      fetchImpl,
      `${url}/rest/v1/rpc/admin_get_dashboard_overview`,
      {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${verification.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ p_days: days })
      },
      timeoutMs
    );

    if (!rpcResp.ok) {
      const errText = await rpcResp.text().catch(() => '');
      if (
        rpcResp.status === 404 ||
        /PGRST202|42883|42P01|could not find the function/i.test(errText)
      ) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error:
              'Supabase admin telemetry RPCs (20261201_admin_role_rbac.sql) are not installed on this database yet.'
          }
        };
      }

      if (rpcResp.status === 401 || rpcResp.status === 403) {
        return {
          status: 403,
          body: {
            code: 'forbidden',
            error: 'Administrator privileges could not be confirmed by the database.'
          }
        };
      }

      return {
        status: 502,
        body: {
          code: 'database_error',
          error: 'Failed to load live dashboard metrics from Supabase.'
        }
      };
    }

    const overview = (await rpcResp.json()) as Record<string, unknown>;
    return {
      status: 200,
      body: {
        ...overview,
        aiStatus,
        connection: {
          supabaseConnected: true,
          verificationSource: verification.admin.verificationSource,
          serviceRoleConfigured: Boolean(verification.config.serviceRoleKey)
        }
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: isAbort
          ? 'Timed out while loading live Supabase metrics.'
          : 'Unable to reach Supabase database right now.'
      }
    };
  }
}

export async function handleAdminUsersRequest(
  params: {
    search?: unknown;
    page?: unknown;
    pageSize?: unknown;
  },
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: {
        error: verification.error || 'Administrator authorization failed.',
        code: verification.code
      }
    };
  }

  const search = typeof params.search === 'string' ? params.search.trim().slice(0, 120) : '';
  const page = parsePositiveInt(params.page, 1, 10000);
  const pageSize = parsePositiveInt(params.pageSize, 20, 50);

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const { url, anonKey } = verification.config;

  try {
    const rpcResp = await fetchWithTimeout(
      fetchImpl,
      `${url}/rest/v1/rpc/admin_list_users`,
      {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${verification.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          p_search: search,
          p_page: page,
          p_page_size: pageSize
        })
      },
      timeoutMs
    );

    if (!rpcResp.ok) {
      const errText = await rpcResp.text().catch(() => '');
      if (
        rpcResp.status === 404 ||
        /PGRST202|42883|42P01|could not find the function/i.test(errText)
      ) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error:
              'Supabase admin user-directory RPC (20261201_admin_role_rbac.sql) is not installed on this database yet.'
          }
        };
      }

      if (rpcResp.status === 401 || rpcResp.status === 403) {
        return {
          status: 403,
          body: {
            code: 'forbidden',
            error: 'Administrator privileges could not be confirmed by the database.'
          }
        };
      }

      return {
        status: 502,
        body: {
          code: 'database_error',
          error: 'Failed to load user records from Supabase.'
        }
      };
    }

    const payload = (await rpcResp.json()) as Record<string, unknown>;
    return {
      status: 200,
      body: payload
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: isAbort
          ? 'Timed out while loading users from Supabase.'
          : 'Unable to reach Supabase database right now.'
      }
    };
  }
}
