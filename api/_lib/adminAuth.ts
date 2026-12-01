import { DEFAULT_AUTH_TIMEOUT_MS, extractBearerToken } from './aiHandler.js';

export type AdminRole = 'super_admin' | 'admin';

export interface VerifiedAdminIdentity {
  userId: string;
  email: string;
  role: AdminRole;
  verificationSource: 'server_directory' | 'database_rpc' | 'auth_metadata';
  verifiedAt: string;
  lastSignInAt?: string | null;
}

export interface AdminHandlerResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface AdminAuthDeps {
  fetchImpl?: typeof fetch;
  authTimeoutMs?: number;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey?: string;
}

interface SupabaseAuthUserResponse {
  id?: string;
  email?: string;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  banned_until?: string | null;
  app_metadata?: {
    role?: unknown;
    is_admin?: unknown;
    provider?: unknown;
  };
}

interface AdminUserRow {
  user_id?: string;
  email?: string;
  role?: string;
  is_active?: boolean;
}

interface AdminStatusRpcResult {
  is_admin?: boolean;
  role?: string | null;
  email?: string | null;
  user_id?: string | null;
  verified_at?: string | null;
}

interface SupabaseServerCredentials {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

function getSupabaseAdminServerConfig(deps: AdminAuthDeps = {}): SupabaseServerCredentials | null {
  const url = (
    deps.supabaseUrl ??
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const anonKey = (
    deps.supabaseAnonKey ??
    process.env.SUPABASE_ANON_KEY ??
    process.env.VITE_SUPABASE_ANON_KEY ??
    ''
  ).trim();
  const serviceRoleKey = (
    deps.supabaseServiceRoleKey ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    ''
  ).trim();

  if (!url || !anonKey) return null;
  if (url.includes('your-project-ref') || anonKey.includes('your-anon-public-key')) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.hostname === 'placeholder.supabase.co') {
      return null;
    }
    return {
      url: parsed.origin,
      anonKey,
      serviceRoleKey:
        serviceRoleKey && !serviceRoleKey.includes('your-service-role-key')
          ? serviceRoleKey
          : undefined
    };
  } catch {
    return null;
  }
}

function normalizeAdminRole(value: unknown): AdminRole | null {
  if (value === 'super_admin' || value === 'admin') {
    return value;
  }
  return null;
}

function isUserCurrentlyBanned(bannedUntil?: string | null): boolean {
  if (!bannedUntil) return false;
  const ts = Date.parse(bannedUntil);
  return Number.isFinite(ts) && ts > Date.now();
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface VerifyAdminResult {
  authorized: boolean;
  status: number;
  code: string;
  error?: string;
  admin?: VerifiedAdminIdentity;
  token?: string;
  config?: SupabaseServerCredentials;
}

export async function verifyAdminRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<VerifyAdminResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const cfg = getSupabaseAdminServerConfig(deps);

  if (!cfg) {
    return {
      authorized: false,
      status: 503,
      code: 'supabase_unconfigured',
      error: 'Supabase authentication is not configured on this server.'
    };
  }

  const token = extractBearerToken(authHeader);
  if (!token) {
    return {
      authorized: false,
      status: 401,
      code: 'unauthorized',
      error: 'Sign in with your OVELIS Administrator account to access the admin console.'
    };
  }

  let authUser: SupabaseAuthUserResponse;
  try {
    const userResp = await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/auth/v1/user`,
      {
        method: 'GET',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${token}`
        }
      },
      timeoutMs
    );

    if (!userResp.ok) {
      return {
        authorized: false,
        status: 401,
        code: 'unauthorized',
        error: 'Your session is invalid or has expired. Please sign in again.'
      };
    }

    authUser = (await userResp.json()) as SupabaseAuthUserResponse;
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      authorized: false,
      status: isAbort ? 504 : 503,
      code: isAbort ? 'auth_timeout' : 'auth_unavailable',
      error: isAbort
        ? 'Administrator session verification timed out. Please retry.'
        : 'Unable to reach Supabase authentication right now.'
    };
  }

  const userId = typeof authUser?.id === 'string' ? authUser.id.trim() : '';
  const userEmail = typeof authUser?.email === 'string' ? authUser.email.trim().toLowerCase() : '';
  const isConfirmed = Boolean(authUser?.email_confirmed_at || authUser?.confirmed_at);

  if (!userId || !userEmail) {
    return {
      authorized: false,
      status: 401,
      code: 'unauthorized',
      error: 'Authenticated user record is incomplete. Please sign in again.'
    };
  }

  if (!isConfirmed || isUserCurrentlyBanned(authUser.banned_until)) {
    return {
      authorized: false,
      status: 403,
      code: 'forbidden',
      error: 'Administrator access requires a confirmed, active account.'
    };
  }

  // 1. Primary server check via SUPABASE_SERVICE_ROLE_KEY (when configured on server)
  let schemaMissing = false;

  if (cfg.serviceRoleKey) {
    try {
      const restUrl = `${cfg.url}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id,email,role,is_active&limit=1`;
      const roleResp = await fetchWithTimeout(
        fetchImpl,
        restUrl,
        {
          method: 'GET',
          headers: {
            apikey: cfg.serviceRoleKey,
            Authorization: `Bearer ${cfg.serviceRoleKey}`,
            Accept: 'application/json'
          }
        },
        timeoutMs
      );

      if (roleResp.ok) {
        const rows = (await roleResp.json()) as AdminUserRow[];
        const row = Array.isArray(rows) ? rows[0] : undefined;
        const normalizedRole = normalizeAdminRole(row?.role);
        const rowEmail = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
        if (row && row.is_active === true && normalizedRole && rowEmail === userEmail) {
          return {
            authorized: true,
            status: 200,
            code: 'authorized',
            token,
            config: cfg,
            admin: {
              userId,
              email: userEmail,
              role: normalizedRole,
              verificationSource: 'server_directory',
              verifiedAt: new Date().toISOString(),
              lastSignInAt: authUser.last_sign_in_at ?? null
            }
          };
        }

        return {
          authorized: false,
          status: 403,
          code: 'forbidden',
          error: 'This account does not have OVELIS Administrator privileges.'
        };
      }

      if (roleResp.status === 404) {
        schemaMissing = true;
      } else {
        const errText = await roleResp.text().catch(() => '');
        if (/42P01|PGRST205|does not exist/i.test(errText)) {
          schemaMissing = true;
        }
      }
    } catch {
      // Fall through to RPC check
    }
  }

  // 2. Authoritative PostgreSQL SECURITY DEFINER RPC using the verified user JWT
  try {
    const rpcResp = await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/rest/v1/rpc/get_my_admin_status`,
      {
        method: 'POST',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: '{}'
      },
      timeoutMs
    );

    if (rpcResp.ok) {
      const payload = (await rpcResp.json()) as AdminStatusRpcResult;
      const role = normalizeAdminRole(payload?.role);
      const rpcEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : userEmail;
      if (payload?.is_admin === true && role && rpcEmail === userEmail) {
        return {
          authorized: true,
          status: 200,
          code: 'authorized',
          token,
          config: cfg,
          admin: {
            userId,
            email: userEmail,
            role,
            verificationSource: 'database_rpc',
            verifiedAt: payload.verified_at || new Date().toISOString(),
            lastSignInAt: authUser.last_sign_in_at ?? null
          }
        };
      }

      return {
        authorized: false,
        status: 403,
        code: 'forbidden',
        error: 'This account does not have OVELIS Administrator privileges.'
      };
    }

    const rpcErrText = await rpcResp.text().catch(() => '');
    if (rpcResp.status === 404 || /PGRST202|42883|42P01|could not find the function/i.test(rpcErrText)) {
      schemaMissing = true;
    } else if (rpcResp.status === 401 || rpcResp.status === 403) {
      return {
        authorized: false,
        status: 403,
        code: 'forbidden',
        error: 'Administrator role verification failed.'
      };
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    if (isAbort) {
      return {
        authorized: false,
        status: 504,
        code: 'auth_timeout',
        error: 'Administrator verification timed out. Please try again.'
      };
    }
  }

  // 3. Fallback ONLY when RBAC SQL schema is not yet initialized and Supabase server-only app_metadata carries role
  if (schemaMissing) {
    const appRole = normalizeAdminRole(authUser.app_metadata?.role);
    if (authUser.app_metadata?.is_admin === true && appRole) {
      return {
        authorized: true,
        status: 200,
        code: 'authorized',
        token,
        config: cfg,
        admin: {
          userId,
          email: userEmail,
          role: appRole,
          verificationSource: 'auth_metadata',
          verifiedAt: new Date().toISOString(),
          lastSignInAt: authUser.last_sign_in_at ?? null
        }
      };
    }

    return {
      authorized: false,
      status: 503,
      code: 'admin_schema_missing',
      error:
        'Supabase admin RBAC migration (20261201_admin_role_rbac.sql) has not been applied to this project yet.'
    };
  }

  return {
    authorized: false,
    status: 403,
    code: 'forbidden',
    error: 'This account does not have OVELIS Administrator privileges.'
  };
}

export async function handleAdminSessionRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin) {
    return {
      status: verification.status,
      body: {
        authorized: false,
        code: verification.code,
        error: verification.error || 'Administrator authorization failed.'
      }
    };
  }

  return {
    status: 200,
    body: {
      authorized: true,
      code: 'authorized',
      admin: verification.admin
    }
  };
}

export async function handleAdminAuditGetRequest(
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

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const { url, anonKey, serviceRoleKey } = verification.config;
  const authKey = serviceRoleKey || anonKey;
  const authBearer = serviceRoleKey || verification.token;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${url}/rest/v1/admin_audit_logs?select=id,actor_user_id,actor_email,action,target_type,target_id,metadata,created_at&order=created_at.desc&limit=25`,
      {
        method: 'GET',
        headers: {
          apikey: authKey,
          Authorization: `Bearer ${authBearer}`,
          Accept: 'application/json'
        }
      },
      timeoutMs
    );

    if (!resp.ok) {
      return {
        status: 200,
        body: {
          logs: [],
          schemaReady: false
        }
      };
    }

    const rows = (await resp.json()) as Array<Record<string, unknown>>;
    return {
      status: 200,
      body: {
        logs: Array.isArray(rows) ? rows : [],
        schemaReady: true
      }
    };
  } catch {
    return {
      status: 200,
      body: {
        logs: [],
        schemaReady: false
      }
    };
  }
}

export async function handleAdminAuditPostRequest(
  body: unknown,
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

  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawAction = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (!rawAction || rawAction.length > 120 || !/^[a-z0-9_.:-]+$/i.test(rawAction)) {
    return {
      status: 400,
      body: {
        error: 'Invalid audit action identifier.',
        code: 'invalid_request'
      }
    };
  }

  const targetType =
    typeof payload.targetType === 'string' ? payload.targetType.trim().slice(0, 80) : '';
  const targetId =
    typeof payload.targetId === 'string' ? payload.targetId.trim().slice(0, 160) : '';
  const metadata =
    payload.metadata && typeof payload.metadata === 'object' && !Array.isArray(payload.metadata)
      ? payload.metadata
      : {};

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const { url, anonKey } = verification.config;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${url}/rest/v1/rpc/log_admin_event`,
      {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${verification.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          p_action: rawAction,
          p_target_type: targetType,
          p_target_id: targetId,
          p_metadata: metadata
        })
      },
      timeoutMs
    );

    if (!resp.ok) {
      return {
        status: 202,
        body: {
          recorded: false,
          code: 'audit_skipped'
        }
      };
    }

    const logId = await resp.json().catch(() => null);
    return {
      status: 201,
      body: {
        recorded: true,
        logId
      }
    };
  } catch {
    return {
      status: 202,
      body: {
        recorded: false,
        code: 'audit_skipped'
      }
    };
  }
}
