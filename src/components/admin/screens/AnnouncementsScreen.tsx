import React, { useMemo, useState } from 'react';
import { Megaphone, Plus, Send, Trash2 } from 'lucide-react';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard,
  SegmentedControl,
  TEXTAREA_CLASS
} from '../../ui';
import {
  PLACEHOLDER_ANNOUNCEMENTS,
  PlaceholderAnnouncement,
  PreviewDataMode
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface AnnouncementsScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

const FILTER_OPTIONS = [
  { id: 'All' as const, label: 'All' },
  { id: 'Published' as const, label: 'Published' },
  { id: 'Draft' as const, label: 'Drafts' }
];

export const AnnouncementsScreen: React.FC<AnnouncementsScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [announcements, setAnnouncements] = useState<PlaceholderAnnouncement[]>(
    PLACEHOLDER_ANNOUNCEMENTS
  );
  const [statusFilter, setStatusFilter] = useState<'All' | 'Published' | 'Draft'>('All');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<PlaceholderAnnouncement['audience']>('All Users');
  const [placement, setPlacement] = useState<PlaceholderAnnouncement['placement']>("What's New Sheet");
  const [feedback, setFeedback] = useState<string | null>(null);

  const visibleAnnouncements = useMemo(() => {
    if (dataMode === 'empty') return [];
    return announcements.filter((item) =>
      statusFilter === 'All' ? true : item.status === statusFilter
    );
  }, [announcements, dataMode, statusFilter]);

  const handleCreateAnnouncement = (targetStatus: 'Draft' | 'Published') => {
    if (!title.trim() || !summary.trim()) {
      setFeedback('Enter a headline and concise summary before saving.');
      return;
    }

    const created: PlaceholderAnnouncement = {
      id: `ann-${Date.now().toString().slice(-4)}`,
      title: title.trim(),
      summary: summary.trim(),
      body: body.trim() || summary.trim(),
      audience,
      placement,
      status: targetStatus,
      updatedAt: 'Just now · UI Preview',
      author: 'Admin Operator (Preview)'
    };

    setAnnouncements((prev) => [created, ...prev]);
    setTitle('');
    setSummary('');
    setBody('');
    if (dataMode === 'empty') {
      onChangeDataMode('sample');
    }
    setFeedback(
      targetStatus === 'Published'
        ? 'Announcement added as Published in Phase 1 preview state.'
        : 'Announcement saved to Drafts in Phase 1 preview state.'
    );
  };

  const handleToggleStatus = (id: string) => {
    setAnnouncements((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              status: item.status === 'Published' ? 'Draft' : 'Published',
              updatedAt: 'Updated in preview'
            }
          : item
      )
    );
  };

  const handleDelete = (id: string) => {
    setAnnouncements((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Announcements"
        isEmpty={dataMode === 'empty'}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Create Announcement Interface */}
        <SectionCard
          title="Create Announcement"
          subtitle="Compose draft or published workspace updates (local UI preview)"
          className="lg:col-span-5"
        >
          <div className="space-y-3.5">
            <div>
              <label htmlFor="ann-title" className={LABEL_CLASS}>
                Headline
              </label>
              <input
                id="ann-title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setFeedback(null);
                }}
                placeholder="e.g. OVELIS AI Voice Improvements"
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="ann-summary" className={LABEL_CLASS}>
                Short Summary
              </label>
              <input
                id="ann-summary"
                type="text"
                value={summary}
                onChange={(e) => {
                  setSummary(e.target.value);
                  setFeedback(null);
                }}
                placeholder="One-line summary shown in banners and history"
                className={INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ann-audience" className={LABEL_CLASS}>
                  Target Audience
                </label>
                <select
                  id="ann-audience"
                  value={audience}
                  onChange={(e) => setAudience(e.target.value as PlaceholderAnnouncement['audience'])}
                  className={SELECT_CLASS}
                >
                  <option value="All Users">All Users</option>
                  <option value="Free Tier">Free Tier</option>
                  <option value="Pro Subscribers">Pro Subscribers</option>
                  <option value="Mobile PWA">Mobile PWA</option>
                </select>
              </div>
              <div>
                <label htmlFor="ann-placement" className={LABEL_CLASS}>
                  Surface Placement
                </label>
                <select
                  id="ann-placement"
                  value={placement}
                  onChange={(e) =>
                    setPlacement(e.target.value as PlaceholderAnnouncement['placement'])
                  }
                  className={SELECT_CLASS}
                >
                  <option value="What's New Sheet">What&apos;s New Sheet</option>
                  <option value="In-App Banner">In-App Banner</option>
                  <option value="Workspace Notice">Workspace Notice</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="ann-body" className={LABEL_CLASS}>
                Detailed Message
              </label>
              <textarea
                id="ann-body"
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Clear, concise release notes for OVELIS users…"
                className={TEXTAREA_CLASS}
              />
            </div>

            {feedback && (
              <p className="text-xs text-[#0071e3] font-medium">{feedback}</p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleCreateAnnouncement('Published')}
                className={ACCENT_BUTTON_CLASS}
              >
                <Send className="w-3.5 h-3.5" />
                <span>Publish (Preview)</span>
              </button>
              <button
                type="button"
                onClick={() => handleCreateAnnouncement('Draft')}
                className={SECONDARY_BUTTON_CLASS}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Save Draft</span>
              </button>
            </div>
          </div>
        </SectionCard>

        {/* Announcement History */}
        <SectionCard
          title="Announcement History"
          subtitle="Manage published notices and unfinished drafts"
          action={
            <SegmentedControl
              options={FILTER_OPTIONS}
              value={statusFilter}
              onChange={setStatusFilter}
              ariaLabel="Filter announcements by status"
            />
          }
          padding="none"
          className="lg:col-span-7"
        >
          {visibleAnnouncements.length === 0 ? (
            <div className="p-6">
              <AdminEmptyState
                icon={<Megaphone className="w-5 h-5" />}
                title="No announcements in this state"
                description="Compose a new announcement on the left or restore sample preview announcements."
                actionLabel={dataMode === 'empty' ? 'Load sample announcements' : undefined}
                onAction={dataMode === 'empty' ? () => onChangeDataMode('sample') : undefined}
              />
            </div>
          ) : (
            <div className="divide-y divide-black/[0.06]">
              {visibleAnnouncements.map((item) => (
                <div key={item.id} className="p-4 sm:p-5 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <h4 className="text-sm font-semibold text-[#1d1d1f]">{item.title}</h4>
                      <p className="text-xs text-[#6e6e73]">
                        {item.audience}
                        <span className="mx-1.5 text-[#86868b]" aria-hidden="true">·</span>
                        {item.placement}
                        <span className="mx-1.5 text-[#86868b]" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{item.updatedAt}</span>
                      </p>
                    </div>
                    <AdminStatusLabel
                      label={item.status}
                      tone={item.status === 'Published' ? 'positive' : 'warning'}
                    />
                  </div>

                  <p className="text-xs text-[#6e6e73] leading-relaxed">{item.body}</p>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] text-[#86868b]">{item.author}</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(item.id)}
                        className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] cursor-pointer py-1 px-2"
                      >
                        {item.status === 'Published' ? 'Move to Draft' : 'Publish'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        aria-label={`Delete ${item.title}`}
                        className="p-1.5 rounded-lg text-[#86868b] hover:text-[#c92a2a] hover:bg-[#fef2f2] transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
};
