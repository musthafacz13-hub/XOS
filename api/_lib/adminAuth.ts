export const DEFAULT_AUTH_TIMEOUT_MS = 6000;

export function extractBearerToken(authHeader?: string | string[]): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(raw.trim());
  return match ? match[1] : null;
}

function cleanEnvValue(value?: string): string {
  const trimmed = (value ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export const OFFICIAL_ADMIN_EMAIL = 'muhammedmusthafalinkdin@gmail.com';

export type AdminRole = 'super_admin';

export interface VerifiedAdminIdentity {
  userId: string;
  email: string;
  role: AdminRole;
  appMetadataRole: string;
  verificationSource: 'server_directory' | 'database_rpc';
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
  deleted_at?: string | null;
  app_metadata?: Record<string, unknown>;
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
  app_metadata_role?: string | null;
  verified_at?: string | null;
}

export interface SupabaseServerCredentials {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

export function getSupabaseAdminServerConfig(
  deps: AdminAuthDeps = {}
): SupabaseServerCredentials | null {
  const url = cleanEnvValue(
    deps.supabaseUrl ?? process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  );
  const anonKey = cleanEnvValue(
    deps.supabaseAnonKey ?? process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY
  );
  const serviceRoleKey = cleanEnvValue(
    deps.supabaseServiceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const effectiveServiceKey =
    serviceRoleKey && !serviceRoleKey.includes('your-service-role-key')
      ? serviceRoleKey
      : undefined;

  // Allow server verification when SUPABASE_URL + (ANON_KEY or SERVICE_ROLE_KEY) are present
  const effectiveAnonKey =
    anonKey && !anonKey.includes('your-anon-public-key')
      ? anonKey
      : effectiveServiceKey || '';

  if (!url || !effectiveAnonKey) return null;
  if (url.includes('your-project-ref')) {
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
      anonKey: effectiveAnonKey,
      serviceRoleKey: effectiveServiceKey
    };
  } catch {
    return null;
  }
}

function normalizeTrustedSuperAdminRole(value: unknown): AdminRole | null {
  return value === 'super_admin' ? 'super_admin' : null;
}

function isUserCurrentlyBanned(bannedUntil?: string | null): boolean {
  if (!bannedUntil) return false;
  const ts = Date.parse(bannedUntil);
  return Number.isFinite(ts) && ts > Date.now();
}

function isValidBearerTokenShape(token: string): boolean {
  if (!token || token.length > 8192) return false;
  return !/[\s\r\n\0]/.test(token);
}

export async function fetchWithTimeout(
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
  if (!token || !isValidBearerTokenShape(token)) {
    return {
      authorized: false,
      status: 401,
      code: 'unauthorized',
      error: 'Authentication required to access the OVELIS Admin Console.'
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

  if (authUser.deleted_at || !isConfirmed || isUserCurrentlyBanned(authUser.banned_until)) {
    return {
      authorized: false,
      status: 403,
      code: 'forbidden',
      error: 'Administrator access requires a confirmed, active account.'
    };
  }

  // Strictly require BOTH the designated owner email AND trusted app_metadata.role === 'super_admin'
  // (never trust user_metadata or client-only checks).
  const appRole = normalizeTrustedSuperAdminRole(authUser.app_metadata?.role);
  if (userEmail !== OFFICIAL_ADMIN_EMAIL || appRole !== 'super_admin') {
    return {
      authorized: false,
      status: 403,
      code: 'forbidden',
      error:
        'Access denied. Only an authorized OVELIS owner administrator with trusted super_admin role can access /admin.'
    };
  }

  let schemaMissing = false;

  // 1. Primary server-side directory check via SUPABASE_SERVICE_ROLE_KEY (when configured)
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
        const rowEmail = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
        if (
          row &&
          row.is_active === true &&
          row.role === 'super_admin' &&
          rowEmail === OFFICIAL_ADMIN_EMAIL
        ) {
          return {
            authorized: true,
            status: 200,
            code: 'authorized',
            token,
            config: cfg,
            admin: {
              userId,
              email: userEmail,
              role: 'super_admin',
              appMetadataRole: 'super_admin',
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
          error: 'This account is not active as super_admin in the server admin directory.'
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
      // Fall through to PostgreSQL RPC verification
    }
  }

  // 2. Authoritative PostgreSQL SECURITY DEFINER RPC using the verified user JWT (checks auth.uid())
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
      const rpcEmail =
        typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
      const rpcUserId = typeof payload?.user_id === 'string' ? payload.user_id.trim() : '';
      if (
        payload?.is_admin === true &&
        payload?.role === 'super_admin' &&
        payload?.app_metadata_role === 'super_admin' &&
        rpcEmail === OFFICIAL_ADMIN_EMAIL &&
        rpcUserId === userId
      ) {
        return {
          authorized: true,
          status: 200,
          code: 'authorized',
          token,
          config: cfg,
          admin: {
            userId,
            email: userEmail,
            role: 'super_admin',
            appMetadataRole: 'super_admin',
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
        error: 'This account does not have active OVELIS super_admin privileges.'
      };
    }

    const rpcErrText = await rpcResp.text().catch(() => '');
    if (
      rpcResp.status === 404 ||
      /PGRST202|42883|42P01|could not find the function/i.test(rpcErrText)
    ) {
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

  if (schemaMissing) {
    return {
      authorized: false,
      status: 503,
      code: 'admin_schema_missing',
      error:
        'Supabase admin RBAC migration (20261201_admin_role_rbac.sql) must be applied to enable server-side admin verification.'
    };
  }

  return {
    authorized: false,
    status: 403,
    code: 'forbidden',
    error: 'This account does not have OVELIS super_admin privileges.'
  };
}

/**
 * Server-only helper using Supabase Auth Admin API (service_role) to synchronize
 * trusted `app_metadata.role = 'super_admin'` and `public.admin_users` for the
 * designated owner admin without overwriting existing user_metadata or creating duplicates.
 */
export async function syncOwnerAdminViaAuthAdminApi(
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const cfg = getSupabaseAdminServerConfig(deps);
  if (!cfg || !cfg.serviceRoleKey) {
    return {
      status: 503,
      body: {
        synced: false,
        code: 'service_role_unconfigured',
        error: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required on the server.'
      }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: cfg.serviceRoleKey,
    Authorization: `Bearer ${cfg.serviceRoleKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };

  try {
    let matchedUser: SupabaseAuthUserResponse | null = null;
    for (let page = 1; page <= 10; page += 1) {
      const listResp = await fetchWithTimeout(
        fetchImpl,
        `${cfg.url}/auth/v1/admin/users?page=${page}&per_page=200`,
        { method: 'GET', headers: serviceHeaders },
        timeoutMs
      );
      if (!listResp.ok) {
        return {
          status: 502,
          body: {
            synced: false,
            code: 'auth_admin_api_error',
            error: 'Failed to query Supabase Auth Admin API.'
          }
        };
      }

      const payload = (await listResp.json()) as
        | { users?: SupabaseAuthUserResponse[] }
        | SupabaseAuthUserResponse[];
      const users = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.users)
          ? payload.users
          : [];

      const found = users.find(
        (u) =>
          typeof u?.email === 'string' &&
          u.email.trim().toLowerCase() === OFFICIAL_ADMIN_EMAIL &&
          !u.deleted_at
      );
      if (found) {
        matchedUser = found;
        break;
      }
      if (users.length < 200) break;
    }

    if (!matchedUser?.id) {
      return {
        status: 404,
        body: {
          synced: false,
          code: 'owner_user_not_found',
          error: `Owner user ${OFFICIAL_ADMIN_EMAIL} has not signed up in Supabase Auth yet.`
        }
      };
    }

    const nextAppMetadata = {
      ...(matchedUser.app_metadata && typeof matchedUser.app_metadata === 'object'
        ? matchedUser.app_metadata
        : {}),
      role: 'super_admin'
    };

    const updateResp = await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/auth/v1/admin/users/${encodeURIComponent(matchedUser.id)}`,
      {
        method: 'PUT',
        headers: serviceHeaders,
        body: JSON.stringify({ app_metadata: nextAppMetadata })
      },
      timeoutMs
    );

    if (!updateResp.ok) {
      return {
        status: 502,
        body: {
          synced: false,
          code: 'auth_admin_update_failed',
          error: 'Failed to update trusted app_metadata via Supabase Auth Admin API.'
        }
      };
    }

    const upsertResp = await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/rest/v1/admin_users?on_conflict=user_id`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders,
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          user_id: matchedUser.id,
          email: OFFICIAL_ADMIN_EMAIL,
          role: 'super_admin',
          is_active: true,
          assigned_by: 'auth_admin_api'
        })
      },
      timeoutMs
    );

    if (!upsertResp.ok) {
      return {
        status: 502,
        body: {
          synced: false,
          code: 'admin_directory_upsert_failed',
          error: 'Auth metadata updated, but public.admin_users could not be updated.'
        }
      };
    }

    await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/rest/v1/admin_audit_logs`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders,
          Prefer: 'return=minimal'
        },
        body: JSON.stringify({
          actor_user_id: matchedUser.id,
          actor_email: OFFICIAL_ADMIN_EMAIL,
          action: 'owner_super_admin_synced',
          target_type: 'auth_user',
          target_id: matchedUser.id,
          metadata: { role: 'super_admin', source: 'auth_admin_api' }
        })
      },
      timeoutMs
    ).catch(() => undefined);

    return {
      status: 200,
      body: {
        synced: true,
        userId: matchedUser.id,
        email: OFFICIAL_ADMIN_EMAIL,
        role: 'super_admin',
        sessionRefreshRequired: true
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        synced: false,
        code: isAbort ? 'auth_timeout' : 'auth_unavailable',
        error: 'Unable to complete Auth Admin API synchronization.'
      }
    };
  }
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

export function isMissingSchemaErrorText(status: number, text: string): boolean {
  return status === 404 || /PGRST202|PGRST205|42883|42P01|could not find|does not exist/i.test(text);
}

export async function recordAdminAuditEvent(params: {
  config: SupabaseServerCredentials;
  token: string;
  admin: VerifiedAdminIdentity;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ recorded: boolean; logId: string | null }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const { url, anonKey, serviceRoleKey } = params.config;
  const cleanAction = params.action.trim().slice(0, 120);
  const cleanTargetType = (params.targetType ?? '').trim().slice(0, 80);
  const cleanTargetId = (params.targetId ?? '').trim().slice(0, 160);
  const metadata = params.metadata ?? {};

  try {
    if (serviceRoleKey) {
      const insertResp = await fetchWithTimeout(
        fetchImpl,
        `${url}/rest/v1/admin_audit_logs`,
        {
          method: 'POST',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation'
          },
          body: JSON.stringify({
            actor_user_id: params.admin.userId,
            actor_email: params.admin.email,
            action: cleanAction,
            target_type: cleanTargetType,
            target_id: cleanTargetId,
            metadata
          })
        },
        timeoutMs
      );
      if (insertResp.ok) {
        const inserted = (await insertResp.json().catch(() => [])) as Array<{ id?: string }>;
        return { recorded: true, logId: inserted?.[0]?.id ?? null };
      }
    }

    const resp = await fetchWithTimeout(
      fetchImpl,
      `${url}/rest/v1/rpc/log_admin_event`,
      {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${params.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          p_action: cleanAction,
          p_target_type: cleanTargetType,
          p_target_id: cleanTargetId,
          p_metadata: metadata
        })
      },
      timeoutMs
    );
    if (!resp.ok) return { recorded: false, logId: null };
    const logId = (await resp.json().catch(() => null)) as string | null;
    return { recorded: true, logId };
  } catch {
    return { recorded: false, logId: null };
  }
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
      `${url}/rest/v1/admin_audit_logs?select=id,actor_user_id,actor_email,action,target_type,target_id,metadata,created_at&order=created_at.desc&limit=50`,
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
      const errText = await resp.text().catch(() => '');
      if (isMissingSchemaErrorText(resp.status, errText)) {
        return {
          status: 503,
          body: {
            logs: [],
            schemaReady: false,
            code: 'admin_schema_missing',
            error: 'Admin audit logs table is not ready yet. Apply migration 20261201_admin_role_rbac.sql.'
          }
        };
      }
      return {
        status: 502,
        body: {
          error: 'Failed to load admin audit logs from Supabase.',
          code: 'database_error'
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
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        error: isAbort
          ? 'Timed out while loading admin audit logs.'
          : 'Unable to reach Supabase audit logs right now.',
        code: isAbort ? 'database_timeout' : 'database_unavailable'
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
  const { url, anonKey, serviceRoleKey } = verification.config;

  try {
    if (serviceRoleKey) {
      const insertResp = await fetchWithTimeout(
        fetchImpl,
        `${url}/rest/v1/admin_audit_logs`,
        {
          method: 'POST',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation'
          },
          body: JSON.stringify({
            actor_user_id: verification.admin.userId,
            actor_email: verification.admin.email,
            action: rawAction,
            target_type: targetType,
            target_id: targetId,
            metadata
          })
        },
        timeoutMs
      );

      if (insertResp.ok) {
        const inserted = (await insertResp.json().catch(() => [])) as Array<{ id?: string }>;
        return {
          status: 201,
          body: {
            recorded: true,
            logId: inserted?.[0]?.id ?? null
          }
        };
      }
    }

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
