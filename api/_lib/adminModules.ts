import {
  AdminAuthDeps,
  AdminHandlerResponse,
  DEFAULT_AUTH_TIMEOUT_MS,
  OFFICIAL_ADMIN_EMAIL,
  SupabaseServerCredentials,
  fetchWithTimeout,
  isMissingSchemaErrorText,
  recordAdminAuditEvent,
  verifyAdminRequest
} from './adminAuth.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function getReadAuth(cfg: SupabaseServerCredentials, userToken: string) {
  return {
    apikey: cfg.serviceRoleKey || cfg.anonKey,
    bearer: cfg.serviceRoleKey || userToken
  };
}

function requireServiceRoleForWrite(
  cfg: SupabaseServerCredentials
): AdminHandlerResponse | string {
  if (!cfg.serviceRoleKey) {
    return {
      status: 503,
      body: {
        code: 'service_role_unconfigured',
        error:
          'SUPABASE_SERVICE_ROLE_KEY is required on the server to perform administrative write operations.'
      }
    };
  }
  return cfg.serviceRoleKey;
}

// ============================================================================
// 1. ADMIN ACCOUNT & ROLE MANAGEMENT (/api/admin/roles)
// ============================================================================

export async function handleAdminRolesGetRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const auth = getReadAuth(verification.config, verification.token);

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_users?select=id,user_id,email,role,is_active,assigned_by,notes,created_at,updated_at&order=created_at.asc`,
      {
        method: 'GET',
        headers: {
          apikey: auth.apikey,
          Authorization: `Bearer ${auth.bearer}`,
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
            code: 'admin_schema_missing',
            error: 'admin_users table is not installed yet. Apply 20261201_admin_role_rbac.sql.'
          }
        };
      }
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to load admin accounts from Supabase.' }
      };
    }

    const rows = (await resp.json()) as Array<Record<string, unknown>>;
    return {
      status: 200,
      body: {
        admins: Array.isArray(rows) ? rows : [],
        ownerEmail: OFFICIAL_ADMIN_EMAIL,
        serviceRoleConfigured: Boolean(verification.config.serviceRoleKey)
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: isAbort ? 'Timed out loading admin accounts.' : 'Unable to reach Supabase right now.'
      }
    };
  }
}

export async function handleAdminRolesPostRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const requestedRole = typeof payload.role === 'string' ? payload.role.trim() : 'admin';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 300) : '';

  if (!email || email.length > 320 || !EMAIL_REGEX.test(email)) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Provide a valid administrator email address.' }
    };
  }

  if (requestedRole !== 'admin' && requestedRole !== 'super_admin') {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Role must be admin or super_admin.' }
    };
  }

  if (requestedRole === 'super_admin' && email !== OFFICIAL_ADMIN_EMAIL) {
    return {
      status: 403,
      body: {
        code: 'owner_only_super_admin',
        error: `Only the designated owner (${OFFICIAL_ADMIN_EMAIL}) can hold the super_admin role.`
      }
    };
  }

  const finalRole = email === OFFICIAL_ADMIN_EMAIL ? 'super_admin' : 'admin';
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };

  try {
    let targetUser: { id?: string; email?: string; app_metadata?: Record<string, unknown> } | null =
      null;
    for (let page = 1; page <= 10; page += 1) {
      const listResp = await fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/auth/v1/admin/users?page=${page}&per_page=200`,
        { method: 'GET', headers: serviceHeaders },
        timeoutMs
      );
      if (!listResp.ok) {
        return {
          status: 502,
          body: { code: 'auth_admin_api_error', error: 'Failed to query Supabase Auth directory.' }
        };
      }
      const listJson = (await listResp.json()) as {
        users?: Array<{ id?: string; email?: string; deleted_at?: string | null; app_metadata?: Record<string, unknown> }>;
      };
      const users = Array.isArray(listJson?.users) ? listJson.users : [];
      const found = users.find(
        (u) => typeof u?.email === 'string' && u.email.trim().toLowerCase() === email && !u.deleted_at
      );
      if (found) {
        targetUser = found;
        break;
      }
      if (users.length < 200) break;
    }

    if (!targetUser?.id) {
      return {
        status: 404,
        body: {
          code: 'user_not_found',
          error: `User ${email} must sign up in Supabase Auth before being assigned an admin role.`
        }
      };
    }

    const nextAppMetadata = {
      ...(targetUser.app_metadata && typeof targetUser.app_metadata === 'object'
        ? targetUser.app_metadata
        : {}),
      role: finalRole
    };

    const updateAuthResp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/auth/v1/admin/users/${encodeURIComponent(targetUser.id)}`,
      {
        method: 'PUT',
        headers: serviceHeaders,
        body: JSON.stringify({ app_metadata: nextAppMetadata })
      },
      timeoutMs
    );

    if (!updateAuthResp.ok) {
      return {
        status: 502,
        body: { code: 'auth_admin_update_failed', error: 'Unable to update user app_metadata in Auth.' }
      };
    }

    const upsertResp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_users?on_conflict=user_id`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders,
          Prefer: 'resolution=merge-duplicates,return=representation'
        },
        body: JSON.stringify({
          user_id: targetUser.id,
          email,
          role: finalRole,
          is_active: true,
          assigned_by: verification.admin.email,
          notes
        })
      },
      timeoutMs
    );

    if (!upsertResp.ok) {
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to save administrator directory record.' }
      };
    }

    const saved = (await upsertResp.json().catch(() => [])) as Array<Record<string, unknown>>;
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_role_assigned',
      targetType: 'admin_users',
      targetId: targetUser.id,
      metadata: { target_email: email, role: finalRole },
      fetchImpl,
      timeoutMs
    });

    return {
      status: 200,
      body: {
        saved: true,
        admin: saved[0] ?? null
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to complete administrator role assignment right now.'
      }
    };
  }
}

export async function handleAdminRolesPatchRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const targetUserId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
  if (!isValidUuid(targetUserId)) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'A valid target userId is required.' }
    };
  }

  const isActive = typeof payload.isActive === 'boolean' ? payload.isActive : undefined;
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 300) : undefined;
  if (isActive === undefined && notes === undefined) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Specify isActive or notes to update.' }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };

  try {
    const existingResp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(targetUserId)}&select=user_id,email,role,is_active&limit=1`,
      { method: 'GET', headers: serviceHeaders },
      timeoutMs
    );
    if (!existingResp.ok) {
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to inspect target admin account.' }
      };
    }

    const rows = (await existingResp.json()) as Array<{
      user_id?: string;
      email?: string;
      role?: string;
      is_active?: boolean;
    }>;
    const target = rows[0];
    if (!target) {
      return {
        status: 404,
        body: { code: 'not_found', error: 'Administrator record not found.' }
      };
    }

    const targetEmail = (target.email || '').trim().toLowerCase();
    if (targetEmail === OFFICIAL_ADMIN_EMAIL && isActive === false) {
      return {
        status: 400,
        body: {
          code: 'owner_protected',
          error: 'The designated owner super_admin account cannot be deactivated.'
        }
      };
    }

    const patchBody: Record<string, unknown> = {};
    if (isActive !== undefined) patchBody.is_active = isActive;
    if (notes !== undefined) patchBody.notes = notes;

    const patchResp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(targetUserId)}`,
      {
        method: 'PATCH',
        headers: { ...serviceHeaders, Prefer: 'return=representation' },
        body: JSON.stringify(patchBody)
      },
      timeoutMs
    );
    if (!patchResp.ok) {
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to update admin directory record.' }
      };
    }

    if (isActive !== undefined && targetEmail !== OFFICIAL_ADMIN_EMAIL) {
      const authGetResp = await fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/auth/v1/admin/users/${encodeURIComponent(targetUserId)}`,
        { method: 'GET', headers: serviceHeaders },
        timeoutMs
      );
      if (authGetResp.ok) {
        const authUser = (await authGetResp.json()) as { app_metadata?: Record<string, unknown> };
        const nextAppMeta = {
          ...(authUser?.app_metadata || {}),
          role: isActive ? target.role || 'admin' : 'user'
        };
        await fetchWithTimeout(
          fetchImpl,
          `${verification.config.url}/auth/v1/admin/users/${encodeURIComponent(targetUserId)}`,
          {
            method: 'PUT',
            headers: serviceHeaders,
            body: JSON.stringify({ app_metadata: nextAppMeta })
          },
          timeoutMs
        ).catch(() => undefined);
      }
    }

    const updated = (await patchResp.json().catch(() => [])) as Array<Record<string, unknown>>;
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_role_updated',
      targetType: 'admin_users',
      targetId: targetUserId,
      metadata: { target_email: targetEmail, ...patchBody },
      fetchImpl,
      timeoutMs
    });

    return {
      status: 200,
      body: { updated: true, admin: updated[0] ?? null }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to update administrator account right now.'
      }
    };
  }
}

// ============================================================================
// 2. ANNOUNCEMENTS (/api/admin/announcements)
// ============================================================================

const ALLOWED_SEVERITIES = new Set(['info', 'success', 'warning', 'critical']);
const ALLOWED_AUDIENCES = new Set(['all', 'authenticated', 'new_users']);

export async function handleAdminAnnouncementsGetRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const auth = getReadAuth(verification.config, verification.token);

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_announcements?select=id,title,body,severity,audience,is_published,starts_at,ends_at,created_by_email,created_at,updated_at&order=created_at.desc&limit=50`,
      {
        method: 'GET',
        headers: {
          apikey: auth.apikey,
          Authorization: `Bearer ${auth.bearer}`,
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
            code: 'admin_schema_missing',
            error:
              'Announcements schema is not installed yet. Apply migration 20261201_admin_console_modules.sql.'
          }
        };
      }
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to load announcements from Supabase.' }
      };
    }

    const rows = (await resp.json()) as Array<Record<string, unknown>>;
    return {
      status: 200,
      body: { announcements: Array.isArray(rows) ? rows : [] }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to reach Supabase announcements right now.'
      }
    };
  }
}

export async function handleAdminAnnouncementsPostRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const bodyText = typeof payload.body === 'string' ? payload.body.trim() : '';
  const severity = typeof payload.severity === 'string' ? payload.severity.trim() : 'info';
  const audience = typeof payload.audience === 'string' ? payload.audience.trim() : 'all';
  const isPublished = Boolean(payload.isPublished);

  if (!title || title.length > 160) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Announcement title must be 1–160 characters.' }
    };
  }
  if (!bodyText || bodyText.length > 4000) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Announcement body must be 1–4000 characters.' }
    };
  }
  if (!ALLOWED_SEVERITIES.has(severity) || !ALLOWED_AUDIENCES.has(audience)) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Invalid announcement severity or audience.' }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_announcements`,
      {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          title,
          body: bodyText,
          severity,
          audience,
          is_published: isPublished,
          created_by: verification.admin.userId,
          created_by_email: verification.admin.email
        })
      },
      timeoutMs
    );

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      if (isMissingSchemaErrorText(resp.status, errText)) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error: 'Announcements schema is not installed yet.'
          }
        };
      }
      return {
        status: 502,
        body: { code: 'database_error', error: 'Failed to create announcement in Supabase.' }
      };
    }

    const created = (await resp.json().catch(() => [])) as Array<{ id?: string }>;
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_announcement_created',
      targetType: 'admin_announcements',
      targetId: created[0]?.id ?? '',
      metadata: { severity, audience, is_published: isPublished },
      fetchImpl,
      timeoutMs
    });

    return {
      status: 201,
      body: { announcement: created[0] ?? null }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to save announcement right now.'
      }
    };
  }
}

export async function handleAdminAnnouncementsPatchRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  if (!isValidUuid(payload.id)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Valid announcement id is required.' } };
  }

  const patchBody: Record<string, unknown> = {};
  if (typeof payload.isPublished === 'boolean') patchBody.is_published = payload.isPublished;
  if (typeof payload.title === 'string') {
    const t = payload.title.trim();
    if (!t || t.length > 160) {
      return { status: 400, body: { code: 'invalid_request', error: 'Title must be 1–160 chars.' } };
    }
    patchBody.title = t;
  }
  if (typeof payload.body === 'string') {
    const b = payload.body.trim();
    if (!b || b.length > 4000) {
      return { status: 400, body: { code: 'invalid_request', error: 'Body must be 1–4000 chars.' } };
    }
    patchBody.body = b;
  }
  if (typeof payload.severity === 'string') {
    if (!ALLOWED_SEVERITIES.has(payload.severity)) {
      return { status: 400, body: { code: 'invalid_request', error: 'Invalid severity.' } };
    }
    patchBody.severity = payload.severity;
  }

  if (Object.keys(patchBody).length === 0) {
    return { status: 400, body: { code: 'invalid_request', error: 'No fields provided to update.' } };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_announcements?id=eq.${encodeURIComponent(payload.id)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify(patchBody)
      },
      timeoutMs
    );

    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to update announcement.' } };
    }

    const rows = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
    if (!rows.length) {
      return { status: 404, body: { code: 'not_found', error: 'Announcement not found.' } };
    }

    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_announcement_updated',
      targetType: 'admin_announcements',
      targetId: payload.id,
      metadata: patchBody,
      fetchImpl,
      timeoutMs
    });

    return { status: 200, body: { announcement: rows[0] } };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to update announcement right now.'
      }
    };
  }
}

export async function handleAdminAnnouncementsDeleteRequest(
  idRaw: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  if (!isValidUuid(idRaw)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Valid announcement id is required.' } };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_announcements?id=eq.${encodeURIComponent(idRaw)}`,
      {
        method: 'DELETE',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          Prefer: 'return=representation'
        }
      },
      timeoutMs
    );

    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to delete announcement.' } };
    }

    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_announcement_deleted',
      targetType: 'admin_announcements',
      targetId: idRaw,
      fetchImpl,
      timeoutMs
    });

    return { status: 200, body: { deleted: true, id: idRaw } };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to delete announcement right now.'
      }
    };
  }
}

// ============================================================================
// 3. SUPPORT TICKETS & MESSAGES (/api/admin/support)
// ============================================================================

const ALLOWED_TICKET_STATUS = new Set(['open', 'in_progress', 'resolved', 'closed']);
const ALLOWED_TICKET_PRIORITY = new Set(['low', 'normal', 'high', 'urgent']);

export async function handleAdminSupportGetRequest(
  statusFilterRaw: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const auth = getReadAuth(verification.config, verification.token);

  const statusFilter =
    typeof statusFilterRaw === 'string' && ALLOWED_TICKET_STATUS.has(statusFilterRaw.trim())
      ? `&status=eq.${encodeURIComponent(statusFilterRaw.trim())}`
      : '';

  try {
    const [ticketsResp, messagesResp] = await Promise.all([
      fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/support_tickets?select=id,user_id,user_email,subject,category,priority,status,resolved_at,created_at,updated_at${statusFilter}&order=updated_at.desc&limit=50`,
        {
          method: 'GET',
          headers: { apikey: auth.apikey, Authorization: `Bearer ${auth.bearer}`, Accept: 'application/json' }
        },
        timeoutMs
      ),
      fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/support_ticket_messages?select=id,ticket_id,sender_user_id,sender_role,sender_email,message,created_at&order=created_at.asc&limit=300`,
        {
          method: 'GET',
          headers: { apikey: auth.apikey, Authorization: `Bearer ${auth.bearer}`, Accept: 'application/json' }
        },
        timeoutMs
      )
    ]);

    if (!ticketsResp.ok) {
      const errText = await ticketsResp.text().catch(() => '');
      if (isMissingSchemaErrorText(ticketsResp.status, errText)) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error:
              'Support ticket tables are not installed yet. Apply migration 20261201_admin_console_modules.sql.'
          }
        };
      }
      return { status: 502, body: { code: 'database_error', error: 'Failed to load support tickets.' } };
    }

    const tickets = (await ticketsResp.json()) as Array<Record<string, unknown>>;
    const messages = messagesResp.ok
      ? ((await messagesResp.json().catch(() => [])) as Array<Record<string, unknown>>)
      : [];

    return {
      status: 200,
      body: {
        tickets: Array.isArray(tickets) ? tickets : [],
        messages: Array.isArray(messages) ? messages : []
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to load support queue right now.'
      }
    };
  }
}

export async function handleAdminSupportPostRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  if (!isValidUuid(payload.ticketId)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Valid ticketId is required.' } };
  }
  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (!message || message.length > 5000) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Reply message must be 1–5000 characters.' }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };

  try {
    const msgResp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/support_ticket_messages`,
      {
        method: 'POST',
        headers: { ...serviceHeaders, Prefer: 'return=representation' },
        body: JSON.stringify({
          ticket_id: payload.ticketId,
          sender_user_id: verification.admin.userId,
          sender_role: 'admin',
          sender_email: verification.admin.email,
          message
        })
      },
      timeoutMs
    );

    if (!msgResp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to save support reply.' } };
    }

    await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/support_tickets?id=eq.${encodeURIComponent(payload.ticketId)}&status=eq.open`,
      {
        method: 'PATCH',
        headers: serviceHeaders,
        body: JSON.stringify({ status: 'in_progress' })
      },
      timeoutMs
    ).catch(() => undefined);

    const created = (await msgResp.json().catch(() => [])) as Array<Record<string, unknown>>;
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_support_replied',
      targetType: 'support_tickets',
      targetId: payload.ticketId,
      fetchImpl,
      timeoutMs
    });

    return { status: 201, body: { message: created[0] ?? null } };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to send support reply right now.'
      }
    };
  }
}

export async function handleAdminSupportPatchRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  if (!isValidUuid(payload.ticketId)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Valid ticketId is required.' } };
  }

  const patchBody: Record<string, unknown> = {};
  if (typeof payload.status === 'string') {
    if (!ALLOWED_TICKET_STATUS.has(payload.status)) {
      return { status: 400, body: { code: 'invalid_request', error: 'Invalid ticket status.' } };
    }
    patchBody.status = payload.status;
    patchBody.resolved_at =
      payload.status === 'resolved' || payload.status === 'closed' ? new Date().toISOString() : null;
  }
  if (typeof payload.priority === 'string') {
    if (!ALLOWED_TICKET_PRIORITY.has(payload.priority)) {
      return { status: 400, body: { code: 'invalid_request', error: 'Invalid ticket priority.' } };
    }
    patchBody.priority = payload.priority;
  }

  if (Object.keys(patchBody).length === 0) {
    return { status: 400, body: { code: 'invalid_request', error: 'Specify status or priority.' } };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/support_tickets?id=eq.${encodeURIComponent(payload.ticketId)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify(patchBody)
      },
      timeoutMs
    );

    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to update ticket.' } };
    }

    const rows = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
    if (!rows.length) {
      return { status: 404, body: { code: 'not_found', error: 'Support ticket not found.' } };
    }

    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_support_ticket_updated',
      targetType: 'support_tickets',
      targetId: payload.ticketId,
      metadata: patchBody,
      fetchImpl,
      timeoutMs
    });

    return { status: 200, body: { ticket: rows[0] } };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to update support ticket right now.'
      }
    };
  }
}

// ============================================================================
// 4. SUBSCRIPTION PLANS & USER SUBSCRIPTIONS (/api/admin/plans)
// ============================================================================

const ALLOWED_SUB_STATUS = new Set(['active', 'trialing', 'past_due', 'canceled']);
const ALLOWED_BILLING_CYCLES = new Set(['monthly', 'yearly']);

export async function handleAdminPlansGetRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const auth = getReadAuth(verification.config, verification.token);

  try {
    const [plansResp, subsResp] = await Promise.all([
      fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/subscription_plans?select=id,code,name,description,price_monthly,price_yearly,currency,ai_monthly_limit,features,is_active,sort_order,created_at,updated_at&order=sort_order.asc,price_monthly.asc`,
        {
          method: 'GET',
          headers: { apikey: auth.apikey, Authorization: `Bearer ${auth.bearer}`, Accept: 'application/json' }
        },
        timeoutMs
      ),
      fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/user_subscriptions?select=id,user_id,user_email,plan_id,status,billing_cycle,current_period_start,current_period_end,cancel_at_period_end,notes,created_at,updated_at&order=updated_at.desc&limit=100`,
        {
          method: 'GET',
          headers: { apikey: auth.apikey, Authorization: `Bearer ${auth.bearer}`, Accept: 'application/json' }
        },
        timeoutMs
      )
    ]);

    if (!plansResp.ok) {
      const errText = await plansResp.text().catch(() => '');
      if (isMissingSchemaErrorText(plansResp.status, errText)) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error:
              'Subscription tables are not installed yet. Apply migration 20261201_admin_console_modules.sql.'
          }
        };
      }
      return { status: 502, body: { code: 'database_error', error: 'Failed to load subscription plans.' } };
    }

    const plans = (await plansResp.json()) as Array<Record<string, unknown>>;
    const subscriptions = subsResp.ok
      ? ((await subsResp.json().catch(() => [])) as Array<Record<string, unknown>>)
      : [];

    return {
      status: 200,
      body: {
        plans: Array.isArray(plans) ? plans : [],
        subscriptions: Array.isArray(subscriptions) ? subscriptions : []
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to reach Supabase subscription tables right now.'
      }
    };
  }
}

export async function handleAdminPlansPostRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const kind = payload.kind === 'subscription' ? 'subscription' : 'plan';
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };

  if (kind === 'plan') {
    const code = typeof payload.code === 'string' ? payload.code.trim().toLowerCase() : '';
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const description = typeof payload.description === 'string' ? payload.description.trim().slice(0, 500) : '';
    const priceMonthly = Number(payload.priceMonthly ?? 0);
    const priceYearly = Number(payload.priceYearly ?? 0);
    const currency =
      typeof payload.currency === 'string' ? payload.currency.trim().toUpperCase().slice(0, 10) : 'INR';
    const aiMonthlyLimit = Number.parseInt(String(payload.aiMonthlyLimit ?? 100), 10);
    const features = Array.isArray(payload.features)
      ? payload.features.map((f) => String(f).trim()).filter(Boolean).slice(0, 20)
      : [];

    if (!/^[a-z0-9_-]{2,64}$/.test(code) || !name || name.length > 120) {
      return {
        status: 400,
        body: { code: 'invalid_request', error: 'Plan code (alphanumeric) and name are required.' }
      };
    }
    if (!Number.isFinite(priceMonthly) || priceMonthly < 0 || !Number.isFinite(priceYearly) || priceYearly < 0) {
      return { status: 400, body: { code: 'invalid_request', error: 'Plan prices must be non-negative numbers.' } };
    }
    if (!Number.isFinite(aiMonthlyLimit) || aiMonthlyLimit < 0) {
      return { status: 400, body: { code: 'invalid_request', error: 'AI limit must be >= 0.' } };
    }

    try {
      const resp = await fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/subscription_plans?on_conflict=code`,
        {
          method: 'POST',
          headers: { ...serviceHeaders, Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify({
            code,
            name,
            description,
            price_monthly: priceMonthly,
            price_yearly: priceYearly,
            currency: currency || 'INR',
            ai_monthly_limit: aiMonthlyLimit,
            features,
            is_active: payload.isActive !== false
          })
        },
        timeoutMs
      );
      if (!resp.ok) {
        return { status: 502, body: { code: 'database_error', error: 'Failed to save subscription plan.' } };
      }
      const rows = (await resp.json().catch(() => [])) as Array<{ id?: string }>;
      await recordAdminAuditEvent({
        config: verification.config,
        token: verification.token,
        admin: verification.admin,
        action: 'admin_subscription_plan_saved',
        targetType: 'subscription_plans',
        targetId: rows[0]?.id ?? code,
        metadata: { code, name, priceMonthly, priceYearly, currency },
        fetchImpl,
        timeoutMs
      });
      return { status: 201, body: { plan: rows[0] ?? null } };
    } catch {
      return { status: 503, body: { code: 'database_unavailable', error: 'Unable to save subscription plan.' } };
    }
  }

  // User subscription upsert
  if (!isValidUuid(payload.userId) || !isValidUuid(payload.planId)) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'Valid userId and planId are required.' }
    };
  }
  const userEmail = typeof payload.userEmail === 'string' ? payload.userEmail.trim().toLowerCase() : '';
  const status = typeof payload.status === 'string' ? payload.status.trim() : 'active';
  const billingCycle = typeof payload.billingCycle === 'string' ? payload.billingCycle.trim() : 'monthly';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 500) : '';

  if (!ALLOWED_SUB_STATUS.has(status) || !ALLOWED_BILLING_CYCLES.has(billingCycle)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Invalid subscription status or cycle.' } };
  }

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/user_subscriptions?on_conflict=user_id`,
      {
        method: 'POST',
        headers: { ...serviceHeaders, Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          user_id: payload.userId,
          user_email: userEmail,
          plan_id: payload.planId,
          status,
          billing_cycle: billingCycle,
          notes,
          updated_by: verification.admin.userId
        })
      },
      timeoutMs
    );
    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to save user subscription.' } };
    }
    const rows = (await resp.json().catch(() => [])) as Array<{ id?: string }>;
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_user_subscription_saved',
      targetType: 'user_subscriptions',
      targetId: payload.userId,
      metadata: { plan_id: payload.planId, status, billing_cycle: billingCycle },
      fetchImpl,
      timeoutMs
    });
    return { status: 201, body: { subscription: rows[0] ?? null } };
  } catch {
    return { status: 503, body: { code: 'database_unavailable', error: 'Unable to save user subscription.' } };
  }
}

export async function handleAdminPlansPatchRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const kind = payload.kind === 'subscription' ? 'subscription' : 'plan';
  if (!isValidUuid(payload.id)) {
    return { status: 400, body: { code: 'invalid_request', error: 'Valid record id is required.' } };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation'
  };

  try {
    if (kind === 'plan') {
      const patchBody: Record<string, unknown> = {};
      if (typeof payload.isActive === 'boolean') patchBody.is_active = payload.isActive;
      if (Object.keys(patchBody).length === 0) {
        return { status: 400, body: { code: 'invalid_request', error: 'No plan update fields supplied.' } };
      }
      const resp = await fetchWithTimeout(
        fetchImpl,
        `${verification.config.url}/rest/v1/subscription_plans?id=eq.${encodeURIComponent(payload.id)}`,
        { method: 'PATCH', headers: serviceHeaders, body: JSON.stringify(patchBody) },
        timeoutMs
      );
      if (!resp.ok) return { status: 502, body: { code: 'database_error', error: 'Failed to update plan.' } };
      const rows = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
      if (!rows.length) return { status: 404, body: { code: 'not_found', error: 'Subscription plan not found.' } };
      await recordAdminAuditEvent({
        config: verification.config,
        token: verification.token,
        admin: verification.admin,
        action: 'admin_subscription_plan_updated',
        targetType: 'subscription_plans',
        targetId: payload.id,
        metadata: patchBody,
        fetchImpl,
        timeoutMs
      });
      return { status: 200, body: { plan: rows[0] ?? null } };
    }

    const patchBody: Record<string, unknown> = { updated_by: verification.admin.userId };
    if (typeof payload.status === 'string') {
      if (!ALLOWED_SUB_STATUS.has(payload.status)) {
        return { status: 400, body: { code: 'invalid_request', error: 'Invalid subscription status.' } };
      }
      patchBody.status = payload.status;
    }
    if (typeof payload.cancelAtPeriodEnd === 'boolean') {
      patchBody.cancel_at_period_end = payload.cancelAtPeriodEnd;
    }
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/user_subscriptions?id=eq.${encodeURIComponent(payload.id)}`,
      { method: 'PATCH', headers: serviceHeaders, body: JSON.stringify(patchBody) },
      timeoutMs
    );
    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to update user subscription.' } };
    }
    const rows = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
    if (!rows.length) return { status: 404, body: { code: 'not_found', error: 'User subscription not found.' } };
    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_user_subscription_updated',
      targetType: 'user_subscriptions',
      targetId: payload.id,
      metadata: patchBody,
      fetchImpl,
      timeoutMs
    });
    return { status: 200, body: { subscription: rows[0] ?? null } };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to update subscription record right now.'
      }
    };
  }
}

// ============================================================================
// 5. ADMIN SETTINGS (/api/admin/settings)
// ============================================================================

export const DEFAULT_ADMIN_SETTINGS = {
  maintenance_mode: false,
  allow_new_signups: true,
  ai_assistant_enabled: true,
  support_email: OFFICIAL_ADMIN_EMAIL,
  audit_retention_days: 365
} as const;

export async function handleAdminSettingsGetRequest(
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const auth = getReadAuth(verification.config, verification.token);

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_settings?select=key,value,description,updated_by_email,updated_at&order=key.asc`,
      {
        method: 'GET',
        headers: { apikey: auth.apikey, Authorization: `Bearer ${auth.bearer}`, Accept: 'application/json' }
      },
      timeoutMs
    );

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      if (isMissingSchemaErrorText(resp.status, errText)) {
        return {
          status: 503,
          body: {
            code: 'admin_schema_missing',
            error:
              'Admin settings table is not installed yet. Apply migration 20261201_admin_console_modules.sql.'
          }
        };
      }
      return { status: 502, body: { code: 'database_error', error: 'Failed to load admin settings.' } };
    }

    const rows = (await resp.json()) as Array<{
      key: string;
      value: { enabled?: unknown; value?: unknown } | unknown;
      updated_by_email?: string;
      updated_at?: string;
    }>;

    const merged: Record<string, unknown> = { ...DEFAULT_ADMIN_SETTINGS };
    const storedMap: Record<string, { value: unknown; updatedByEmail?: string; updatedAt?: string }> = {};

    for (const row of Array.isArray(rows) ? rows : []) {
      const rawVal = row.value as { value?: unknown } | unknown;
      const unwrapped =
        rawVal && typeof rawVal === 'object' && 'value' in (rawVal as Record<string, unknown>)
          ? (rawVal as { value: unknown }).value
          : rawVal;
      if (row.key in DEFAULT_ADMIN_SETTINGS) {
        merged[row.key] = unwrapped;
      }
      storedMap[row.key] = {
        value: unwrapped,
        updatedByEmail: row.updated_by_email,
        updatedAt: row.updated_at
      };
    }

    return {
      status: 200,
      body: {
        settings: merged,
        storedKeys: storedMap,
        persistedCount: Array.isArray(rows) ? rows.length : 0
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to reach Supabase settings right now.'
      }
    };
  }
}

export async function handleAdminSettingsPutRequest(
  body: unknown,
  authHeader?: string | string[],
  deps: AdminAuthDeps = {}
): Promise<AdminHandlerResponse> {
  const verification = await verifyAdminRequest(authHeader, deps);
  if (!verification.authorized || !verification.admin || !verification.config || !verification.token) {
    return {
      status: verification.status,
      body: { error: verification.error || 'Administrator authorization failed.', code: verification.code }
    };
  }

  const serviceRoleOrErr = requireServiceRoleForWrite(verification.config);
  if (typeof serviceRoleOrErr !== 'string') return serviceRoleOrErr;
  const serviceKey = serviceRoleOrErr;

  const payload = asObject(body);
  const updates: Array<{ key: string; value: unknown; description: string }> = [];

  if (typeof payload.maintenance_mode === 'boolean') {
    updates.push({
      key: 'maintenance_mode',
      value: { value: payload.maintenance_mode },
      description: 'Global workspace maintenance flag'
    });
  }
  if (typeof payload.allow_new_signups === 'boolean') {
    updates.push({
      key: 'allow_new_signups',
      value: { value: payload.allow_new_signups },
      description: 'Allow new user account registrations'
    });
  }
  if (typeof payload.ai_assistant_enabled === 'boolean') {
    updates.push({
      key: 'ai_assistant_enabled',
      value: { value: payload.ai_assistant_enabled },
      description: 'Enable OVELIS AI assistant endpoints'
    });
  }
  if (typeof payload.support_email === 'string') {
    const email = payload.support_email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email) || email.length > 320) {
      return { status: 400, body: { code: 'invalid_request', error: 'Invalid support_email address.' } };
    }
    updates.push({
      key: 'support_email',
      value: { value: email },
      description: 'Primary platform support contact address'
    });
  }
  if (payload.audit_retention_days !== undefined) {
    const days = Number(payload.audit_retention_days);
    if (!Number.isInteger(days) || days < 30 || days > 3650) {
      return {
        status: 400,
        body: { code: 'invalid_request', error: 'audit_retention_days must be an integer between 30 and 3650.' }
      };
    }
    updates.push({
      key: 'audit_retention_days',
      value: { value: days },
      description: 'Security audit retention window in days'
    });
  }

  if (updates.length === 0) {
    return {
      status: 400,
      body: { code: 'invalid_request', error: 'No valid admin setting fields provided.' }
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${verification.config.url}/rest/v1/admin_settings?on_conflict=key`,
      {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=representation'
        },
        body: JSON.stringify(
          updates.map((u) => ({
            key: u.key,
            value: u.value,
            description: u.description,
            updated_by: verification.admin!.userId,
            updated_by_email: verification.admin!.email
          }))
        )
      },
      timeoutMs
    );

    if (!resp.ok) {
      return { status: 502, body: { code: 'database_error', error: 'Failed to save admin settings.' } };
    }

    await recordAdminAuditEvent({
      config: verification.config,
      token: verification.token,
      admin: verification.admin,
      action: 'admin_settings_updated',
      targetType: 'admin_settings',
      targetId: updates.map((u) => u.key).join(','),
      metadata: { keys: updates.map((u) => u.key) },
      fetchImpl,
      timeoutMs
    });

    return {
      status: 200,
      body: { saved: true, updatedKeys: updates.map((u) => u.key) }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 503,
      body: {
        code: isAbort ? 'database_timeout' : 'database_unavailable',
        error: 'Unable to save admin settings right now.'
      }
    };
  }
}
