import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  UserCheck,
  UserX,
  Users,
  X
} from 'lucide-react';
import { INPUT_CLASS, MetricCard, SELECT_CLASS, SectionCard, SegmentedControl } from '../../ui';
import {
  AdminPlanTier,
  AdminUserStatus,
  PLACEHOLDER_USERS,
  PlaceholderUserRecord,
  PreviewDataMode
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface UsersScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

const STATUS_FILTERS: Array<{ id: 'All' | AdminUserStatus; label: string }> = [
  { id: 'All', label: 'All' },
  { id: 'Active', label: 'Active' },
  { id: 'Trial', label: 'Trial' },
  { id: 'Pending', label: 'Pending' },
  { id: 'Suspended', label: 'Suspended' }
];

const STATUS_TONE: Record<AdminUserStatus, AdminTone> = {
  Active: 'positive',
  Trial: 'accent',
  Pending: 'warning',
  Suspended: 'danger'
};

const PAGE_SIZE = 5;

export const UsersScreen: React.FC<UsersScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [users, setUsers] = useState<PlaceholderUserRecord[]>(PLACEHOLDER_USERS);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | AdminUserStatus>('All');
  const [planFilter, setPlanFilter] = useState<'All' | AdminPlanTier>('All');
  const [sortBy, setSortBy] = useState<'newest' | 'ai_requests' | 'records'>('newest');
  const [page, setPage] = useState(1);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(
    PLACEHOLDER_USERS[0]?.id || null
  );
  const [previewBannerNote, setPreviewBannerNote] = useState<string | null>(null);

  const filteredUsers = useMemo(() => {
    if (dataMode === 'empty') return [];
    const q = searchQuery.trim().toLowerCase();
    const list = users.filter((u) => {
      if (statusFilter !== 'All' && u.status !== statusFilter) return false;
      if (planFilter !== 'All' && u.plan !== planFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'ai_requests') return b.monthlyAiRequests - a.monthlyAiRequests;
      if (sortBy === 'records') return b.recordsLogged - a.recordsLogged;
      return b.registeredAt.localeCompare(a.registeredAt);
    });
  }, [dataMode, planFilter, searchQuery, sortBy, statusFilter, users]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedUsers = useMemo(
    () => filteredUsers.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredUsers, safePage]
  );

  const selectedUser = useMemo(
    () => (dataMode === 'empty' ? null : users.find((u) => u.id === selectedUserId) || null),
    [dataMode, selectedUserId, users]
  );

  const handlePreviewStatusUpdate = (userId: string, nextStatus: AdminUserStatus) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, status: nextStatus } : u))
    );
    setPreviewBannerNote(
      `UI Preview updated ${userId} status to ${nextStatus} locally (no backend write).`
    );
  };

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="User Management"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<Users className="w-5 h-5" />}
          title="No user records connected"
          description="User directory queries require Phase 2 admin RPCs. Existing OVELIS user accounts remain isolated under Supabase RLS."
          actionLabel="Load sample user directory"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="User Management"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {previewBannerNote && (
        <div className="rounded-xl border border-[#0071e3]/25 bg-[#e8f2ff]/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-[#1d1d1f]">
          <span>{previewBannerNote}</span>
          <button
            type="button"
            onClick={() => setPreviewBannerNote(null)}
            aria-label="Dismiss notice"
            className="p-1 text-[#6e6e73] hover:text-[#1d1d1f] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <MetricCard
          label="Sample Directory"
          value={users.length}
          sublabel="Placeholder accounts"
        />
        <MetricCard
          label="Active Status"
          value={users.filter((u) => u.status === 'Active').length}
          tone="positive"
          sublabel="Verified sample state"
        />
        <MetricCard
          label="Pro Tier (Sample)"
          value={users.filter((u) => u.plan === 'Pro').length}
          tone="accent"
          sublabel="Active & trial previews"
        />
        <MetricCard
          label="Suspended / Pending"
          value={users.filter((u) => u.status === 'Suspended' || u.status === 'Pending').length}
          sublabel="Requires review state"
        />
      </div>

      {/* Filters & Search Toolbar */}
      <SectionCard padding="sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex-1 min-w-0 relative">
            <Search
              className="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search sample users by name, email, or ID…"
              aria-label="Search users"
              className={`${INPUT_CLASS} pl-10`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="overflow-x-auto max-w-full">
              <SegmentedControl
                options={STATUS_FILTERS}
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val);
                  setPage(1);
                }}
                ariaLabel="Filter users by status"
              />
            </div>

            <select
              value={planFilter}
              onChange={(e) => {
                setPlanFilter(e.target.value as 'All' | AdminPlanTier);
                setPage(1);
              }}
              aria-label="Filter by plan"
              className={`${SELECT_CLASS} w-auto min-w-[116px]`}
            >
              <option value="All">All Plans</option>
              <option value="Free">Free Plan</option>
              <option value="Pro">Pro Plan</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'newest' | 'ai_requests' | 'records')}
              aria-label="Sort users"
              className={`${SELECT_CLASS} w-auto min-w-[144px]`}
            >
              <option value="newest">Sort: Newest</option>
              <option value="ai_requests">Sort: AI Usage</option>
              <option value="records">Sort: Records</option>
            </select>
          </div>
        </div>
      </SectionCard>

      {/* Split Directory Table + User Details Screen */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          title="Account Directory"
          subtitle={`Showing ${pagedUsers.length} of ${filteredUsers.length} sample accounts`}
          padding="none"
          className="xl:col-span-7"
        >
          {pagedUsers.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[#1d1d1f]">No matching accounts</p>
              <p className="text-xs text-[#6e6e73]">
                Try clearing the search query or switching status/plan filters.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('All');
                  setPlanFilter('All');
                  setPage(1);
                }}
                className="mt-1 text-xs font-medium text-[#0071e3] hover:text-[#0077ed] cursor-pointer"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                      <th className="py-2.5 px-4">User</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Plan</th>
                      <th className="py-2.5 px-3">Registered</th>
                      <th className="py-2.5 px-4 text-right">AI Req</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.06] text-[13px]">
                    {pagedUsers.map((u) => {
                      const selected = selectedUser?.id === u.id;
                      return (
                        <tr
                          key={u.id}
                          onClick={() => setSelectedUserId(u.id)}
                          className={`cursor-pointer transition-colors ${
                            selected ? 'bg-[#e8f2ff]/55' : 'hover:bg-[#fbfbfd]'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <p className="font-medium text-[#1d1d1f] truncate max-w-[180px]">
                              {u.name}
                            </p>
                            <p className="text-xs text-[#6e6e73] truncate max-w-[180px]">
                              {u.email}
                            </p>
                          </td>
                          <td className="py-3 px-3">
                            <AdminStatusLabel label={u.status} tone={STATUS_TONE[u.status]} />
                          </td>
                          <td className="py-3 px-3 text-xs font-medium text-[#1d1d1f]">
                            {u.plan}
                          </td>
                          <td className="py-3 px-3 text-xs font-mono tabular-nums text-[#6e6e73]">
                            {u.registeredAt}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-[#1d1d1f]">
                            {u.monthlyAiRequests}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card List */}
              <div className="md:hidden divide-y divide-black/[0.06]">
                {pagedUsers.map((u) => {
                  const selected = selectedUser?.id === u.id;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => setSelectedUserId(u.id)}
                      className={`w-full text-left px-4 py-3.5 space-y-1.5 transition-colors cursor-pointer ${
                        selected ? 'bg-[#e8f2ff]/55' : 'hover:bg-[#fbfbfd]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[#1d1d1f] truncate">
                          {u.name}
                        </span>
                        <AdminStatusLabel label={u.status} tone={STATUS_TONE[u.status]} />
                      </div>
                      <p className="text-xs text-[#6e6e73] truncate">{u.email}</p>
                      <div className="flex items-center gap-2 text-[11px] text-[#86868b] font-mono tabular-nums">
                        <span>{u.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{u.plan}</span>
                        <span aria-hidden="true">·</span>
                        <span>Reg {u.registeredAt}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Pagination Bar */}
              <div className="px-4 py-3 border-t border-black/[0.06] flex items-center justify-between gap-3 bg-[#fbfbfd]">
                <span className="text-xs font-mono tabular-nums text-[#6e6e73]">
                  Page {safePage} of {totalPages}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="min-h-[38px] px-3 inline-flex items-center gap-1 rounded-xl border border-black/[0.1] bg-white text-xs font-medium text-[#1d1d1f] hover:bg-[#f5f5f7] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="min-h-[38px] px-3 inline-flex items-center gap-1 rounded-xl border border-black/[0.1] bg-white text-xs font-medium text-[#1d1d1f] hover:bg-[#f5f5f7] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </SectionCard>

        {/* User Details Screen */}
        <SectionCard
          title="User Details"
          subtitle={
            selectedUser
              ? `${selectedUser.id} · Sample profile inspection`
              : 'Select a user row to inspect details'
          }
          className="xl:col-span-5"
        >
          {!selectedUser ? (
            <div className="py-10 text-center text-xs text-[#6e6e73]">
              Choose any user from the directory to inspect account status, registration date, and workspace activity.
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3 pb-4 border-b border-black/[0.06]">
                <div className="min-w-0">
                  <h4 className="text-base font-semibold text-[#1d1d1f] truncate">
                    {selectedUser.name}
                  </h4>
                  <p className="text-xs text-[#6e6e73] truncate mt-0.5">
                    {selectedUser.email}
                  </p>
                </div>
                <AdminStatusLabel
                  label={selectedUser.status}
                  tone={STATUS_TONE[selectedUser.status]}
                />
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div>
                  <dt className="text-[#86868b]">Registration Date</dt>
                  <dd className="mt-0.5 font-mono tabular-nums font-medium text-[#1d1d1f]">
                    {selectedUser.registeredAt}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#86868b]">Last Active</dt>
                  <dd className="mt-0.5 font-mono tabular-nums font-medium text-[#1d1d1f]">
                    {selectedUser.lastActive}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#86868b]">Auth Method</dt>
                  <dd className="mt-0.5 font-medium text-[#1d1d1f]">
                    {selectedUser.authProvider}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#86868b]">Plan &amp; Locale</dt>
                  <dd className="mt-0.5 font-medium text-[#1d1d1f]">
                    {selectedUser.plan} · {selectedUser.locale}
                  </dd>
                </div>
              </dl>

              <div className="pt-4 border-t border-black/[0.06] space-y-2.5">
                <p className="text-xs font-semibold text-[#1d1d1f]">
                  Workspace Activity Overview (Sample)
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-[#f5f5f7] px-3.5 py-2.5">
                    <span className="text-[11px] text-[#6e6e73]">Records Logged</span>
                    <p className="text-lg font-semibold font-mono tabular-nums text-[#1d1d1f] mt-0.5">
                      {selectedUser.recordsLogged}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#f5f5f7] px-3.5 py-2.5">
                    <span className="text-[11px] text-[#6e6e73]">AI Turns (30d)</span>
                    <p className="text-lg font-semibold font-mono tabular-nums text-[#0071e3] mt-0.5">
                      {selectedUser.monthlyAiRequests}
                    </p>
                  </div>
                </div>
                <p className="text-xs text-[#6e6e73]">
                  Modules:{' '}
                  <span className="text-[#1d1d1f] font-medium">
                    {selectedUser.modulesUsed.join(' · ')}
                  </span>
                </p>
              </div>

              <div className="pt-4 border-t border-black/[0.06] flex flex-wrap items-center gap-2">
                {selectedUser.status !== 'Active' && (
                  <button
                    type="button"
                    onClick={() => handlePreviewStatusUpdate(selectedUser.id, 'Active')}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Mark Active (Preview)</span>
                  </button>
                )}
                {selectedUser.status !== 'Suspended' && (
                  <button
                    type="button"
                    onClick={() => handlePreviewStatusUpdate(selectedUser.id, 'Suspended')}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/[0.12] bg-white hover:bg-[#fef2f2] hover:text-[#c92a2a] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>Suspend (Preview)</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
};
