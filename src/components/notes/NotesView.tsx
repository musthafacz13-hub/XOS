import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Check,
  Copy,
  Download,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { notesService } from '../../services/notesService';
import { exportMemoToPDF } from '../../services/memoPdfExport';
import { Note } from '../../types/notes';
import {
  buildMemoCreatePayload,
  buildMemoDuplicatePayload,
  buildMemoUpdatePayload,
  formatNoteDetailedTimestamp
} from '../../utils/noteValidation';
import { extractPlainTextFromMarkdown } from '../../utils/memoMarkdown';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  PageHeader,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SectionCard
} from '../ui';
import { NotesList } from './NotesList';
import { MemoDraftState, NoteEditor } from './NoteEditor';
import { DeleteNoteDialog } from './DeleteNoteDialog';
import { NotesEmptyState } from './NotesEmptyState';

type MemoFilterTab = 'active' | 'archived';
type MemoSortOrder = 'updated_desc' | 'updated_asc';
type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'error';

const AUTO_SAVE_DELAY_MS = 700;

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

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<MemoFilterTab>('active');
  const [sortOrder, setSortOrder] = useState<MemoSortOrder>('updated_desc');

  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState<boolean>(false);
  const [newDraftSeq, setNewDraftSeq] = useState<number>(1);
  const [activeDraft, setActiveDraft] = useState<MemoDraftState>(EMPTY_DRAFT);
  const [mobileReaderOpen, setMobileReaderOpen] = useState<boolean>(false);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [isDuplicating, setIsDuplicating] = useState<boolean>(false);
  const [isUpdatingArchive, setIsUpdatingArchive] = useState<boolean>(false);

  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [feedbackNotice, setFeedbackNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Refs for race-safe async auto-save flushing
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;
  const selectedNoteIdRef = useRef<string | null>(selectedNoteId);
  selectedNoteIdRef.current = selectedNoteId;
  const isCreatingNewRef = useRef<boolean>(isCreatingNew);
  isCreatingNewRef.current = isCreatingNew;
  const activeDraftRef = useRef<MemoDraftState>(activeDraft);
  activeDraftRef.current = activeDraft;
  const draftVersionRef = useRef<number>(0);
  const savedVersionRef = useRef<number>(0);
  const inFlightSaveRef = useRef<Promise<Note | null> | null>(null);
  const isDeletingRef = useRef<boolean>(false);

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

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
      clearAutoSaveTimer();
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, [clearAutoSaveTimer]);

  const loadNotes = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    const controller = new AbortController();

    setLoading(true);
    setFetchError(null);

    try {
      const records = await notesService.listNotes(controller.signal);
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      setNotes(records);

      if (records.length > 0) {
        const firstActive = records.find(n => n.status !== 'archived') || records[0];
        const currentSelected = selectedNoteIdRef.current
          ? records.find(n => n.id === selectedNoteIdRef.current)
          : null;
        const target = currentSelected || firstActive;
        setSelectedNoteId(target.id);
        setIsCreatingNew(false);
        setActiveDraft(toDraftFromNote(target));
        draftVersionRef.current = 0;
        savedVersionRef.current = 0;
        setSaveStatus('saved');
        setSaveError(null);
      } else {
        setSelectedNoteId(null);
        setIsCreatingNew(false);
        setActiveDraft(EMPTY_DRAFT);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      if (import.meta.env?.DEV) {
        console.error('Failed to load notes:', err);
      }
      setFetchError(
        sanitizeDatabaseErrorMessage(err, 'Could not load your saved memos. Please check your connection and try again.')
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
      setSelectedNoteId(null);
      setIsCreatingNew(false);
      setActiveDraft(EMPTY_DRAFT);
      setLoading(false);
      return;
    }
    loadNotes();
  }, [user?.id, loadNotes]);

  const filteredNotes = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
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
  }, [notes, searchQuery, filterTab, sortOrder]);

  const activeCount = useMemo(
    () => notes.filter(n => n.status !== 'archived').length,
    [notes]
  );
  const archivedCount = useMemo(
    () => notes.filter(n => n.status === 'archived').length,
    [notes]
  );

  const selectedNote = useMemo(() => {
    if (isCreatingNew || !selectedNoteId) return null;
    return notes.find(n => n.id === selectedNoteId) || null;
  }, [isCreatingNew, notes, selectedNoteId]);

  const flushSaveNow = useCallback(async (): Promise<Note | null> => {
    clearAutoSaveTimer();

    if (inFlightSaveRef.current) {
      return inFlightSaveRef.current;
    }

    const versionAtStart = draftVersionRef.current;
    if (versionAtStart === savedVersionRef.current) {
      return selectedNoteIdRef.current
        ? notesRef.current.find(n => n.id === selectedNoteIdRef.current) || null
        : null;
    }

    const draft = activeDraftRef.current;
    const creating = isCreatingNewRef.current;
    const currentId = selectedNoteIdRef.current;
    const existingNote = currentId
      ? notesRef.current.find(n => n.id === currentId) || null
      : null;

    // Do not create empty DB records when user leaves a brand-new draft untouched
    if (creating && !draft.title.trim() && !draft.content.trim() && !draft.targetDate) {
      savedVersionRef.current = versionAtStart;
      if (mountedRef.current) {
        setSaveStatus('saved');
        setSaveError(null);
      }
      return null;
    }

    const runSave = async (): Promise<Note | null> => {
      if (mountedRef.current) {
        setSaveStatus('saving');
        setSaveError(null);
      }

      try {
        let confirmed: Note;
        if (creating || !existingNote) {
          confirmed = await notesService.createNote(buildMemoCreatePayload(draft));
          if (!mountedRef.current) return confirmed;

          setNotes(prev => [confirmed, ...prev.filter(n => n.id !== confirmed.id)]);
          setIsCreatingNew(false);
          setSelectedNoteId(confirmed.id);
          isCreatingNewRef.current = false;
          selectedNoteIdRef.current = confirmed.id;
        } else {
          confirmed = await notesService.updateNote(
            existingNote.id,
            buildMemoUpdatePayload(draft, existingNote),
            existingNote.updatedAt
          );
          if (!mountedRef.current) return confirmed;

          setNotes(prev => prev.map(n => (n.id === confirmed.id ? confirmed : n)));
        }

        savedVersionRef.current = versionAtStart;

        if (mountedRef.current) {
          if (draftVersionRef.current !== versionAtStart) {
            setSaveStatus('unsaved');
          } else {
            setSaveStatus('saved');
            setSaveError(null);
          }
        }
        return confirmed;
      } catch (err) {
        if (import.meta.env?.DEV) {
          console.error('Auto-save note failed:', err);
        }
        if (mountedRef.current) {
          setSaveStatus('error');
          setSaveError(sanitizeDatabaseErrorMessage(err, 'Could not auto-save changes.'));
        }
        return null;
      } finally {
        inFlightSaveRef.current = null;
        // If user continued typing while save was in-flight, immediately persist newer draft
        if (mountedRef.current && draftVersionRef.current !== savedVersionRef.current) {
          autoSaveTimerRef.current = setTimeout(() => {
            void flushSaveNow();
          }, 250);
        }
      }
    };

    const promise = runSave();
    inFlightSaveRef.current = promise;
    return promise;
  }, [clearAutoSaveTimer]);

  const handleDraftChange = useCallback(
    (nextDraft: MemoDraftState) => {
      setActiveDraft(nextDraft);
      activeDraftRef.current = nextDraft;
      draftVersionRef.current += 1;
      setSaveStatus('unsaved');
      setSaveError(null);

      clearAutoSaveTimer();
      autoSaveTimerRef.current = setTimeout(() => {
        void flushSaveNow();
      }, AUTO_SAVE_DELAY_MS);
    },
    [clearAutoSaveTimer, flushSaveNow]
  );

  const handleSelectNote = useCallback(
    async (note: Note) => {
      if (!isCreatingNewRef.current && selectedNoteIdRef.current === note.id) {
        setMobileReaderOpen(true);
        return;
      }

      if (draftVersionRef.current !== savedVersionRef.current) {
        await flushSaveNow();
      }

      if (!mountedRef.current) return;
      setIsCreatingNew(false);
      isCreatingNewRef.current = false;
      setSelectedNoteId(note.id);
      selectedNoteIdRef.current = note.id;
      const nextDraft = toDraftFromNote(note);
      setActiveDraft(nextDraft);
      activeDraftRef.current = nextDraft;
      draftVersionRef.current = 0;
      savedVersionRef.current = 0;
      setSaveStatus('saved');
      setSaveError(null);
      setMobileReaderOpen(true);
    },
    [flushSaveNow]
  );

  const handleCreateNewMemo = useCallback(async () => {
    if (draftVersionRef.current !== savedVersionRef.current) {
      await flushSaveNow();
    }

    if (!mountedRef.current) return;
    clearAutoSaveTimer();
    setFilterTab('active');
    setSearchQuery('');
    setSelectedNoteId(null);
    selectedNoteIdRef.current = null;
    setIsCreatingNew(true);
    isCreatingNewRef.current = true;
    setNewDraftSeq(seq => seq + 1);
    setActiveDraft(EMPTY_DRAFT);
    activeDraftRef.current = EMPTY_DRAFT;
    draftVersionRef.current = 0;
    savedVersionRef.current = 0;
    setSaveStatus('saved');
    setSaveError(null);
    setMobileReaderOpen(true);
  }, [clearAutoSaveTimer, flushSaveNow]);

  const handleDuplicateCurrent = useCallback(async () => {
    if (isDuplicating) return;
    setIsDuplicating(true);
    try {
      if (draftVersionRef.current !== savedVersionRef.current) {
        await flushSaveNow();
      }
      const sourceDraft = activeDraftRef.current;
      const duplicate = await notesService.createNote(buildMemoDuplicatePayload(sourceDraft));
      if (!mountedRef.current) return;

      setNotes(prev => [duplicate, ...prev]);
      setFilterTab('active');
      setIsCreatingNew(false);
      isCreatingNewRef.current = false;
      setSelectedNoteId(duplicate.id);
      selectedNoteIdRef.current = duplicate.id;
      const dupDraft = toDraftFromNote(duplicate);
      setActiveDraft(dupDraft);
      activeDraftRef.current = dupDraft;
      draftVersionRef.current = 0;
      savedVersionRef.current = 0;
      setSaveStatus('saved');
      setSaveError(null);
      showFeedback('success', 'Memo duplicated.');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to duplicate memo:', err);
      }
      if (mountedRef.current) {
        showFeedback('error', sanitizeDatabaseErrorMessage(err, 'Could not duplicate memo.'));
      }
    } finally {
      if (mountedRef.current) {
        setIsDuplicating(false);
      }
    }
  }, [flushSaveNow, isDuplicating, showFeedback]);

  const handleToggleArchive = useCallback(async () => {
    if (!selectedNote || isUpdatingArchive) return;
    setIsUpdatingArchive(true);

    try {
      let target = selectedNote;
      if (draftVersionRef.current !== savedVersionRef.current) {
        const flushed = await flushSaveNow();
        if (flushed) target = flushed;
      }

      const nextStatus = target.status === 'archived' ? 'pending' : 'archived';
      const updated = await notesService.updateNoteStatus(target.id, nextStatus, target.updatedAt);
      if (!mountedRef.current) return;

      setNotes(prev => prev.map(n => (n.id === updated.id ? updated : n)));
      showFeedback(
        'success',
        nextStatus === 'archived' ? 'Memo moved to Archive.' : 'Memo restored from Archive.'
      );
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to update archive status:', err);
      }
      if (mountedRef.current) {
        showFeedback('error', sanitizeDatabaseErrorMessage(err, 'Could not update archive status.'));
      }
    } finally {
      if (mountedRef.current) {
        setIsUpdatingArchive(false);
      }
    }
  }, [flushSaveNow, isUpdatingArchive, selectedNote, showFeedback]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || isDeletingRef.current) return;

    isDeletingRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);
    clearAutoSaveTimer();

    try {
      await notesService.deleteNote(deleteTarget.id);
      if (!mountedRef.current) return;

      const deletedId = deleteTarget.id;
      const remaining = notesRef.current.filter(n => n.id !== deletedId);
      setNotes(remaining);
      setDeleteTarget(null);

      if (selectedNoteIdRef.current === deletedId) {
        const nextNote = remaining.find(n => (filterTab === 'archived' ? n.status === 'archived' : n.status !== 'archived')) || remaining[0] || null;
        if (nextNote) {
          setSelectedNoteId(nextNote.id);
          selectedNoteIdRef.current = nextNote.id;
          const nextDraft = toDraftFromNote(nextNote);
          setActiveDraft(nextDraft);
          activeDraftRef.current = nextDraft;
        } else {
          setSelectedNoteId(null);
          selectedNoteIdRef.current = null;
          setActiveDraft(EMPTY_DRAFT);
          activeDraftRef.current = EMPTY_DRAFT;
        }
        setIsCreatingNew(false);
        isCreatingNewRef.current = false;
        draftVersionRef.current = 0;
        savedVersionRef.current = 0;
        setSaveStatus('saved');
        setSaveError(null);
        setMobileReaderOpen(false);
      }

      showFeedback('success', 'Memo deleted.');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to delete memo:', err);
      }
      if (mountedRef.current) {
        setDeleteError(sanitizeDatabaseErrorMessage(err, 'Could not delete memo. Please try again.'));
      }
    } finally {
      isDeletingRef.current = false;
      if (mountedRef.current) {
        setIsDeleting(false);
      }
    }
  }, [clearAutoSaveTimer, filterTab, deleteTarget, showFeedback]);

  const handlePrint = useCallback(async () => {
    if (draftVersionRef.current !== savedVersionRef.current) {
      await flushSaveNow();
    }
    window.print();
  }, [flushSaveNow]);

  const handleExportPdf = useCallback(async () => {
    if (draftVersionRef.current !== savedVersionRef.current) {
      await flushSaveNow();
    }
    exportMemoToPDF({
      title: activeDraftRef.current.title,
      content: activeDraftRef.current.content,
      targetDate: activeDraftRef.current.targetDate
    });
    showFeedback('success', 'A4 PDF exported.');
  }, [flushSaveNow, showFeedback]);

  const showEditorPane = isCreatingNew || selectedNote !== null;
  const currentDraftKey = isCreatingNew
    ? `new-memo-${newDraftSeq}`
    : selectedNote
      ? `note-${selectedNote.id}`
      : 'empty';

  return (
    <div className="space-y-5">
      <div className="print:hidden">
        <PageHeader
          title="Notes"
          description="Write memos and clean A4 documents with auto-save, printing, and PDF export."
          actions={
            <button
              onClick={handleCreateNewMemo}
              type="button"
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>New Memo</span>
            </button>
          }
        />
      </div>

      {/* Transient Feedback Notice */}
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

      {/* Main Content Area */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 animate-pulse" aria-busy="true">
          <div className="lg:col-span-4 xl:col-span-3 space-y-2.5">
            <div className="h-10 bg-[#f5f5f7] rounded-xl" />
            <div className="h-24 bg-[#f5f5f7] rounded-xl" />
            <div className="h-24 bg-[#f5f5f7] rounded-xl" />
            <div className="h-24 bg-[#f5f5f7] rounded-xl" />
          </div>
          <div className="hidden lg:block lg:col-span-8 xl:col-span-9 h-[640px] bg-[#f5f5f7] rounded-2xl" />
        </div>
      ) : fetchError ? (
        <SectionCard padding="lg" className="border-[#c92a2a]/20 bg-[#fef2f2]/60 text-center">
          <div className="space-y-3">
            <AlertCircle className="w-6 h-6 text-[#c92a2a] mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[#1d1d1f]">Unable to load memos</h3>
              <p className="text-xs text-[#6e6e73] max-w-md mx-auto">{fetchError}</p>
            </div>
            <button
              type="button"
              onClick={loadNotes}
              className={PRIMARY_BUTTON_CLASS}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        </SectionCard>
      ) : notes.length === 0 && !isCreatingNew ? (
        <NotesEmptyState onCreateNote={handleCreateNewMemo} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Sidebar: Search, Filter Tabs, Sort & Saved Memos List */}
          <aside
            aria-label="Saved memos sidebar"
            className={`print:hidden lg:col-span-4 xl:col-span-3 space-y-3 ${
              mobileReaderOpen ? 'hidden lg:block' : 'block'
            }`}
          >
            {/* Search by Title & Content */}
            <div className="relative">
              <Search className="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search memos by title or content..."
                aria-label="Search memos by title or content"
                className="w-full min-h-[44px] sm:min-h-[38px] pl-10 pr-9 py-2 text-base md:text-sm text-[#1d1d1f] bg-[#f5f5f7] border border-transparent focus:bg-white focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 rounded-xl placeholder:text-[#86868b] transition-colors focus:outline-none"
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

            {/* Active / Archived Tabs + Sort */}
            <div className="flex items-center justify-between gap-2">
              <div
                className="inline-flex items-center gap-1 bg-[#f5f5f7] p-1 rounded-xl"
                role="tablist"
                aria-label="Filter memos"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={filterTab === 'active'}
                  onClick={() => setFilterTab('active')}
                  className={`min-h-[36px] sm:min-h-[30px] px-2.5 py-1 text-xs rounded-lg whitespace-nowrap shrink-0 transition-all cursor-pointer tabular-nums ${
                    filterTab === 'active'
                      ? 'bg-white text-[#1d1d1f] font-semibold shadow-2xs ring-1 ring-black/[0.05]'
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
                      ? 'bg-white text-[#1d1d1f] font-semibold shadow-2xs ring-1 ring-black/[0.05]'
                      : 'text-[#6e6e73] font-medium hover:text-[#1d1d1f]'
                  }`}
                >
                  Archived ({archivedCount})
                </button>
              </div>

              <select
                aria-label="Sort memos"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as MemoSortOrder)}
                className="min-h-[38px] sm:min-h-[32px] px-2.5 py-1 text-base md:text-xs font-medium text-[#1d1d1f] bg-white border border-black/[0.1] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="updated_desc">Recently updated</option>
                <option value="updated_asc">Oldest first</option>
              </select>
            </div>

            {filteredNotes.length === 0 ? (
              <div className="p-6 text-center bg-white border border-black/[0.08] rounded-xl space-y-2.5">
                <p className="text-xs font-medium text-[#1d1d1f]">
                  {searchQuery.trim()
                    ? 'No matching memos'
                    : filterTab === 'archived'
                      ? 'No archived memos'
                      : 'No active memos'}
                </p>
                <p className="text-xs text-[#6e6e73]">
                  {searchQuery.trim()
                    ? 'Try another search term or clear search.'
                    : filterTab === 'archived'
                      ? 'Archived documents will appear here.'
                      : 'Create a new memo or check Archived.'}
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
              <NotesList
                notes={filteredNotes}
                selectedNoteId={isCreatingNew ? null : selectedNote?.id || null}
                onSelectNote={handleSelectNote}
              />
            )}
          </aside>

          {/* Right Pane: Centered A4 Document Workspace */}
          <section
            aria-label="Memo workspace"
            className={`lg:col-span-8 xl:col-span-9 min-w-0 ${
              mobileReaderOpen ? 'block' : 'hidden lg:block'
            }`}
          >
            {showEditorPane ? (
              <div className="space-y-3">
                {/* Document Action & Status Bar (Hidden on Print) */}
                <div className="print:hidden flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobileReaderOpen(false)}
                      className="lg:hidden inline-flex items-center gap-1.5 min-h-[44px] px-2.5 -ml-1 text-xs font-medium text-[#1d1d1f] bg-[#f5f5f7] hover:bg-[#e8e8ed] cursor-pointer rounded-xl"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      <span>All Notes</span>
                    </button>

                    {/* Auto-Save Status */}
                    <div className="flex items-center gap-2 text-xs text-[#6e6e73]">
                      {saveStatus === 'saving' && (
                        <span className="inline-flex items-center gap-1.5 text-[#0071e3] font-medium">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Saving…</span>
                        </span>
                      )}
                      {saveStatus === 'unsaved' && (
                        <span className="font-medium text-[#6e6e73]">
                          Unsaved changes
                        </span>
                      )}
                      {saveStatus === 'saved' && (
                        <span className="inline-flex items-center gap-1 text-[#1f7a4c] font-medium">
                          <Check className="w-3.5 h-3.5" />
                          <span>{isCreatingNew ? 'New memo ready' : 'Saved'}</span>
                        </span>
                      )}
                      {saveStatus === 'error' && (
                        <span className="inline-flex items-center gap-1.5 text-[#c92a2a] font-medium">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>{saveError || 'Save failed'}</span>
                          <button
                            type="button"
                            onClick={() => void flushSaveNow()}
                            className="underline hover:no-underline cursor-pointer"
                          >
                            Retry
                          </button>
                        </span>
                      )}

                      {selectedNote && (
                        <>
                          <span aria-hidden="true" className="hidden sm:inline">·</span>
                          <span className="hidden sm:inline tabular-nums text-[#86868b]">
                            Updated {formatNoteDetailedTimestamp(selectedNote.updatedAt)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Document Utility Controls */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handlePrint}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportPdf}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Export PDF</span>
                    </button>

                    <button
                      type="button"
                      disabled={isDuplicating || (isCreatingNew && !activeDraft.title.trim() && !activeDraft.content.trim())}
                      onClick={handleDuplicateCurrent}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Duplicate</span>
                    </button>

                    {selectedNote && (
                      <button
                        type="button"
                        disabled={isUpdatingArchive}
                        onClick={handleToggleArchive}
                        className={SECONDARY_BUTTON_CLASS}
                      >
                        {selectedNote.status === 'archived' ? (
                          <>
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Restore</span>
                          </>
                        ) : (
                          <>
                            <Archive className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Archive</span>
                          </>
                        )}
                      </button>
                    )}

                    {selectedNote && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(selectedNote);
                        }}
                        aria-label="Delete memo"
                        className="min-h-[44px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-[#c92a2a] bg-[#fef2f2] hover:bg-[#fee2e2] rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c92a2a]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Delete</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Centered A4 Sheet Editor */}
                <NoteEditor
                  draftKey={currentDraftKey}
                  draft={activeDraft}
                  autoFocusTitle={isCreatingNew}
                  onChange={handleDraftChange}
                />
              </div>
            ) : (
              <div className="print:hidden bg-[#f5f5f7] border border-black/[0.06] rounded-2xl p-10 text-center space-y-3">
                <p className="text-sm font-medium text-[#1d1d1f]">
                  Select a memo or create a new document
                </p>
                <p className="text-xs text-[#6e6e73]">
                  Open any memo on the left to edit, print, or export as an A4 PDF.
                </p>
                <button
                  type="button"
                  onClick={handleCreateNewMemo}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  <Plus className="w-4 h-4" />
                  <span>New Memo</span>
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <DeleteNoteDialog
        isOpen={Boolean(deleteTarget)}
        noteTitle={deleteTarget?.title || 'this memo'}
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
