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
  viteSupabaseUrl?: string;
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
  id?: string;
  user_id?: string;
  email?: string;
  role?: string;
  is_active?: boolean;
}

export type OwnerDiagnosticCode =
  | 'OWNER_ROLE_MISSING'
  | 'ADMIN_DIRECTORY_RECORD_MISSING'
  | 'ADMIN_ACCOUNT_INACTIVE'
  | 'ADMIN_ROLE_MISMATCH'
  | 'OWNER_EMAIL_UNCONFIRMED'
  | 'SUPABASE_PROJECT_MISMATCH';

interface AdminStatusRpcResult {
  is_admin?: boolean;
  role?: string | null;
  email?: string | null;
  user_id?: string | null;
  app_metadata_role?: string | null;
  verified_at?: string | null;
  diagnostic_code?: string | null;
}

export interface SupabaseServerCredentials {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

interface ResolvedSupabaseAdminConfig {
  config: SupabaseServerCredentials | null;
  projectMismatch?: {
    serverOrigin: string;
    clientOrigin: string;
  };
}

function parseValidHttpOrigin(rawUrl: string): string | null {
  if (!rawUrl || rawUrl.includes('your-project-ref')) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.hostname === 'placeholder.supabase.co') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveSupabaseAdminServerConfig(
  deps: AdminAuthDeps = {}
): ResolvedSupabaseAdminConfig {
  const explicitServerUrl = deps.supabaseUrl !== undefined;
  const serverEnvUrl = cleanEnvValue(
    explicitServerUrl ? deps.supabaseUrl : process.env.SUPABASE_URL
  );
  const viteEnvUrl = cleanEnvValue(
    deps.viteSupabaseUrl !== undefined ? deps.viteSupabaseUrl : process.env.VITE_SUPABASE_URL
  );

  const serverOrigin = parseValidHttpOrigin(serverEnvUrl);
  const viteOrigin = parseValidHttpOrigin(viteEnvUrl);

  if (
    (!explicitServerUrl || deps.viteSupabaseUrl !== undefined) &&
    serverOrigin &&
    viteOrigin &&
    serverOrigin !== viteOrigin
  ) {
    return {
      config: null,
      projectMismatch: {
        serverOrigin,
        clientOrigin: viteOrigin
      }
    };
  }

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

  const validOrigin = parseValidHttpOrigin(url);
  if (!validOrigin || !effectiveAnonKey) return { config: null };

  return {
    config: {
      url: validOrigin,
      anonKey: effectiveAnonKey,
      serviceRoleKey: effectiveServiceKey
    }
  };
}

export function getSupabaseAdminServerConfig(
  deps: AdminAuthDeps = {}
): SupabaseServerCredentials | null {
  return resolveSupabaseAdminServerConfig(deps).config;
}

function logAdminAuthDiagnostic(details: {
  event: 'admin_auth_denied' | 'admin_auth_misconfigured' | 'admin_auth_unauthorized';
  reasonCode: string;
  isDesignatedOwner?: boolean;
  userId?: string;
  emailConfirmed?: boolean;
  appRoleState?: 'missing' | 'super_admin' | 'other';
  directoryCheckMode?: 'service_role' | 'rpc_and_rls' | 'none';
  extra?: Record<string, string | boolean | number | null>;
}): void {
  const maskedUserId = details.userId ? `${details.userId.slice(0, 8)}...` : null;
  console.warn(
    '[OVELIS admin-auth]',
    JSON.stringify({
      event: details.event,
      reasonCode: details.reasonCode,
      isDesignatedOwner: Boolean(details.isDesignatedOwner),
      userIdMasked: maskedUserId,
      emailConfirmed: details.emailConfirmed ?? null,
      appRoleState: details.appRoleState ?? null,
      directoryCheckMode: details.directoryCheckMode ?? null,
      ...(details.extra ?? {}),
      timestamp: new Date().toISOString()
    })
  );
}

function extractJwtIssuerOriginForLog(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8');
    const claims = JSON.parse(decoded) as { iss?: unknown };
    if (typeof claims?.iss !== 'string') return null;
    return parseValidHttpOrigin(claims.iss);
  } catch {
    return null;
  }
}

const KNOWN_OWNER_DIAGNOSTIC_CODES = new Set<string>([
  'OWNER_ROLE_MISSING',
  'ADMIN_DIRECTORY_RECORD_MISSING',
  'ADMIN_ACCOUNT_INACTIVE',
  'ADMIN_ROLE_MISMATCH',
  'OWNER_EMAIL_UNCONFIRMED',
  'SUPABASE_PROJECT_MISMATCH'
]);

function diagnosticMessageForOwnerCode(code: OwnerDiagnosticCode): string {
  switch (code) {
    case 'OWNER_EMAIL_UNCONFIRMED':
      return 'Owner account requires a confirmed, active email address in Supabase Auth.';
    case 'OWNER_ROLE_MISSING':
      return 'Owner Auth account is missing trusted app_metadata.role = "super_admin". Sync owner privileges on the server and sign in again.';
    case 'ADMIN_DIRECTORY_RECORD_MISSING':
      return 'Owner Auth user ID is not registered in public.admin_users. Run owner provisioning or migration 20261201_admin_role_rbac.sql.';
    case 'ADMIN_ACCOUNT_INACTIVE':
      return 'Owner record in public.admin_users is marked inactive (is_active = false).';
    case 'ADMIN_ROLE_MISMATCH':
      return 'Owner privileges do not match required super_admin role across Auth app_metadata and public.admin_users.';
    case 'SUPABASE_PROJECT_MISMATCH':
      return 'Server SUPABASE_URL and client VITE_SUPABASE_URL point to different Supabase projects.';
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
  const resolvedConfig = resolveSupabaseAdminServerConfig(deps);

  if (resolvedConfig.projectMismatch) {
    logAdminAuthDiagnostic({
      event: 'admin_auth_misconfigured',
      reasonCode: 'SUPABASE_PROJECT_MISMATCH',
      extra: {
        serverOrigin: resolvedConfig.projectMismatch.serverOrigin,
        clientOrigin: resolvedConfig.projectMismatch.clientOrigin
      }
    });
    return {
      authorized: false,
      status: 503,
      code: 'SUPABASE_PROJECT_MISMATCH',
      error: diagnosticMessageForOwnerCode('SUPABASE_PROJECT_MISMATCH')
    };
  }

  const cfg = resolvedConfig.config;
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
      const tokenIssuerOrigin = extractJwtIssuerOriginForLog(token);
      const tokenProjectMismatch =
        Boolean(tokenIssuerOrigin) &&
        !tokenIssuerOrigin!.startsWith(cfg.url);
      logAdminAuthDiagnostic({
        event: 'admin_auth_unauthorized',
        reasonCode: tokenProjectMismatch ? 'SUPABASE_PROJECT_MISMATCH' : 'unauthorized',
        extra: {
          authStatus: userResp.status,
          tokenProjectMismatch
        }
      });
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
  const isDesignatedOwner = userEmail === OFFICIAL_ADMIN_EMAIL;

  const rawAppRole =
    typeof authUser?.app_metadata?.role === 'string' ? authUser.app_metadata.role.trim() : '';
  const appRoleState: 'missing' | 'super_admin' | 'other' = !rawAppRole
    ? 'missing'
    : rawAppRole === 'super_admin'
      ? 'super_admin'
      : 'other';

  if (!userId || !userEmail) {
    return {
      authorized: false,
      status: 401,
      code: 'unauthorized',
      error: 'Authenticated user record is incomplete. Please sign in again.'
    };
  }

  if (authUser.deleted_at || !isConfirmed || isUserCurrentlyBanned(authUser.banned_until)) {
    const code = isDesignatedOwner ? 'OWNER_EMAIL_UNCONFIRMED' : 'forbidden';
    logAdminAuthDiagnostic({
      event: 'admin_auth_denied',
      reasonCode: code,
      isDesignatedOwner,
      userId,
      emailConfirmed: isConfirmed,
      appRoleState
    });
    return {
      authorized: false,
      status: 403,
      code,
      error: isDesignatedOwner
        ? diagnosticMessageForOwnerCode('OWNER_EMAIL_UNCONFIRMED')
        : 'Administrator access requires a confirmed, active account.'
    };
  }

  // Strictly block ordinary (non-owner) users without exposing internal diagnostic details.
  if (!isDesignatedOwner) {
    logAdminAuthDiagnostic({
      event: 'admin_auth_denied',
      reasonCode: 'forbidden',
      isDesignatedOwner: false,
      userId,
      emailConfirmed: isConfirmed,
      appRoleState
    });
    return {
      authorized: false,
      status: 403,
      code: 'forbidden',
      error:
        'Access denied. Only an authorized OVELIS owner administrator with trusted super_admin role can access /admin.'
    };
  }

  // Strictly require trusted app_metadata.role === 'super_admin' (never trust user_metadata).
  const appRole = normalizeTrustedSuperAdminRole(rawAppRole);
  if (appRole !== 'super_admin') {
    const ownerCode: OwnerDiagnosticCode =
      appRoleState === 'missing' ? 'OWNER_ROLE_MISSING' : 'ADMIN_ROLE_MISMATCH';
    logAdminAuthDiagnostic({
      event: 'admin_auth_denied',
      reasonCode: ownerCode,
      isDesignatedOwner: true,
      userId,
      emailConfirmed: isConfirmed,
      appRoleState
    });
    return {
      authorized: false,
      status: 403,
      code: ownerCode,
      error: diagnosticMessageForOwnerCode(ownerCode)
    };
  }

  let schemaMissing = false;

  const evaluateDirectoryRow = (row: AdminUserRow | undefined): VerifyAdminResult | null => {
    if (!row) {
      return {
        authorized: false,
        status: 403,
        code: 'ADMIN_DIRECTORY_RECORD_MISSING',
        error: diagnosticMessageForOwnerCode('ADMIN_DIRECTORY_RECORD_MISSING')
      };
    }
    if (row.is_active !== true) {
      return {
        authorized: false,
        status: 403,
        code: 'ADMIN_ACCOUNT_INACTIVE',
        error: diagnosticMessageForOwnerCode('ADMIN_ACCOUNT_INACTIVE')
      };
    }
    const rowEmail = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
    if (row.role !== 'super_admin' || rowEmail !== OFFICIAL_ADMIN_EMAIL) {
      return {
        authorized: false,
        status: 403,
        code: 'ADMIN_ROLE_MISMATCH',
        error: diagnosticMessageForOwnerCode('ADMIN_ROLE_MISMATCH')
      };
    }
    return null;
  };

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
        const denial = evaluateDirectoryRow(row);
        if (!denial) {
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

        logAdminAuthDiagnostic({
          event: 'admin_auth_denied',
          reasonCode: denial.code,
          isDesignatedOwner: true,
          userId,
          emailConfirmed: isConfirmed,
          appRoleState,
          directoryCheckMode: 'service_role'
        });
        return denial;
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

      if (
        (rpcUserId && rpcUserId !== userId) ||
        (typeof payload?.role === 'string' && payload.role && payload.role !== 'super_admin')
      ) {
        logAdminAuthDiagnostic({
          event: 'admin_auth_denied',
          reasonCode: 'ADMIN_ROLE_MISMATCH',
          isDesignatedOwner: true,
          userId,
          emailConfirmed: isConfirmed,
          appRoleState,
          directoryCheckMode: 'rpc_and_rls'
        });
        return {
          authorized: false,
          status: 403,
          code: 'ADMIN_ROLE_MISMATCH',
          error: diagnosticMessageForOwnerCode('ADMIN_ROLE_MISMATCH')
        };
      }

      if (payload?.diagnostic_code && KNOWN_OWNER_DIAGNOSTIC_CODES.has(payload.diagnostic_code)) {
        const diagCode = payload.diagnostic_code as OwnerDiagnosticCode;
        logAdminAuthDiagnostic({
          event: 'admin_auth_denied',
          reasonCode: diagCode,
          isDesignatedOwner: true,
          userId,
          emailConfirmed: isConfirmed,
          appRoleState,
          directoryCheckMode: 'rpc_and_rls'
        });
        return {
          authorized: false,
          status: 403,
          code: diagCode,
          error: diagnosticMessageForOwnerCode(diagCode)
        };
      }

      // Inspect owner's own public.admin_users row (permitted by admin_users_select_own RLS policy)
      // so legacy RPC deployments still surface the exact directory diagnostic code.
      try {
        const ownRowResp = await fetchWithTimeout(
          fetchImpl,
          `${cfg.url}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id,email,role,is_active&limit=1`,
          {
            method: 'GET',
            headers: {
              apikey: cfg.anonKey,
              Authorization: `Bearer ${token}`,
              Accept: 'application/json'
            }
          },
          timeoutMs
        );
        if (ownRowResp.ok) {
          const ownRows = (await ownRowResp.json()) as AdminUserRow[];
          const denial = evaluateDirectoryRow(Array.isArray(ownRows) ? ownRows[0] : undefined);
          if (denial) {
            logAdminAuthDiagnostic({
              event: 'admin_auth_denied',
              reasonCode: denial.code,
              isDesignatedOwner: true,
              userId,
              emailConfirmed: isConfirmed,
              appRoleState,
              directoryCheckMode: 'rpc_and_rls'
            });
            return denial;
          }
        }
      } catch {
        // Fall through to generic mismatch diagnostic below
      }

      logAdminAuthDiagnostic({
        event: 'admin_auth_denied',
        reasonCode: 'ADMIN_ROLE_MISMATCH',
        isDesignatedOwner: true,
        userId,
        emailConfirmed: isConfirmed,
        appRoleState,
        directoryCheckMode: 'rpc_and_rls'
      });
      return {
        authorized: false,
        status: 403,
        code: 'ADMIN_ROLE_MISMATCH',
        error: diagnosticMessageForOwnerCode('ADMIN_ROLE_MISMATCH')
      };
    }

    const rpcErrText = await rpcResp.text().catch(() => '');
    if (
      rpcResp.status === 404 ||
      /PGRST202|42883|42P01|could not find the function/i.test(rpcErrText)
    ) {
      schemaMissing = true;
    } else if (rpcResp.status === 401 || rpcResp.status === 403) {
      logAdminAuthDiagnostic({
        event: 'admin_auth_denied',
        reasonCode: 'ADMIN_ROLE_MISMATCH',
        isDesignatedOwner: true,
        userId,
        emailConfirmed: isConfirmed,
        appRoleState,
        directoryCheckMode: 'rpc_and_rls',
        extra: { rpcStatus: rpcResp.status }
      });
      return {
        authorized: false,
        status: 403,
        code: 'ADMIN_ROLE_MISMATCH',
        error: 'Administrator role verification failed at database RPC.'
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
    logAdminAuthDiagnostic({
      event: 'admin_auth_misconfigured',
      reasonCode: 'admin_schema_missing',
      isDesignatedOwner: true,
      userId,
      emailConfirmed: isConfirmed,
      appRoleState
    });
    return {
      authorized: false,
      status: 503,
      code: 'admin_schema_missing',
      error:
        'Supabase admin RBAC migration (20261201_admin_role_rbac.sql) must be applied to enable server-side admin verification.'
    };
  }

  logAdminAuthDiagnostic({
    event: 'admin_auth_denied',
    reasonCode: 'ADMIN_DIRECTORY_RECORD_MISSING',
    isDesignatedOwner: true,
    userId,
    emailConfirmed: isConfirmed,
    appRoleState
  });
  return {
    authorized: false,
    status: 403,
    code: 'ADMIN_DIRECTORY_RECORD_MISSING',
    error: diagnosticMessageForOwnerCode('ADMIN_DIRECTORY_RECORD_MISSING')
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

    // Reconcile any pre-existing admin_users row for the owner email whose user_id
    // differs from the active Auth user ID so idx_admin_users_email_lower never conflicts.
    let directorySynced = false;
    const existingOwnerLookup = await fetchWithTimeout(
      fetchImpl,
      `${cfg.url}/rest/v1/admin_users?email=ilike.${encodeURIComponent(OFFICIAL_ADMIN_EMAIL)}&select=id,user_id&limit=1`,
      { method: 'GET', headers: serviceHeaders },
      timeoutMs
    ).catch(() => null);

    if (existingOwnerLookup?.ok) {
      const existingRows = (await existingOwnerLookup.json().catch(() => [])) as AdminUserRow[];
      const existingRow = Array.isArray(existingRows) ? existingRows[0] : undefined;
      if (existingRow?.id && existingRow.user_id && existingRow.user_id !== matchedUser.id) {
        const patchResp = await fetchWithTimeout(
          fetchImpl,
          `${cfg.url}/rest/v1/admin_users?id=eq.${encodeURIComponent(existingRow.id)}`,
          {
            method: 'PATCH',
            headers: {
              ...serviceHeaders,
              Prefer: 'return=minimal'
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
        if (!patchResp.ok) {
          return {
            status: 502,
            body: {
              synced: false,
              code: 'admin_directory_upsert_failed',
              error: 'Auth metadata updated, but stale public.admin_users row could not be reconciled.'
            }
          };
        }
        directorySynced = true;
      }
    }

    if (!directorySynced) {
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

    const emailConfirmed = Boolean(matchedUser.email_confirmed_at || matchedUser.confirmed_at);
    return {
      status: 200,
      body: {
        synced: true,
        userId: matchedUser.id,
        email: OFFICIAL_ADMIN_EMAIL,
        role: 'super_admin',
        emailConfirmed,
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
