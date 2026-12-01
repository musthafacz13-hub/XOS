import React, { useMemo, useState } from 'react';
import { ArrowLeft, LifeBuoy, Search, Send } from 'lucide-react';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  SELECT_CLASS,
  SectionCard,
  SegmentedControl,
  TEXTAREA_CLASS
} from '../../ui';
import {
  PLACEHOLDER_TICKETS,
  PlaceholderSupportTicket,
  PreviewDataMode,
  SupportTicketPriority,
  SupportTicketStatus
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface SupportScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

const STATUS_TABS: Array<{ id: 'All' | SupportTicketStatus; label: string }> = [
  { id: 'All', label: 'All' },
  { id: 'Open', label: 'Open' },
  { id: 'In Progress', label: 'In Progress' },
  { id: 'Resolved', label: 'Resolved' }
];

const STATUS_TONE: Record<SupportTicketStatus, AdminTone> = {
  Open: 'warning',
  'In Progress': 'accent',
  Resolved: 'positive'
};

const PRIORITY_TONE: Record<SupportTicketPriority, AdminTone> = {
  Urgent: 'danger',
  High: 'warning',
  Normal: 'neutral',
  Low: 'neutral'
};

export const SupportScreen: React.FC<SupportScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [tickets, setTickets] = useState<PlaceholderSupportTicket[]>(PLACEHOLDER_TICKETS);
  const [statusFilter, setStatusFilter] = useState<'All' | SupportTicketStatus>('All');
  const [priorityFilter, setPriorityFilter] = useState<'All' | SupportTicketPriority>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(PLACEHOLDER_TICKETS[0]?.id || null);
  const [mobileShowingDetail, setMobileShowingDetail] = useState(false);
  const [replyText, setReplyText] = useState('');

  const filteredTickets = useMemo(() => {
    if (dataMode === 'empty') return [];
    const q = searchQuery.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter !== 'All' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'All' && t.priority !== priorityFilter) return false;
      if (!q) return true;
      return (
        t.subject.toLowerCase().includes(q) ||
        t.userName.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q)
      );
    });
  }, [dataMode, priorityFilter, searchQuery, statusFilter, tickets]);

  const activeTicket = useMemo(
    () =>
      dataMode === 'empty'
        ? null
        : tickets.find((t) => t.id === selectedId) || filteredTickets[0] || null,
    [dataMode, filteredTickets, selectedId, tickets]
  );

  const handleUpdateTicketField = (
    ticketId: string,
    patch: Partial<Pick<PlaceholderSupportTicket, 'status' | 'priority'>>
  ) => {
    setTickets((prev) =>
      prev.map((t) =>
        t.id === ticketId ? { ...t, ...patch, updatedAt: 'Updated in preview' } : t
      )
    );
  };

  const handleSendReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket || !replyText.trim()) return;
    setTickets((prev) =>
      prev.map((t) =>
        t.id === activeTicket.id
          ? {
              ...t,
              status: t.status === 'Open' ? 'In Progress' : t.status,
              updatedAt: 'Just now (Preview)',
              replies: [
                ...t.replies,
                {
                  id: `rep-${Date.now()}`,
                  author: 'Admin Operator (Preview)',
                  role: 'admin',
                  message: replyText.trim(),
                  timestamp: 'Just now (Preview)'
                }
              ]
            }
          : t
      )
    );
    setReplyText('');
  };

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="Support"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<LifeBuoy className="w-5 h-5" />}
          title="Support queue is empty"
          description="No support inbox backend is wired in Phase 1. Switch back to sample preview to test filters, priority triage, and reply threads."
          actionLabel="Load sample tickets"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Support"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {/* Filter Bar */}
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
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search sample tickets by subject, user, or ID…"
              aria-label="Search support tickets"
              className={`${INPUT_CLASS} pl-10`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="overflow-x-auto max-w-full">
              <SegmentedControl
                options={STATUS_TABS}
                value={statusFilter}
                onChange={setStatusFilter}
                ariaLabel="Filter tickets by status"
              />
            </div>

            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'All' | SupportTicketPriority)}
              aria-label="Filter tickets by priority"
              className={`${SELECT_CLASS} w-auto min-w-[134px]`}
            >
              <option value="All">All Priorities</option>
              <option value="Urgent">Urgent</option>
              <option value="High">High</option>
              <option value="Normal">Normal</option>
              <option value="Low">Low</option>
            </select>
          </div>
        </div>
      </SectionCard>

      {/* Master-Detail Ticket Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <SectionCard
          title="Support Requests"
          subtitle={`${filteredTickets.length} sample tickets`}
          padding="none"
          className={`lg:col-span-5 ${mobileShowingDetail ? 'hidden lg:block' : 'block'}`}
        >
          {filteredTickets.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#6e6e73]">
              No sample tickets match these status and priority filters.
            </div>
          ) : (
            <div className="divide-y divide-black/[0.06]">
              {filteredTickets.map((t) => {
                const selected = activeTicket?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(t.id);
                      setMobileShowingDetail(true);
                    }}
                    className={`w-full text-left px-4 py-3.5 space-y-1.5 transition-colors cursor-pointer ${
                      selected ? 'bg-[#e8f2ff]/60' : 'hover:bg-[#fbfbfd]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono tabular-nums text-[#86868b]">
                        {t.id} · {t.category}
                      </span>
                      <AdminStatusLabel label={t.priority} tone={PRIORITY_TONE[t.priority]} />
                    </div>
                    <p className="text-[13px] font-semibold text-[#1d1d1f] line-clamp-1">
                      {t.subject}
                    </p>
                    <div className="flex items-center justify-between gap-2 text-xs text-[#6e6e73]">
                      <span className="truncate">{t.userName}</span>
                      <AdminStatusLabel label={t.status} tone={STATUS_TONE[t.status]} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title={activeTicket ? activeTicket.subject : 'Ticket Details'}
          subtitle={
            activeTicket
              ? `${activeTicket.id} · ${activeTicket.userName} (${activeTicket.userEmail})`
              : 'Select a support ticket to inspect'
          }
          action={
            mobileShowingDetail ? (
              <button
                type="button"
                onClick={() => setMobileShowingDetail(false)}
                className="lg:hidden min-h-[38px] px-3 rounded-xl border border-black/[0.1] bg-white text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Queue</span>
              </button>
            ) : undefined
          }
          className={`lg:col-span-7 ${!mobileShowingDetail && filteredTickets.length > 0 ? 'hidden lg:block' : 'block'}`}
        >
          {!activeTicket ? (
            <div className="py-10 text-center text-xs text-[#6e6e73]">
              Select any support request from the list to view conversation history and triage controls.
            </div>
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-black/[0.06]">
                <div>
                  <label htmlFor="tkt-status" className="block text-[11px] font-medium text-[#86868b] mb-1">
                    Status (Preview)
                  </label>
                  <select
                    id="tkt-status"
                    value={activeTicket.status}
                    onChange={(e) =>
                      handleUpdateTicketField(activeTicket.id, {
                        status: e.target.value as SupportTicketStatus
                      })
                    }
                    className={SELECT_CLASS}
                  >
                    <option value="Open">Open</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Resolved">Resolved</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="tkt-priority" className="block text-[11px] font-medium text-[#86868b] mb-1">
                    Priority (Preview)
                  </label>
                  <select
                    id="tkt-priority"
                    value={activeTicket.priority}
                    onChange={(e) =>
                      handleUpdateTicketField(activeTicket.id, {
                        priority: e.target.value as SupportTicketPriority
                      })
                    }
                    className={SELECT_CLASS}
                  >
                    <option value="Urgent">Urgent</option>
                    <option value="High">High</option>
                    <option value="Normal">Normal</option>
                    <option value="Low">Low</option>
                  </select>
                </div>
              </div>

              <div className="space-y-3">
                {activeTicket.replies.map((rep) => (
                  <div
                    key={rep.id}
                    className={`rounded-2xl p-3.5 text-xs space-y-1.5 ${
                      rep.role === 'admin'
                        ? 'bg-[#e8f2ff]/60 border border-[#0071e3]/15'
                        : 'bg-[#f5f5f7]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#1d1d1f]">{rep.author}</span>
                      <span className="font-mono tabular-nums text-[11px] text-[#86868b]">
                        {rep.timestamp}
                      </span>
                    </div>
                    <p className="text-[13px] text-[#1d1d1f] leading-relaxed">{rep.message}</p>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSendReply} className="pt-3 border-t border-black/[0.06] space-y-2.5">
                <textarea
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Write a preview support reply…"
                  aria-label="Reply to support ticket"
                  className={TEXTAREA_CLASS}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#86868b]">
                    Updates Phase 1 UI state only · Created {activeTicket.createdAt}
                  </span>
                  <button
                    type="submit"
                    disabled={!replyText.trim()}
                    className={ACCENT_BUTTON_CLASS}
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Add Reply</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
};
