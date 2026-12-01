import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Megaphone, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AdminAnnouncement } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface AnnouncementsScreenProps {
  accessToken: string;
  onDataChanged?: () => void;
}

const SEVERITY_TONES: Record<AdminAnnouncement['severity'], AdminTone> = {
  info: 'accent',
  success: 'positive',
  warning: 'warning',
  critical: 'danger'
};

function formatDateTime(iso: string): string {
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

export const AnnouncementsScreen: React.FC<AnnouncementsScreenProps> = ({
  accessToken,
  onDataChanged
}) => {
  const [announcements, setAnnouncements] = useState<AdminAnnouncement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [severity, setSeverity] = useState<AdminAnnouncement['severity']>('info');
  const [audience, setAudience] = useState<AdminAnnouncement['audience']>('all');
  const [isPublished, setIsPublished] = useState(false);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAnnouncements = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/announcements', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as {
        announcements?: AdminAnnouncement[];
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError(payload.error || 'Unable to load announcements from Supabase.');
        return;
      }
      setAnnouncements(Array.isArray(payload.announcements) ? payload.announcements : []);
    } catch {
      if (mountedRef.current) {
        setError('Network error while connecting to /api/admin/announcements.');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [accessToken]);

  useEffect(() => {
    void loadAnnouncements();
  }, [loadAnnouncements]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/announcements', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          title,
          body,
          severity,
          audience,
          isPublished
        })
      });
      const payload = (await res.json().catch(() => ({}))) as {
        announcement?: AdminAnnouncement | null;
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to save announcement.');
        return;
      }
      setTitle('');
      setBody('');
      setSeverity('info');
      setAudience('all');
      setIsPublished(false);
      await loadAnnouncements();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while creating announcement.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleTogglePublished = async (item: AdminAnnouncement) => {
    if (!accessToken || busyId) return;
    setActionError(null);
    setBusyId(item.id);
    try {
      const res = await fetch('/api/admin/announcements', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          id: item.id,
          isPublished: !item.is_published
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to update announcement status.');
        return;
      }
      await loadAnnouncements();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while updating announcement.');
      }
    } finally {
      if (mountedRef.current) {
        setBusyId(null);
      }
    }
  };

  const handleDelete = async (item: AdminAnnouncement) => {
    if (!accessToken || busyId) return;
    setActionError(null);
    setBusyId(item.id);
    try {
      const res = await fetch(`/api/admin/announcements?id=${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to delete announcement.');
        return;
      }
      await loadAnnouncements();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while deleting announcement.');
      }
    } finally {
      if (mountedRef.current) {
        setBusyId(null);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Create Announcement Form */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
              Create Workspace Announcement
            </h2>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Persists announcements in <span className="font-mono">public.admin_announcements</span> with audit logging.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAnnouncements()}
            disabled={loading}
            className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              required
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Announcement headline..."
              className="md:col-span-2 min-h-[40px] px-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] focus:outline-none focus:ring-2 focus:ring-[#0071e3]/25 focus:border-[#0071e3]"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as AdminAnnouncement['severity'])}
                aria-label="Severity"
                className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
              >
                <option value="info">Info</option>
                <option value="success">Success</option>
                <option value="warning">Warning</option>
                <option value="critical">Critical</option>
              </select>
              <select
                value={audience}
                onChange={(e) => setAudience(e.target.value as AdminAnnouncement['audience'])}
                aria-label="Audience"
                className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
              >
                <option value="all">All Users</option>
                <option value="authenticated">Signed In</option>
                <option value="new_users">New Users</option>
              </select>
            </div>
          </div>

          <textarea
            required
            rows={3}
            maxLength={4000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Write the message users will see..."
            className="w-full p-3.5 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] focus:outline-none focus:ring-2 focus:ring-[#0071e3]/25 focus:border-[#0071e3]"
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[#1d1d1f] cursor-pointer">
              <input
                type="checkbox"
                checked={isPublished}
                onChange={(e) => setIsPublished(e.target.checked)}
                className="rounded border-black/20 text-[#0071e3]"
              />
              <span>Publish immediately after saving</span>
            </label>

            <button
              type="submit"
              disabled={submitting || !title.trim() || !body.trim()}
              className="min-h-[40px] px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{submitting ? 'Saving...' : 'Save Announcement'}</span>
            </button>
          </div>
        </form>

        {actionError && (
          <div className="rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] px-3.5 py-2.5 text-xs text-[#c92a2a]">
            {actionError}
          </div>
        )}
      </section>

      {/* Live Announcements List */}
      {loading && announcements.length === 0 ? (
        <AdminLoadingState label="Loading live announcements from Supabase..." />
      ) : error ? (
        <AdminErrorState message={error} onRetry={() => void loadAnnouncements()} />
      ) : announcements.length === 0 ? (
        <AdminEmptyState
          icon={<Megaphone className="w-5 h-5" />}
          title="No announcements recorded yet"
          description="Create your first draft or published workspace announcement above."
        />
      ) : (
        <section className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
          {announcements.map((item) => (
            <article key={item.id} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-sm font-semibold text-[#1d1d1f]">{item.title}</h3>
                  <AdminStatusLabel
                    label={item.is_published ? 'Published' : 'Draft'}
                    tone={item.is_published ? 'positive' : 'neutral'}
                  />
                  <AdminStatusLabel
                    label={item.severity}
                    tone={SEVERITY_TONES[item.severity] || 'neutral'}
                  />
                  <span className="text-[11px] font-mono text-[#86868b]">
                    audience: {item.audience}
                  </span>
                </div>
                <p className="text-xs text-[#424245] leading-relaxed whitespace-pre-wrap">
                  {item.body}
                </p>
                <p className="text-[11px] text-[#86868b] font-mono">
                  Created {formatDateTime(item.created_at)}
                  {item.created_by_email ? ` · by ${item.created_by_email}` : ''}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => void handleTogglePublished(item)}
                  className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] cursor-pointer disabled:opacity-50"
                >
                  {item.is_published ? 'Unpublish' : 'Publish'}
                </button>
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => void handleDelete(item)}
                  aria-label={`Delete ${item.title}`}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] hover:bg-[#fee2e2] text-[#c92a2a] cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
