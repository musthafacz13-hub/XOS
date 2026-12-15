import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  WifiOff,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { notesService } from '../../services/notesService';
import { Note, NoteFormInput } from '../../types/notes';
import {
  buildMemoUpdatePayload,
  formatNoteDetailedTimestamp,
  validateNoteInput
} from '../../utils/noteValidation';
import { extractPlainTextFromMarkdown } from '../../utils/memoMarkdown';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  ACCENT_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SectionCard,
  SUBTLE_BUTTON_CLASS
} from '../ui';
import { NotesList } from './NotesList';
import { MemoDraftState, NoteEditor } from './NoteEditor';
import { DeleteNoteDialog } from './DeleteNoteDialog';
import { NotesEmptyState } from './NotesEmptyState';

type NotesFilterTab = 'active' | 'archived';
type NotesSortOrder = 'updated_desc' | 'updated_asc';

function toDraftFromNote(note: Note): MemoDraftState {
  return {
    title: note.title || '',
    targetDate: note.targetDate || null,
    content: note.content || ''
  };
}

const EMPTY_DRAFT: MemoDraftState = {
  title: '',
  targetDate: null,
  content: ''
};

export const NotesView: React.FC = () => {
  const { user } = useAuth();
  const { isOffline } = useConnectivity();

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filterTab, setFilterTab] = useState<NotesFilterTab>('active');
  const [sortOrder, setSortOrder] = useState<NotesSortOrder>('updated_desc');
  const [visibleLimit, setVisibleLimit] = useState(50);

  useEffect(() => {
    setVisibleLimit(50);
  }, [deferredSearchQuery, filterTab, sortOrder]);

  // Overview <-> White Paper Editor mode
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [draftSeq, setDraftSeq] = useState<number>(1);
  const [activeDraft, setActiveDraft] = useState<MemoDraftState>(EMPTY_DRAFT);
  const [focusTitleSignal, setFocusTitleSignal] = useState<number>(0);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState<boolean>(false);

  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [feedbackNotice, setFeedbackNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSavingRef = useRef<boolean>(false);
  const isDeletingRef = useRef<boolean>(false);

  const showFeedback = useCallback((type: 'success' | 'error', text: string) => {
    if (!mountedRef.current) return;
    setFeedbackNotice({ type, text });
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setFeedbackNotice(null);
      }
    }, 4000);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const loadNotes = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    const controller = new AbortController();

    setLoading(true);
    setFetchError(null);

    try {
      const records = await notesService.listNotes(controller.signal);
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      setNotes(records);
    } catch (err) {
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      if (import.meta.env?.DEV) {
        console.error('Failed to load notes:', err);
      }
      setFetchError(
        sanitizeDatabaseErrorMessage(err, 'Could not load your saved notes. Please check your connection and try again.')
      );
    } finally {
      if (mountedRef.current && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setNotes([]);
      setIsEditorOpen(false);
      setEditingNoteId(null);
      setActiveDraft(EMPTY_DRAFT);
      setLoading(false);
      return;
    }
    loadNotes();
  }, [user?.id, loadNotes]);

  const wasOfflineRef = useRef<boolean>(isOffline);
  useEffect(() => {
    if (wasOfflineRef.current && !isOffline && user?.id) {
      void loadNotes();
    }
    wasOfflineRef.current = isOffline;
  }, [isOffline, user?.id, loadNotes]);

  const filteredNotes = useMemo(() => {
    const query = deferredSearchQuery.trim().toLowerCase();
    const list = notes.filter((note) => {
      if (filterTab === 'archived') {
        if (note.status !== 'archived') return false;
      } else if (note.status === 'archived') {
        return false;
      }

      if (query) {
        const titleMatch = note.title.toLowerCase().includes(query);
        const rawMatch = note.content.toLowerCase().includes(query);
        const plainMatch = extractPlainTextFromMarkdown(note.content).toLowerCase().includes(query);
        if (!titleMatch && !rawMatch && !plainMatch) {
          return false;
        }
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const aTime = new Date(a.updatedAt || a.createdAt).getTime() || 0;
      const bTime = new Date(b.updatedAt || b.createdAt).getTime() || 0;
      return sortOrder === 'updated_asc' ? aTime - bTime : bTime - aTime;
    });
  }, [notes, deferredSearchQuery, filterTab, sortOrder]);

  const visibleNotes = useMemo(
    () => filteredNotes.slice(0, visibleLimit),
    [filteredNotes, visibleLimit]
  );

  const activeCount = useMemo(
    () => notes.filter(n => n.status !== 'archived').length,
    [notes]
  );
  const archivedCount = useMemo(
    () => notes.filter(n => n.status === 'archived').length,
    [notes]
  );

  const editingNote = useMemo(() => {
    if (!editingNoteId) return null;
    return notes.find(n => n.id === editingNoteId) || null;
  }, [notes, editingNoteId]);

  const handleOpenNewNote = useCallback(() => {
    if (isOffline) {
      showFeedback('error', 'You are currently offline. You can view only.');
      return;
    }
    setSaveError(null);
    setEditingNoteId(null);
    setActiveDraft(EMPTY_DRAFT);
    setDraftSeq(seq => seq + 1);
    setIsEditorOpen(true);
  }, [isOffline, showFeedback]);

  const handleOpenExistingNote = useCallback((note: Note) => {
    setSaveError(null);
    setEditingNoteId(note.id);
    setActiveDraft(toDraftFromNote(note));
    setDraftSeq(seq => seq + 1);
    setIsEditorOpen(true);
  }, []);

  const handleBackToOverview = useCallback(() => {
    if (isSavingRef.current) return;
    setSaveError(null);
    setIsEditorOpen(false);
    setEditingNoteId(null);
    setActiveDraft(EMPTY_DRAFT);
  }, []);

  const handleDraftChange = useCallback((nextDraft: MemoDraftState) => {
    setActiveDraft(nextDraft);
    if (saveError) {
      setSaveError(null);
    }
  }, [saveError]);

  const handleSaveNote = useCallback(async () => {
    if (isSavingRef.current || isSaving) return;
    if (isOffline) {
      setSaveError('You are currently offline. You can view only.');
      return;
    }

    const trimmedTitle = activeDraft.title.trim();
    if (!trimmedTitle) {
      setSaveError('Please enter a note title before saving.');
      setFocusTitleSignal(sig => sig + 1);
      return;
    }

    const payload: NoteFormInput = editingNote
      ? buildMemoUpdatePayload(
          {
            title: trimmedTitle,
            content: activeDraft.content,
            targetDate: activeDraft.targetDate
          },
          editingNote
        )
      : {
          title: trimmedTitle,
          content: activeDraft.content,
          noteType: 'general',
          category: null,
          estimatedAmountInput: null,
          targetDateInput: activeDraft.targetDate || '',
          plannedYearInput: null,
          plannedMonthInput: null,
          status: 'pending',
          additionalDetailsInput: null
        };

    const validation = validateNoteInput(payload);
    if (!validation.ok) {
      setSaveError(validation.error);
      if (/title/i.test(validation.error)) {
        setFocusTitleSignal(sig => sig + 1);
      }
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setSaveError(null);

    try {
      let confirmed: Note;
      if (editingNote) {
        confirmed = await notesService.updateNote(
          editingNote.id,
          payload,
          editingNote.updatedAt
        );
        if (!mountedRef.current) return;
        setNotes(prev => prev.map(n => (n.id === confirmed.id ? confirmed : n)));
      } else {
        confirmed = await notesService.createNote(payload);
        if (!mountedRef.current) return;
        setNotes(prev => [confirmed, ...prev.filter(n => n.id !== confirmed.id)]);
        setFilterTab('active');
        setSearchQuery('');
      }

      setIsEditorOpen(false);
      setEditingNoteId(null);
      setActiveDraft(EMPTY_DRAFT);
      showFeedback('success', 'Note saved.');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to save note:', err);
      }
      if (mountedRef.current) {
        setSaveError(sanitizeDatabaseErrorMessage(err, 'Could not save note. Please try again.'));
      }
    } finally {
      isSavingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  }, [activeDraft, editingNote, isSaving, showFeedback]);

  const handleRestoreArchived = useCallback(async () => {
    if (!editingNote || editingNote.status !== 'archived' || isRestoring || isSavingRef.current) return;
    if (isOffline) {
      setSaveError('You are currently offline. You can view only.');
      return;
    }
    setIsRestoring(true);
    setSaveError(null);
    try {
      const restored = await notesService.updateNoteStatus(
        editingNote.id,
        'pending',
        editingNote.updatedAt
      );
      if (!mountedRef.current) return;
      setNotes(prev => prev.map(n => (n.id === restored.id ? restored : n)));
      setFilterTab('active');
      setIsEditorOpen(false);
      setEditingNoteId(null);
      setActiveDraft(EMPTY_DRAFT);
      showFeedback('success', 'Note restored.');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to restore note:', err);
      }
      if (mountedRef.current) {
        setSaveError(sanitizeDatabaseErrorMessage(err, 'Could not restore note.'));
      }
    } finally {
      if (mountedRef.current) {
        setIsRestoring(false);
      }
    }
  }, [editingNote, isRestoring, showFeedback]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || isDeletingRef.current) return;
    if (isOffline) {
      setDeleteError('You are currently offline. You can view only.');
      return;
    }

    isDeletingRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);

    try {
      await notesService.deleteNote(deleteTarget.id);
      if (!mountedRef.current) return;

      const deletedId = deleteTarget.id;
      setNotes(prev => prev.filter(n => n.id !== deletedId));
      setDeleteTarget(null);

      if (editingNoteId === deletedId) {
        setIsEditorOpen(false);
        setEditingNoteId(null);
        setActiveDraft(EMPTY_DRAFT);
      }

      showFeedback('success', 'Note deleted.');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to delete note:', err);
      }
      if (mountedRef.current) {
        setDeleteError(sanitizeDatabaseErrorMessage(err, 'Could not delete note. Please try again.'));
      }
    } finally {
      isDeletingRef.current = false;
      if (mountedRef.current) {
        setIsDeleting(false);
      }
    }
  }, [deleteTarget, editingNoteId, showFeedback]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const currentDraftKey = editingNote
    ? `note-${editingNote.id}-${draftSeq}`
    : `new-note-${draftSeq}`;

  // Clean White-Paper Editor View
  if (isEditorOpen) {
    return (
      <div className="space-y-4">
        {/* Minimal Top Navigation & Save/Print Controls (Hidden on Print) */}
        <div className="print:hidden w-full max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            disabled={isSaving}
            onClick={handleBackToOverview}
            className={SUBTLE_BUTTON_CLASS}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>All Notes</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSaving}
              onClick={handlePrint}
              className={SECONDARY_BUTTON_CLASS}
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>

            {editingNote && editingNote.status === 'archived' && (
              <button
                type="button"
                disabled={isSaving || isRestoring || isOffline}
                title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                onClick={handleRestoreArchived}
                className={SECONDARY_BUTTON_CLASS}
              >
                <RotateCcw className="w-4 h-4" />
                <span>Restore</span>
              </button>
            )}

            {editingNote && (
              <button
                type="button"
                disabled={isSaving || isOffline}
                title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                onClick={() => {
                  setDeleteError(null);
                  setDeleteTarget(editingNote);
                }}
                aria-label="Delete note"
                className="min-h-[44px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-[#c92a2a] bg-[#fef2f2] hover:bg-[#fee2e2] rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c92a2a] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" />
                <span className="hidden sm:inline">Delete</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSaving || isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              onClick={handleSaveNote}
              className={ACCENT_BUTTON_CLASS}
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving…</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Save</span>
                </>
              )}
            </button>
          </div>
        </div>

        {isOffline && (
          <div
            role="status"
            className="print:hidden w-full max-w-3xl mx-auto p-3 rounded-xl border border-black/[0.08] bg-[#f5f5f7] text-[#6e6e73] text-xs flex items-center gap-2"
          >
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>You are currently offline. You can view only.</span>
          </div>
        )}

        {/* Inline Validation / Save Error Banner */}
        {saveError && (
          <div
            role="alert"
            className="print:hidden w-full max-w-3xl mx-auto p-3 rounded-xl border bg-[#fef2f2] border-[#c92a2a]/20 text-[#991b1b] text-xs flex items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-[#c92a2a] shrink-0" />
              <span className="font-medium">{saveError}</span>
            </div>
            <button
              type="button"
              onClick={() => setSaveError(null)}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-black/[0.05] cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <NoteEditor
          draftKey={currentDraftKey}
          draft={activeDraft}
          autoFocusTitle={!editingNote && !isOffline}
          focusTitleSignal={focusTitleSignal}
          disabled={isSaving}
          readOnly={isOffline}
          updatedAtLabel={
            editingNote ? `Updated ${formatNoteDetailedTimestamp(editingNote.updatedAt)}` : null
          }
          onChange={handleDraftChange}
        />

        <DeleteNoteDialog
          isOpen={Boolean(deleteTarget)}
          noteTitle={deleteTarget?.title || 'this note'}
          isDeleting={isDeleting}
          error={deleteError}
          onConfirm={handleConfirmDelete}
          onCancel={() => {
            if (!isDeleting) {
              setDeleteError(null);
              setDeleteTarget(null);
            }
          }}
        />
      </div>
    );
  }

  // Notes Overview View
  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      <div className="print:hidden">
        <PageHeader
          title="Notes"
          description="Write and manage clean personal notes."
          actions={
            <button
              onClick={handleOpenNewNote}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={ACCENT_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>New Note</span>
            </button>
          }
        />
      </div>

      {/* Transient Confirmation / Error Notice */}
      {feedbackNotice && (
        <div
          role={feedbackNotice.type === 'error' ? 'alert' : 'status'}
          className={`print:hidden p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            feedbackNotice.type === 'error'
              ? 'bg-[#fef2f2] border-[#c92a2a]/20 text-[#991b1b]'
              : 'bg-[#f0fdf4] border-[#1f7a4c]/20 text-[#166534]'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackNotice.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-[#c92a2a] shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-[#1f7a4c] shrink-0" />
            )}
            <span className="font-medium">{feedbackNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackNotice(null)}
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-black/[0.05] cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-2.5 animate-pulse" aria-busy="true">
          <div className="h-11 bg-[#f5f5f7] rounded-xl" />
          <div className="h-20 bg-[#f5f5f7] rounded-xl" />
          <div className="h-20 bg-[#f5f5f7] rounded-xl" />
          <div className="h-20 bg-[#f5f5f7] rounded-xl" />
        </div>
      ) : fetchError ? (
        <SectionCard padding="lg" className="border-[#c92a2a]/20 bg-[#fef2f2]/60 text-center">
          <div className="space-y-3">
            <AlertCircle className="w-6 h-6 text-[#c92a2a] mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[#1d1d1f]">Unable to load notes</h3>
              <p className="text-xs text-[#6e6e73] max-w-md mx-auto">{fetchError}</p>
            </div>
            <button
              type="button"
              onClick={loadNotes}
              className={ACCENT_BUTTON_CLASS}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        </SectionCard>
      ) : notes.length === 0 ? (
        <NotesEmptyState onCreateNote={handleOpenNewNote} disabled={isOffline} />
      ) : (
        <div className="space-y-4">
          {/* Search & Minimal Sort / Archive Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes by title or content..."
                aria-label="Search notes by title or content"
                className="w-full min-h-[44px] sm:min-h-[40px] pl-10 pr-9 py-2 text-base md:text-sm text-[#1d1d1f] bg-[#f5f5f7] border border-transparent focus:bg-white focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 rounded-xl placeholder:text-[#86868b] transition-colors focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#1d1d1f] cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
              {archivedCount > 0 && (
                <div
                  className="inline-flex items-center gap-1 bg-[#f5f5f7] p-1 rounded-xl"
                  role="tablist"
                  aria-label="Filter notes"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filterTab === 'active'}
                    onClick={() => setFilterTab('active')}
                    className={`min-h-[36px] sm:min-h-[30px] px-2.5 py-1 text-xs rounded-lg whitespace-nowrap shrink-0 transition-all cursor-pointer tabular-nums ${
                      filterTab === 'active'
                        ? 'bg-white text-[#1d1d1f] font-semibold ring-1 ring-black/[0.06]'
                        : 'text-[#6e6e73] font-medium hover:text-[#1d1d1f]'
                    }`}
                  >
                    Notes ({activeCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filterTab === 'archived'}
                    onClick={() => setFilterTab('archived')}
                    className={`min-h-[36px] sm:min-h-[30px] px-2.5 py-1 text-xs rounded-lg whitespace-nowrap shrink-0 transition-all cursor-pointer tabular-nums ${
                      filterTab === 'archived'
                        ? 'bg-white text-[#1d1d1f] font-semibold ring-1 ring-black/[0.06]'
                        : 'text-[#6e6e73] font-medium hover:text-[#1d1d1f]'
                    }`}
                  >
                    Archived ({archivedCount})
                  </button>
                </div>
              )}

              <select
                aria-label="Sort notes"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as NotesSortOrder)}
                className="min-h-[40px] sm:min-h-[38px] px-3 py-1.5 text-base md:text-xs font-medium text-[#1d1d1f] bg-white border border-black/[0.1] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="updated_desc">Recently updated</option>
                <option value="updated_asc">Oldest first</option>
              </select>
            </div>
          </div>

          {filteredNotes.length === 0 ? (
            <div className="p-8 text-center bg-white border border-black/[0.08] rounded-xl space-y-2.5">
              <p className="text-sm font-medium text-[#1d1d1f]">
                {searchQuery.trim()
                  ? 'No matching notes'
                  : filterTab === 'archived'
                    ? 'No archived notes'
                    : 'No active notes'}
              </p>
              <p className="text-xs text-[#6e6e73]">
                {searchQuery.trim()
                  ? 'Try another search term or clear search.'
                  : filterTab === 'archived'
                    ? 'Archived notes will appear here.'
                    : 'Create a new note to get started.'}
              </p>
              {searchQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <NotesList
                notes={visibleNotes}
                onSelectNote={handleOpenExistingNote}
              />
              {filteredNotes.length > visibleNotes.length && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
                  <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                    Showing {visibleNotes.length} of {filteredNotes.length} notes
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit(limit => limit + 50)}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      Show 50 more
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleLimit(filteredNotes.length)}
                      className="min-h-[40px] px-3 py-2 text-xs font-medium text-[#0071e3] hover:bg-[#e8f2ff] rounded-xl transition-colors cursor-pointer"
                    >
                      Show all
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <DeleteNoteDialog
        isOpen={Boolean(deleteTarget)}
        noteTitle={deleteTarget?.title || 'this note'}
        isDeleting={isDeleting}
        error={deleteError}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!isDeleting) {
            setDeleteError(null);
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
};
