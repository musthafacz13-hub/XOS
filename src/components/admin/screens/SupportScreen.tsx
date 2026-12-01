import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LifeBuoy, RefreshCw, Send } from 'lucide-react';
import { SupportTicketItem, SupportTicketMessage } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface SupportScreenProps {
  accessToken: string;
  onDataChanged?: () => void;
}

const STATUS_TONE: Record<SupportTicketItem['status'], AdminTone> = {
  open: 'warning',
  in_progress: 'accent',
  resolved: 'positive',
  closed: 'neutral'
};

const PRIORITY_TONE: Record<SupportTicketItem['priority'], AdminTone> = {
  low: 'neutral',
  normal: 'accent',
  high: 'warning',
  urgent: 'danger'
};

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export const SupportScreen: React.FC<SupportScreenProps> = ({ accessToken, onDataChanged }) => {
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [tickets, setTickets] = useState<SupportTicketItem[]>([]);
  const [messages, setMessages] = useState<SupportTicketMessage[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadQueue = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter !== 'all' ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const res = await fetch(`/api/admin/support${qs}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as {
        tickets?: SupportTicketItem[];
        messages?: SupportTicketMessage[];
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError(payload.error || 'Failed to load support queue from Supabase.');
        return;
      }
      const nextTickets = Array.isArray(payload.tickets) ? payload.tickets : [];
      const nextMessages = Array.isArray(payload.messages) ? payload.messages : [];
      setTickets(nextTickets);
      setMessages(nextMessages);
      setSelectedTicketId((prev) => {
        if (prev && nextTickets.some((t) => t.id === prev)) return prev;
        return nextTickets[0]?.id ?? null;
      });
    } catch {
      if (mountedRef.current) {
        setError('Network error while connecting to /api/admin/support.');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [accessToken, statusFilter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.id === selectedTicketId) ?? null,
    [selectedTicketId, tickets]
  );

  const selectedMessages = useMemo(
    () => messages.filter((m) => m.ticket_id === selectedTicketId),
    [messages, selectedTicketId]
  );

  const handleUpdateTicket = async (
    ticketId: string,
    updates: { status?: SupportTicketItem['status']; priority?: SupportTicketItem['priority'] }
  ) => {
    if (!accessToken || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/support', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ ticketId, ...updates })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to update support ticket.');
        return;
      }
      await loadQueue();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while updating ticket.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !selectedTicket || !replyText.trim() || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/support', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          ticketId: selectedTicket.id,
          message: replyText.trim()
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to send reply.');
        return;
      }
      setReplyText('');
      await loadQueue();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while posting support reply.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="space-y-5">
      {/* Filter Header */}
      <div className="rounded-2xl border border-black/[0.08] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'open', 'in_progress', 'resolved', 'closed'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`min-h-[34px] px-3 rounded-xl text-xs font-medium capitalize transition-colors cursor-pointer ${
                statusFilter === status
                  ? 'bg-[#0071e3] text-white'
                  : 'bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#ebebef]'
              }`}
            >
              {status.replace('_', ' ')}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void loadQueue()}
          disabled={loading}
          className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
      </div>

      {actionError && (
        <div className="rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] px-4 py-2.5 text-xs text-[#c92a2a]">
          {actionError}
        </div>
      )}

      {loading && tickets.length === 0 ? (
        <AdminLoadingState label="Loading live support tickets from Supabase..." />
      ) : error ? (
        <AdminErrorState message={error} onRetry={() => void loadQueue()} />
      ) : tickets.length === 0 ? (
        <AdminEmptyState
          icon={<LifeBuoy className="w-5 h-5" />}
          title="No support tickets in this view"
          description="When OVELIS users submit support requests to public.support_tickets, they will appear here for triage and replies."
        />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <div className="xl:col-span-1 rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden h-fit">
            {tickets.map((ticket) => {
              const selected = ticket.id === selectedTicket?.id;
              return (
                <button
                  key={ticket.id}
                  type="button"
                  onClick={() => setSelectedTicketId(ticket.id)}
                  className={`w-full text-left p-4 transition-colors cursor-pointer space-y-1.5 ${
                    selected ? 'bg-[#e8f2ff]/45' : 'hover:bg-[#fbfbfd]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1d1d1f] truncate">
                      {ticket.subject}
                    </span>
                    <AdminStatusLabel
                      label={ticket.status.replace('_', ' ')}
                      tone={STATUS_TONE[ticket.status] || 'neutral'}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#6e6e73]">
                    <span className="truncate">{ticket.user_email || ticket.user_id}</span>
                    <AdminStatusLabel
                      label={ticket.priority}
                      tone={PRIORITY_TONE[ticket.priority] || 'neutral'}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          <div className="xl:col-span-2 rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
            {selectedTicket ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-black/[0.06] pb-4">
                  <div className="space-y-1 min-w-0">
                    <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
                      {selectedTicket.subject}
                    </h2>
                    <p className="text-xs text-[#6e6e73]">
                      {selectedTicket.user_email || selectedTicket.user_id} · Category:{' '}
                      <span className="font-mono">{selectedTicket.category}</span> · Updated{' '}
                      {formatDateTime(selectedTicket.updated_at)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Ticket priority"
                      value={selectedTicket.priority}
                      disabled={submitting}
                      onChange={(e) =>
                        void handleUpdateTicket(selectedTicket.id, {
                          priority: e.target.value as SupportTicketItem['priority']
                        })
                      }
                      className="min-h-[34px] px-2.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
                    >
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                    <select
                      aria-label="Ticket status"
                      value={selectedTicket.status}
                      disabled={submitting}
                      onChange={(e) =>
                        void handleUpdateTicket(selectedTicket.id, {
                          status: e.target.value as SupportTicketItem['status']
                        })
                      }
                      className="min-h-[34px] px-2.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
                    >
                      <option value="open">Open</option>
                      <option value="in_progress">In Progress</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
                  {selectedMessages.length === 0 ? (
                    <p className="text-xs text-[#86868b] py-4 text-center">
                      No messages recorded for this ticket yet.
                    </p>
                  ) : (
                    selectedMessages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`rounded-xl p-3.5 text-xs space-y-1 border ${
                          msg.sender_role === 'admin'
                            ? 'bg-[#e8f2ff]/45 border-[#0071e3]/20'
                            : 'bg-[#fbfbfd] border-black/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[#6e6e73]">
                          <span className="font-semibold text-[#1d1d1f]">
                            {msg.sender_role === 'admin' ? 'OVELIS Admin' : 'User'} ·{' '}
                            {msg.sender_email || msg.sender_user_id}
                          </span>
                          <span className="font-mono">{formatDateTime(msg.created_at)}</span>
                        </div>
                        <p className="text-[#1d1d1f] whitespace-pre-wrap leading-relaxed">
                          {msg.message}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={(e) => void handleSendReply(e)} className="pt-2 border-t border-black/[0.06] space-y-2.5">
                  <textarea
                    rows={3}
                    maxLength={5000}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Write an administrator reply..."
                    className="w-full p-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] focus:outline-none focus:ring-2 focus:ring-[#0071e3]/25 focus:border-[#0071e3]"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submitting || !replyText.trim()}
                      className="min-h-[38px] px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Sending...' : 'Send Admin Reply'}</span>
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <p className="text-xs text-[#6e6e73]">Select a support ticket to view conversation details.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
