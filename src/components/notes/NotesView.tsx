import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ArrowRightCircle,
  CheckCircle2,
  Edit3,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useXOSData } from '../../hooks/useXOSData';
import { notesService } from '../../services/notesService';
import {
  NOTE_CATEGORY_OPTIONS,
  NOTE_PERIOD_OPTIONS,
  NOTE_STATUS_OPTIONS,
  Note,
  NoteCategoryFilter,
  NoteFormInput,
  NotePeriodScope,
  NoteSortOrder,
  NoteStatus,
  NoteStatusFilter,
  getNoteStatusLabel,
  getNoteTypeLabel
} from '../../types/notes';
import {
  MONTH_NAMES_FULL,
  calculateNotesPlannerSummary,
  filterAndSortNotes,
  formatNoteBudget,
  formatNoteDetailedTimestamp,
  formatNotePlannedPeriod
} from '../../utils/noteValidation';
import { formatCurrency, formatHumanDate, getIstTodayString } from '../../utils/formatters';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  PageHeader,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SectionCard
} from '../ui';
import { NotesList } from './NotesList';
import { NoteEditor } from './NoteEditor';
import { DeleteNoteDialog } from './DeleteNoteDialog';
import { NotesEmptyState } from './NotesEmptyState';
import { NoteToExpenseModal } from './NoteToExpenseModal';

export const NotesView: React.FC = () => {
  const { user } = useAuth();
  const { settings, expenses } = useXOSData();
  const currency = settings.currency || 'INR';

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [periodScope, setPeriodScope] = useState<NotePeriodScope>('all');
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [statusFilter, setStatusFilter] = useState<NoteStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<NoteCategoryFilter>('all');
  const [sortOrder, setSortOrder] = useState<NoteSortOrder>('updated_desc');

  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [mobileReaderOpen, setMobileReaderOpen] = useState<boolean>(false);

  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editingNote, setEditingNote] = useState<Note | null>(null);

  const [convertTarget, setConvertTarget] = useState<Note | null>(null);
  const [isUpdatingStatusId, setIsUpdatingStatusId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [feedbackNotice, setFeedbackNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const isDeletingRef = useRef(false);
  const isUpdatingStatusRef = useRef(false);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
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
    }, 4500);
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
        sanitizeDatabaseErrorMessage(err, 'Could not load your planner notes. Please check your connection and try again.')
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
      setLoading(false);
      return;
    }
    loadNotes();
  }, [user?.id, loadNotes]);

  const convertedSourceNoteIds = useMemo(() => {
    const ids = new Set<string>();
    for (const exp of expenses) {
      if (exp.sourceNoteId) ids.add(exp.sourceNoteId);
    }
    return ids;
  }, [expenses]);

  const availableYears = useMemo(() => {
    const currentYear = Number(getIstTodayString().slice(0, 4));
    const years = new Set<number>([currentYear - 1, currentYear, currentYear + 1]);
    for (const note of notes) {
      if (note.plannedYear) years.add(note.plannedYear);
      if (note.targetDate && /^\d{4}/.test(note.targetDate)) {
        years.add(Number(note.targetDate.slice(0, 4)));
      }
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [notes]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(NOTE_CATEGORY_OPTIONS);
    for (const note of notes) {
      if (note.category && note.category.trim()) {
        set.add(note.category.trim());
      }
    }
    return Array.from(set);
  }, [notes]);

  const filteredNotes = useMemo(
    () =>
      filterAndSortNotes(notes, {
        searchQuery,
        categoryFilter,
        statusFilter,
        periodScope,
        selectedYear,
        selectedMonth,
        customStartDate,
        customEndDate,
        sortOrder
      }),
    [
      notes,
      searchQuery,
      categoryFilter,
      statusFilter,
      periodScope,
      selectedYear,
      selectedMonth,
      customStartDate,
      customEndDate,
      sortOrder
    ]
  );

  const plannerSummary = useMemo(
    () => calculateNotesPlannerSummary(filteredNotes),
    [filteredNotes]
  );

  // Keep desktop selection aligned with visible notes
  const selectedNote = useMemo(() => {
    if (filteredNotes.length === 0) return null;
    return filteredNotes.find(n => n.id === selectedNoteId) || filteredNotes[0];
  }, [filteredNotes, selectedNoteId]);

  const handleSelectNote = useCallback((note: Note) => {
    setSelectedNoteId(note.id);
    setMobileReaderOpen(true);
  }, []);

  const openCreateModal = useCallback(() => {
    setEditingNote(null);
    setIsEditorOpen(true);
  }, []);

  const openEditModal = useCallback((note: Note) => {
    setEditingNote(note);
    setIsEditorOpen(true);
  }, []);

  const handleSaveNote = useCallback(
    async (input: NoteFormInput, existing: Note | null) => {
      if (existing) {
        const updated = await notesService.updateNote(existing.id, input, existing.updatedAt);
        if (!mountedRef.current) return;
        setNotes(prev => prev.map(n => (n.id === updated.id ? updated : n)));
        setSelectedNoteId(updated.id);
        showFeedback('success', 'Planner note updated.');
      } else {
        const created = await notesService.createNote(input);
        if (!mountedRef.current) return;
        setNotes(prev => [created, ...prev]);
        setSelectedNoteId(created.id);
        showFeedback('success', 'Planner note saved.');
      }
    },
    [showFeedback]
  );

  const handleChangeStatus = useCallback(
    async (note: Note, nextStatus: NoteStatus) => {
      if (isUpdatingStatusRef.current) return;
      isUpdatingStatusRef.current = true;
      setIsUpdatingStatusId(note.id);

      try {
        const updated = await notesService.updateNoteStatus(note.id, nextStatus, note.updatedAt);
        if (!mountedRef.current) return;
        setNotes(prev => prev.map(n => (n.id === updated.id ? updated : n)));
        showFeedback('success', `Marked as ${getNoteStatusLabel(nextStatus)}.`);
      } catch (err) {
        if (import.meta.env?.DEV) {
          console.error('Failed to update note status:', err);
        }
        if (mountedRef.current) {
          showFeedback(
            'error',
            sanitizeDatabaseErrorMessage(err, 'Could not update note status. Please try again.')
          );
        }
      } finally {
        isUpdatingStatusRef.current = false;
        if (mountedRef.current) {
          setIsUpdatingStatusId(null);
        }
      }
    },
    [showFeedback]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || isDeletingRef.current) return;

    isDeletingRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);

    try {
      await notesService.deleteNote(deleteTarget.id);
      if (!mountedRef.current) return;

      const deletedId = deleteTarget.id;
      setNotes(prev => prev.filter(n => n.id !== deletedId));
      if (selectedNoteId === deletedId) {
        setSelectedNoteId(null);
        setMobileReaderOpen(false);
      }
      setDeleteTarget(null);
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
  }, [deleteTarget, selectedNoteId, showFeedback]);

  const handleClearFilters = () => {
    setSearchQuery('');
    setPeriodScope('all');
    setSelectedYear(null);
    setSelectedMonth(null);
    setCustomStartDate('');
    setCustomEndDate('');
    setStatusFilter('all');
    setCategoryFilter('all');
  };

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    periodScope !== 'all' ||
    selectedYear !== null ||
    selectedMonth !== null ||
    customStartDate !== '' ||
    customEndDate !== '' ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all';

  const selectedIsConverted = Boolean(
    selectedNote && (selectedNote.linkedExpenseId || convertedSourceNoteIds.has(selectedNote.id))
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Financial Planner & Notes"
        description="Plan upcoming income, bills, budgets, and personal notes without changing your ledgers until converted."
        actions={
          <button
            onClick={openCreateModal}
            type="button"
            className={PRIMARY_BUTTON_CLASS}
          >
            <Plus className="w-4 h-4" />
            <span>New Plan</span>
          </button>
        }
      />

      {/* Transient Save / Update / Delete Feedback */}
      {feedbackNotice && (
        <div
          role={feedbackNotice.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            feedbackNotice.type === 'error'
              ? 'bg-[#fef2f2] border-[#c92a2a]/20 text-[#991b1b]'
              : 'bg-[#f0fdf4] border-[#1f7a4c]/20 text-[#166534]'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackNotice.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-[#c92a2a] shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#1f7a4c] shrink-0" />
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

      {/* Planner Summary Strip */}
      {!loading && !fetchError && notes.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <SectionCard padding="md">
            <span className="block text-xs font-medium text-[#6e6e73]">Planned Total</span>
            <p className="mt-1.5 text-xl font-semibold text-[#1d1d1f] tracking-[-0.02em] tabular-nums">
              {formatCurrency(plannerSummary.pendingTotal, currency)}
            </p>
            <p className="mt-1 text-xs text-[#6e6e73] tabular-nums">
              {plannerSummary.plannedTotal !== plannerSummary.pendingTotal
                ? `${formatCurrency(plannerSummary.plannedTotal, currency)} incl. completed`
                : `${plannerSummary.decidedAmountCount} items with decided budget`}
            </p>
          </SectionCard>

          <SectionCard padding="md">
            <span className="block text-xs font-medium text-[#6e6e73]">Pending Items</span>
            <p className="mt-1.5 text-xl font-semibold text-[#1d1d1f] tracking-[-0.02em] tabular-nums">
              {plannerSummary.pendingCount}
            </p>
            <p className="mt-1 text-xs text-[#6e6e73] tabular-nums">
              {plannerSummary.archivedCount > 0
                ? `${plannerSummary.archivedCount} archived`
                : 'Open plans & reminders'}
            </p>
          </SectionCard>

          <SectionCard padding="md">
            <span className="block text-xs font-medium text-[#6e6e73]">Completed / Converted</span>
            <p className="mt-1.5 text-xl font-semibold text-[#1f7a4c] tracking-[-0.02em] tabular-nums">
              {plannerSummary.completedCount}
            </p>
            <p className="mt-1 text-xs text-[#6e6e73] tabular-nums">
              {plannerSummary.convertedCount} added to Expenses
            </p>
          </SectionCard>
        </div>
      )}

      {/* Search, Period, Month/Year, Category, Status & Sort Controls */}
      {notes.length > 0 && (
        <div className="space-y-3">
          {/* Period Segmented Track */}
          <div
            className="inline-flex items-center gap-1 bg-[#f5f5f7] p-1 rounded-xl max-w-full overflow-x-auto no-scrollbar"
            role="tablist"
            aria-label="Filter planner by period"
          >
            {NOTE_PERIOD_OPTIONS.map((opt) => {
              const active = periodScope === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setPeriodScope(opt.value)}
                  className={`min-h-[38px] sm:min-h-[32px] px-3 py-1 text-xs rounded-lg whitespace-nowrap shrink-0 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] ${
                    active
                      ? 'bg-white text-[#1d1d1f] font-semibold shadow-2xs ring-1 ring-black/[0.05]'
                      : 'text-[#6e6e73] font-medium hover:text-[#1d1d1f]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Custom Date Range Inputs */}
          {periodScope === 'custom_dates' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-lg">
              <div>
                <label htmlFor="notes-custom-start" className="block text-[11px] font-medium text-[#6e6e73] mb-1">
                  Start date
                </label>
                <input
                  id="notes-custom-start"
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="notes-custom-end" className="block text-[11px] font-medium text-[#6e6e73] mb-1">
                  End date
                </label>
                <input
                  id="notes-custom-end"
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] tabular-nums"
                />
              </div>
            </div>
          )}

          {/* Search + Dropdown Filters */}
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#86868b] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search plans by title, category, or content..."
                aria-label="Search plans by title, category, or content"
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

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <select
                aria-label="Filter by month"
                value={selectedMonth ? String(selectedMonth) : ''}
                onChange={(e) => setSelectedMonth(e.target.value ? Number(e.target.value) : null)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-base md:text-sm font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="">All Months</option>
                {MONTH_NAMES_FULL.map((mName, idx) => (
                  <option key={mName} value={String(idx + 1)}>
                    {mName}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by year"
                value={selectedYear ? String(selectedYear) : ''}
                onChange={(e) => setSelectedYear(e.target.value ? Number(e.target.value) : null)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-base md:text-sm font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer tabular-nums"
              >
                <option value="">All Years</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={String(yr)}>
                    {yr}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as NoteStatusFilter)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-base md:text-sm font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="all">All Status</option>
                {NOTE_STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as NoteCategoryFilter)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-base md:text-sm font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="all">All Categories</option>
                {availableCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <select
                id="notes-sort-order"
                aria-label="Sort notes"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as NoteSortOrder)}
                className="col-span-2 sm:col-span-1 min-h-[44px] sm:min-h-[40px] px-3 py-2 text-base md:text-sm font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] cursor-pointer"
              >
                <option value="updated_desc">Recently updated</option>
                <option value="updated_asc">Oldest first</option>
                <option value="target_date_asc">Target date soonest</option>
                <option value="amount_desc">Highest budget</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 animate-pulse" aria-busy="true">
          <div className="lg:col-span-5 space-y-2.5">
            <div className="h-28 bg-[#f5f5f7] rounded-2xl" />
            <div className="h-28 bg-[#f5f5f7] rounded-2xl" />
            <div className="h-28 bg-[#f5f5f7] rounded-2xl" />
          </div>
          <div className="hidden lg:block lg:col-span-7 h-80 bg-[#f5f5f7] rounded-2xl" />
        </div>
      ) : fetchError ? (
        <SectionCard padding="lg" className="border-[#c92a2a]/20 bg-[#fef2f2]/60 text-center">
          <div className="space-y-3">
            <AlertCircle className="w-6 h-6 text-[#c92a2a] mx-auto" />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[#1d1d1f]">Unable to load planner notes</h3>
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
      ) : notes.length === 0 ? (
        <NotesEmptyState onCreateNote={openCreateModal} />
      ) : filteredNotes.length === 0 ? (
        <SectionCard padding="lg" className="text-center">
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#1d1d1f]">No matching planner items</h3>
            <p className="text-xs text-[#6e6e73]">
              No notes matched your selected period, month/year, category, status, or search filters.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className={SECONDARY_BUTTON_CLASS}
              >
                Clear Filters
              </button>
            )}
          </div>
        </SectionCard>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Column: Notes List (hidden on mobile when reader view is open) */}
          <div className={`lg:col-span-5 ${mobileReaderOpen ? 'hidden lg:block' : 'block'}`}>
            <div className="flex items-center justify-between mb-2.5 text-xs text-[#6e6e73]">
              <span className="tabular-nums">
                Showing {filteredNotes.length} {filteredNotes.length === 1 ? 'item' : 'items'}
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="text-xs font-medium text-[#0071e3] hover:underline cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
            <NotesList
              notes={filteredNotes}
              currency={currency}
              selectedNoteId={selectedNote?.id || null}
              onSelectNote={handleSelectNote}
            />
          </div>

          {/* Right Column / Mobile Reader: Complete Planner Note */}
          {selectedNote && (
            <SectionCard
              padding="lg"
              className={`lg:col-span-7 ${
                mobileReaderOpen ? 'block' : 'hidden lg:block'
              }`}
            >
              {/* Mobile Back Button */}
              <div className="lg:hidden mb-4 pb-3 border-b border-black/[0.06]">
                <button
                  type="button"
                  onClick={() => setMobileReaderOpen(false)}
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-2 -ml-2 text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f] cursor-pointer rounded-lg"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>All Notes</span>
                </button>
              </div>

              {/* Note Header & Primary Conversion CTA */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6e6e73]">
                    <span
                      className={`font-semibold ${
                        selectedNote.status === 'completed'
                          ? 'text-[#1f7a4c]'
                          : selectedNote.status === 'archived'
                            ? 'text-[#86868b]'
                            : 'text-[#0071e3]'
                      }`}
                    >
                      {getNoteStatusLabel(selectedNote.status)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#1d1d1f]">
                      {selectedNote.category || getNoteTypeLabel(selectedNote.noteType)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Updated {formatNoteDetailedTimestamp(selectedNote.updatedAt)}
                    </span>
                  </div>
                  <h3 className="text-lg sm:text-xl font-semibold text-[#1d1d1f] tracking-[-0.015em] break-words">
                    {selectedNote.title}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!selectedIsConverted ? (
                    <button
                      type="button"
                      onClick={() => setConvertTarget(selectedNote)}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      <ArrowRightCircle className="w-3.5 h-3.5" />
                      <span>Add to Expenses</span>
                    </button>
                  ) : (
                    <span className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0071e3] bg-[#e8f2ff]/60 rounded-xl">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Added to Expenses</span>
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => openEditModal(selectedNote)}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                </div>
              </div>

              {/* Clean Hairline Planning Metadata Strip */}
              <div className="mt-4 py-3 border-y border-black/[0.06] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <span className="block text-[#6e6e73]">Estimated budget</span>
                  <span
                    className={`mt-0.5 block font-semibold tabular-nums ${
                      selectedNote.estimatedAmount !== null
                        ? 'text-[#1d1d1f]'
                        : 'text-[#6e6e73] font-medium'
                    }`}
                  >
                    {formatNoteBudget(selectedNote.estimatedAmount, currency)}
                  </span>
                </div>

                <div>
                  <span className="block text-[#6e6e73]">Planned period</span>
                  <span className="mt-0.5 block font-medium text-[#1d1d1f] tabular-nums">
                    {formatNotePlannedPeriod(selectedNote)}
                  </span>
                </div>

                <div>
                  <span className="block text-[#6e6e73]">Target date</span>
                  <span className="mt-0.5 block font-medium text-[#1d1d1f] tabular-nums">
                    {selectedNote.targetDate
                      ? formatHumanDate(selectedNote.targetDate)
                      : 'Optional / Not set'}
                  </span>
                </div>

                <div>
                  <span className="block text-[#6e6e73]">Created</span>
                  <span className="mt-0.5 block font-medium text-[#1d1d1f] tabular-nums">
                    {formatNoteDetailedTimestamp(selectedNote.createdAt)}
                  </span>
                </div>
              </div>

              {/* Full Note Content */}
              <div className="mt-5">
                <h4 className="text-xs font-medium text-[#6e6e73] mb-2">Notes / Details</h4>
                {selectedNote.content.trim() ? (
                  <div className="text-sm text-[#1d1d1f] leading-relaxed whitespace-pre-wrap break-words">
                    {selectedNote.content}
                  </div>
                ) : (
                  <p className="text-xs text-[#86868b] italic">No checklist or description entered.</p>
                )}
              </div>

              {/* Optional Additional Details */}
              {selectedNote.additionalDetails && (
                <div className="mt-5 pt-4 border-t border-black/[0.06]">
                  <h4 className="text-xs font-medium text-[#6e6e73] mb-1.5">Additional details</h4>
                  <div className="text-xs sm:text-sm text-[#6e6e73] leading-relaxed whitespace-pre-wrap break-words">
                    {selectedNote.additionalDetails}
                  </div>
                </div>
              )}

              {/* Quick Planner Actions */}
              <div className="mt-6 pt-4 border-t border-black/[0.06] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedNote.status !== 'completed' ? (
                    <button
                      type="button"
                      disabled={isUpdatingStatusId === selectedNote.id}
                      onClick={() => handleChangeStatus(selectedNote, 'completed')}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#1f7a4c]" />
                      <span>Mark Completed</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isUpdatingStatusId === selectedNote.id}
                      onClick={() => handleChangeStatus(selectedNote, 'pending')}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reopen as Pending</span>
                    </button>
                  )}

                  {selectedNote.status !== 'archived' ? (
                    <button
                      type="button"
                      disabled={isUpdatingStatusId === selectedNote.id}
                      onClick={() => handleChangeStatus(selectedNote, 'archived')}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <Archive className="w-3.5 h-3.5" />
                      <span>Archive</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isUpdatingStatusId === selectedNote.id}
                      onClick={() => handleChangeStatus(selectedNote, 'pending')}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restore</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTarget(selectedNote);
                  }}
                  className="min-h-[44px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-[#c92a2a] bg-[#fef2f2] hover:bg-[#fee2e2] rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c92a2a]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </SectionCard>
          )}
        </div>
      )}

      {/* Create / Edit Note Modal */}
      <NoteEditor
        isOpen={isEditorOpen}
        editingNote={editingNote}
        currency={currency}
        onSave={handleSaveNote}
        onClose={() => setIsEditorOpen(false)}
      />

      {/* Explicit Note -> Expense Conversion Modal */}
      <NoteToExpenseModal
        isOpen={Boolean(convertTarget)}
        note={convertTarget}
        currency={currency}
        expenseCategories={settings.customExpenseCategories || []}
        existingExpenses={expenses}
        onNoteUpdated={(updated) => {
          setNotes(prev => prev.map(n => (n.id === updated.id ? updated : n)));
          setSelectedNoteId(updated.id);
        }}
        onNoteDeleted={(deletedId) => {
          setNotes(prev => prev.filter(n => n.id !== deletedId));
          if (selectedNoteId === deletedId) {
            setSelectedNoteId(null);
            setMobileReaderOpen(false);
          }
        }}
        onNotify={showFeedback}
        onClose={() => setConvertTarget(null)}
      />

      {/* Delete Confirmation Dialog */}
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
