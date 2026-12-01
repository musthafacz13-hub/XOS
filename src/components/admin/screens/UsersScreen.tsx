import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, UserCheck, Users } from 'lucide-react';
import { AdminUserItem, AdminUsersPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface UsersScreenProps {
  accessToken: string;
  onAuditEvent: (
    action: string,
    targetType?: string,
    targetId?: string,
    metadata?: Record<string, unknown>
  ) => void;
}

function formatDate(iso: string | null): string {
  if (!iso) return 'Never';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Never';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export const UsersScreen: React.FC<UsersScreenProps> = ({ accessToken, onAuditEvent }) => {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [payload, setPayload] = useState<AdminUsersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedUser, setSelectedUser] = useState<AdminUserItem | null>(null);

  const mountedRef = useRef(true);
  const auditedInitialViewRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchUsers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);

    try {
      const qs = new URLSearchParams({
        search: debouncedSearch,
        page: String(page),
        pageSize: String(pageSize)
      });
      const res = await fetch(`/api/admin/users?${qs.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });

      const data = (await res.json().catch(() => ({}))) as Partial<AdminUsersPayload> & {
        error?: string;
      };

      if (!mountedRef.current) return;

      if (!res.ok) {
        setError(data.error || 'Failed to load user records from Supabase.');
        return;
      }

      const nextPayload = data as AdminUsersPayload;
      setPayload(nextPayload);
      setSelectedUser((prev) => {
        if (!nextPayload.users?.length) return null;
        if (prev) {
          const updated = nextPayload.users.find((u) => u.id === prev.id);
          if (updated) return updated;
        }
        return nextPayload.users[0];
      });

      if (!auditedInitialViewRef.current) {
        auditedInitialViewRef.current = true;
        onAuditEvent('admin_users_viewed', 'user_directory', `page_${page}`);
      }
    } catch {
      if (mountedRef.current) {
        setError('Network error while querying Supabase user directory.');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [accessToken, debouncedSearch, onAuditEvent, page]);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers]);

  const users = payload?.users || [];
  const totalCount = payload?.totalCount || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-5">
      {/* Search & Summary Header */}
      <div className="rounded-2xl border border-black/[0.08] bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search
            className="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search real users by email or display name..."
            aria-label="Search users"
            className="w-full min-h-[40px] pl-9 pr-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] placeholder:text-[#86868b] focus:outline-none focus:ring-2 focus:ring-[#0071e3]/25 focus:border-[#0071e3]"
          />
        </div>

        <div className="text-xs text-[#6e6e73] font-mono tabular-nums">
          {totalCount.toLocaleString()} {totalCount === 1 ? 'user' : 'users'} found
        </div>
      </div>

      {loading && !payload && (
        <AdminLoadingState label="Loading real registered users from Supabase..." />
      )}

      {error && <AdminErrorState message={error} onRetry={() => void fetchUsers()} />}

      {!loading && !error && users.length === 0 && (
        <AdminEmptyState
          icon={<Users className="w-5 h-5" />}
          title={debouncedSearch ? 'No matching users' : 'No users found'}
          description={
            debouncedSearch
              ? `No Supabase user accounts matched "${debouncedSearch}".`
              : 'No registered user accounts exist in auth.users yet.'
          }
          actionLabel={debouncedSearch ? 'Clear Search' : undefined}
          onAction={debouncedSearch ? () => setSearchInput('') : undefined}
        />
      )}

      {users.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          {/* Users Table */}
          <div className="xl:col-span-2 rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-[#fbfbfd] text-[11px] font-semibold text-[#6e6e73] uppercase tracking-[0.04em]">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-3">Role &amp; Auth</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Registered</th>
                    <th className="py-3 px-4 text-right">Records</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.06] text-xs">
                  {users.map((u) => {
                    const isSelected = selectedUser?.id === u.id;
                    const totalRecords =
                      u.expensesCount +
                      u.incomesCount +
                      u.aiMessagesCount +
                      u.notesCount +
                      u.attendanceCount;
                    return (
                      <tr
                        key={u.id}
                        onClick={() => setSelectedUser(u)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#e8f2ff]/45' : 'hover:bg-[#fbfbfd]'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#1d1d1f] truncate max-w-[200px]">
                            {u.displayName}
                          </div>
                          <div className="text-[11px] text-[#6e6e73] truncate max-w-[220px]">
                            {u.email}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-[11px] text-[#1d1d1f]">
                            {u.role}
                          </div>
                          <div className="text-[11px] text-[#6e6e73] capitalize">
                            {u.provider}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          {u.isBanned ? (
                            <AdminStatusLabel label="Restricted" tone="danger" />
                          ) : u.emailConfirmed ? (
                            <AdminStatusLabel label="Verified" tone="positive" />
                          ) : (
                            <AdminStatusLabel label="Unconfirmed" tone="warning" />
                          )}
                        </td>
                        <td className="py-3 px-3 text-[#6e6e73] font-mono text-[11px] whitespace-nowrap">
                          {formatDate(u.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-[#1d1d1f]">
                          {totalRecords.toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-black/[0.06] flex items-center justify-between text-xs text-[#6e6e73]">
              <span className="font-mono tabular-nums">
                Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[34px] px-2.5 rounded-lg border border-black/[0.08] bg-white hover:bg-[#f5f5f7] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="min-h-[34px] px-2.5 rounded-lg border border-black/[0.08] bg-white hover:bg-[#f5f5f7] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Selected User Inspector */}
          <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-5 h-fit">
            {selectedUser ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-black/[0.06] pb-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <UserCheck className="w-4 h-4 text-[#0071e3] shrink-0" />
                      <h2 className="text-[15px] font-semibold text-[#1d1d1f] truncate">
                        {selectedUser.displayName}
                      </h2>
                    </div>
                    <p className="text-xs text-[#6e6e73] truncate mt-1">
                      {selectedUser.email}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[#f5f5f7] text-[#1d1d1f] shrink-0">
                    {selectedUser.role}
                  </span>
                </div>

                <dl className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6e6e73]">User ID</dt>
                    <dd className="font-mono text-[11px] text-[#1d1d1f] truncate max-w-[180px]">
                      {selectedUser.id}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6e6e73]">Auth Provider</dt>
                    <dd className="capitalize font-medium text-[#1d1d1f]">
                      {selectedUser.provider}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6e6e73]">Preferred Currency</dt>
                    <dd className="font-mono font-medium text-[#1d1d1f]">
                      {selectedUser.currency}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6e6e73]">Registered</dt>
                    <dd className="font-mono text-[#1d1d1f]">
                      {formatDateTime(selectedUser.createdAt)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6e6e73]">Last Sign-In</dt>
                    <dd className="font-mono text-[#1d1d1f]">
                      {formatDateTime(selectedUser.lastSignInAt)}
                    </dd>
                  </div>
                </dl>

                <div className="border-t border-black/[0.06] pt-4 space-y-2">
                  <h3 className="text-xs font-semibold text-[#1d1d1f]">
                    Real Activity Counts
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3">
                      <div className="text-[11px] text-[#6e6e73]">Expenses</div>
                      <div className="font-mono font-semibold text-[#1d1d1f] mt-0.5">
                        {selectedUser.expensesCount.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3">
                      <div className="text-[11px] text-[#6e6e73]">Income</div>
                      <div className="font-mono font-semibold text-[#1d1d1f] mt-0.5">
                        {selectedUser.incomesCount.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3">
                      <div className="text-[11px] text-[#6e6e73]">AI Messages</div>
                      <div className="font-mono font-semibold text-[#1d1d1f] mt-0.5">
                        {selectedUser.aiMessagesCount.toLocaleString()}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] p-3">
                      <div className="text-[11px] text-[#6e6e73]">Notes / Work</div>
                      <div className="font-mono font-semibold text-[#1d1d1f] mt-0.5">
                        {(selectedUser.notesCount + selectedUser.attendanceCount).toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-[#6e6e73]">Select a user to inspect real details.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
