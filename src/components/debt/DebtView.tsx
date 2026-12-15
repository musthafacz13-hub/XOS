import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownLeft,
  ArrowUpRight,
  Edit3,
  Eye,
  History,
  Plus,
  Trash2
} from 'lucide-react';
import { useXOSData } from '../../hooks/useXOSData';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { OfflineReadOnlyError } from '../../services/connectivityManager';
import {
  DebtDirection,
  DebtRecord,
  DebtStatus,
  DebtType,
  ExpenseCategory,
  PaymentMethod,
  ResolvedDebtItem
} from '../../types';
import {
  calculateDebtSummary,
  filterRecordsByDateRange,
  resolveDebtType,
  resolveDebtsWithRepayments
} from '../../utils/calculations';
import {
  formatCurrency,
  formatHumanDate,
  getTodayString
} from '../../utils/formatters';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import { EmptyState } from '../common/EmptyState';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import {
  SectionDateFilterBar,
  SectionDatePreset,
  formatSectionPeriodLabel
} from '../common/SectionDateFilterBar';
import { SectionActivityLogModal } from '../activity/SectionActivityLogModal';
import {
  ActionIconButton,
  FilterBar,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  Modal,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SegmentedControl,
  TEXTAREA_CLASS
} from '../ui';

type ArchiveViewMode = 'active' | 'archived';
type StatusFilterMode = 'all' | DebtStatus;

function getDebtTypeLabel(debt: DebtRecord): string {
  const t = resolveDebtType(debt);
  if (t === 'cash_borrowed') return 'Money · Cash Borrowed';
  if (t === 'money_lent') return 'Money · Money Lent';
  if (t === 'item_debt') {
    return debt.expenseCategory ? `Item · ${debt.expenseCategory}` : 'Item Purchase';
  }
  if (t === 'credit_purchase') {
    return debt.expenseCategory ? `Credit Purchase · ${debt.expenseCategory}` : 'Credit Purchase';
  }
  if (t === 'receivable') return 'Receivable';
  return 'Legacy Payable';
}

export const DebtView: React.FC = () => {
  const data = useXOSData();
  const { isOffline } = useConnectivity();
  const baseFormId = useId();

  // Section & Filter state
  const [datePreset, setDatePreset] = useState<SectionDatePreset>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [activeDirection, setActiveDirection] = useState<DebtDirection>('receive');
  const [archiveMode, setArchiveMode] = useState<ArchiveViewMode>('active');
  const [statusFilter, setStatusFilter] = useState<StatusFilterMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(50);

  useEffect(() => {
    setVisibleLimit(50);
  }, [datePreset, customStart, customEnd, activeDirection, archiveMode, statusFilter, deferredSearchQuery]);

  // Create / Edit Debt Modal state
  const [debtModalSeq, setDebtModalSeq] = useState(0);
  const [isDebtModalOpen, setIsDebtModalOpen] = useState(false);
  const [editingDebt, setEditingDebt] = useState<ResolvedDebtItem | null>(null);
  const [isDebtSubmitting, setIsDebtSubmitting] = useState(false);
  const isDebtSubmittingRef = useRef(false);
  const createDebtIdempotencyKeyRef = useRef<string>('');
  const [debtFormError, setDebtFormError] = useState<string | null>(null);

  const [personName, setPersonName] = useState('');
  const [direction, setDirection] = useState<DebtDirection>('receive');
  const [selectedCategory, setSelectedCategory] = useState<string>('Money');
  const [debtType, setDebtType] = useState<DebtType>('money_lent');
  const [itemTitle, setItemTitle] = useState('');
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('Shopping');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(getTodayString());
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');

  // Details & Repayment/Collection Modal state
  const [selectedDebtId, setSelectedDebtId] = useState<string | null>(null);
  const [txModalSeq, setTxModalSeq] = useState(0);
  const [txAmount, setTxAmount] = useState('');
  const [txDate, setTxDate] = useState(getTodayString());
  const [txMethod, setTxMethod] = useState<PaymentMethod>('Cash');
  const [txNotes, setTxNotes] = useState('');
  const [txError, setTxError] = useState<string | null>(null);
  const [isTxSubmitting, setIsTxSubmitting] = useState(false);
  const isTxSubmittingRef = useRef(false);
  const txIdempotencyKeyRef = useRef<string>('');

  // Delete / Archive confirm dialogs
  const [deleteDebtTarget, setDeleteDebtTarget] = useState<ResolvedDebtItem | null>(null);
  const [isDeletingDebt, setIsDeletingDebt] = useState(false);
  const [deleteDebtError, setDeleteDebtError] = useState<string | null>(null);

  const [deleteRepaymentId, setDeleteRepaymentId] = useState<string | null>(null);
  const [isDeletingRepayment, setIsDeletingRepayment] = useState(false);
  const [deleteRepaymentError, setDeleteRepaymentError] = useState<string | null>(null);

  const [actionFeedbackError, setActionFeedbackError] = useState<string | null>(null);
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);

  const debtFormId = `${baseFormId}-debt-${debtModalSeq}`;
  const txFormId = `${baseFormId}-tx-${txModalSeq}`;

  const periodDebts = useMemo(
    () => filterRecordsByDateRange(data.debts, datePreset, customStart, customEnd),
    [data.debts, datePreset, customStart, customEnd]
  );

  const allResolvedDebts = useMemo(
    () => resolveDebtsWithRepayments(data.debts, data.debtRepayments),
    [data.debts, data.debtRepayments]
  );

  const resolvedDebts = useMemo(
    () => resolveDebtsWithRepayments(periodDebts, data.debtRepayments),
    [periodDebts, data.debtRepayments]
  );

  const summary = useMemo(
    () => calculateDebtSummary(periodDebts, data.debtRepayments),
    [periodDebts, data.debtRepayments]
  );

  const activePeriodLabel = formatSectionPeriodLabel(datePreset, customStart, customEnd);

  const selectedDebtItem = useMemo(
    () => allResolvedDebts.find(item => item.debt.id === selectedDebtId) || null,
    [allResolvedDebts, selectedDebtId]
  );

  const itemCategoryOptions = useMemo(() => {
    const base = [
      ...(data.settings.customExpenseCategories || []),
      'Clothing',
      'Electronics'
    ].filter((c) => {
      const lower = String(c || '').trim().toLowerCase();
      return Boolean(lower) && lower !== 'debt' && lower !== 'money';
    });
    const unique = Array.from(new Set(base));
    if (
      expenseCategory &&
      expenseCategory.trim().toLowerCase() !== 'debt' &&
      expenseCategory.trim().toLowerCase() !== 'money' &&
      !unique.includes(expenseCategory)
    ) {
      return [expenseCategory, ...unique];
    }
    return unique.length > 0 ? unique : ['Shopping', 'Clothing', 'Other'];
  }, [data.settings.customExpenseCategories, expenseCategory]);

  const getDefaultItemCategory = (): ExpenseCategory => {
    const cats = (data.settings.customExpenseCategories || []).filter((c) => {
      const lower = String(c || '').trim().toLowerCase();
      return Boolean(lower) && lower !== 'debt' && lower !== 'money';
    });
    if (cats.includes('Shopping')) return 'Shopping';
    return cats[0] || 'Clothing';
  };

  const filteredDebts = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return resolvedDebts.filter(item => {
      if (item.debt.direction !== activeDirection) return false;
      if (archiveMode === 'active' && item.debt.isArchived) return false;
      if (archiveMode === 'archived' && !item.debt.isArchived) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (q) {
        const hay = `${item.debt.personName} ${item.debt.itemTitle || ''} ${item.debt.expenseCategory || ''} ${item.debt.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [resolvedDebts, activeDirection, archiveMode, statusFilter, deferredSearchQuery]);

  const visibleDebts = useMemo(
    () => filteredDebts.slice(0, visibleLimit),
    [filteredDebts, visibleLimit]
  );

  const openCreateModal = (defaultDir: DebtDirection = activeDirection) => {
    isDebtSubmittingRef.current = false;
    setEditingDebt(null);
    setDebtFormError(null);
    setIsDebtSubmitting(false);
    setPersonName('');
    setDirection(defaultDir);
    setSelectedCategory('Money');
    setDebtType(defaultDir === 'receive' ? 'money_lent' : 'cash_borrowed');
    setItemTitle('');
    setExpenseCategory(getDefaultItemCategory());
    setPaymentMethod('Cash');
    setAmount('');
    setDate(getTodayString());
    setDueDate('');
    setNotes('');
    createDebtIdempotencyKeyRef.current = `debt_create_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setDebtModalSeq(s => s + 1);
    setIsDebtModalOpen(true);
  };

  const openEditModal = (item: ResolvedDebtItem) => {
    isDebtSubmittingRef.current = false;
    const resolvedType = resolveDebtType(item.debt);
    const isItemLike = resolvedType === 'item_debt' || resolvedType === 'credit_purchase';
    const initialItemCat =
      item.debt.expenseCategory &&
      item.debt.expenseCategory.trim().toLowerCase() !== 'debt' &&
      item.debt.expenseCategory.trim().toLowerCase() !== 'money'
        ? item.debt.expenseCategory
        : getDefaultItemCategory();
    setEditingDebt(item);
    setDebtFormError(null);
    setIsDebtSubmitting(false);
    setPersonName(item.debt.personName);
    setDirection(item.debt.direction);
    setDebtType(resolvedType);
    setSelectedCategory(isItemLike ? initialItemCat : 'Money');
    setItemTitle(item.debt.itemTitle || '');
    setExpenseCategory(initialItemCat);
    setPaymentMethod('Cash');
    setAmount(String(item.originalAmount));
    setDate(item.debt.date);
    setDueDate(item.debt.dueDate || '');
    setNotes(item.debt.notes || '');
    setDebtModalSeq(s => s + 1);
    setIsDebtModalOpen(true);
  };

  const openDetailsModal = (item: ResolvedDebtItem) => {
    isTxSubmittingRef.current = false;
    setSelectedDebtId(item.debt.id);
    setTxAmount('');
    setTxDate(getTodayString());
    setTxMethod('Cash');
    setTxNotes('');
    setTxError(null);
    setIsTxSubmitting(false);
    txIdempotencyKeyRef.current = `debt_tx_${item.debt.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setTxModalSeq(s => s + 1);
  };

  const handleSaveDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDebtSubmittingRef.current || isDebtSubmitting) return;
    if (isOffline) {
      setDebtFormError(new OfflineReadOnlyError().message);
      return;
    }

    const trimmedName = personName.trim();
    if (!trimmedName) {
      setDebtFormError('Person or lender/borrower name is required.');
      return;
    }

    const numAmount = parseFloat(amount);
    if (!amount || isNaN(numAmount) || numAmount <= 0) {
      setDebtFormError('Debt amount must be greater than zero.');
      return;
    }

    if (editingDebt && Math.round(numAmount * 100) < Math.round(editingDebt.totalPaid * 100)) {
      setDebtFormError(
        `Amount cannot be lower than the ${formatCurrency(editingDebt.totalPaid, data.settings.currency)} already settled.`
      );
      return;
    }

    const effectiveDebtType: DebtType = editingDebt
      ? resolveDebtType(editingDebt.debt)
      : selectedCategory === 'Money'
        ? direction === 'receive'
          ? 'money_lent'
          : 'cash_borrowed'
        : 'item_debt';

    const effectiveCategory =
      selectedCategory !== 'Money' ? selectedCategory : expenseCategory;

    if (
      (effectiveDebtType === 'item_debt' || effectiveDebtType === 'credit_purchase') &&
      !itemTitle.trim()
    ) {
      setDebtFormError('Item name is required for item purchase debts.');
      return;
    }
    if (effectiveDebtType === 'item_debt') {
      const lowerCat = effectiveCategory.trim().toLowerCase();
      if (!lowerCat || lowerCat === 'debt' || lowerCat === 'money') {
        setDebtFormError('Please select a valid item category instead of Money or Debt.');
        return;
      }
    }
    if (effectiveDebtType === 'credit_purchase' && effectiveCategory.trim().toLowerCase() === 'debt') {
      setDebtFormError('Please select the actual expense category for this purchase instead of Debt.');
      return;
    }

    if (!date) {
      setDebtFormError('Date is required.');
      return;
    }

    isDebtSubmittingRef.current = true;
    setIsDebtSubmitting(true);
    setDebtFormError(null);

    try {
      if (editingDebt) {
        await data.updateDebt(editingDebt.debt.id, {
          personName: trimmedName,
          direction,
          ...(effectiveDebtType === 'item_debt' || effectiveDebtType === 'credit_purchase'
            ? {
                itemTitle: itemTitle.trim(),
                expenseCategory: effectiveCategory
              }
            : {}),
          originalAmount: numAmount,
          date,
          dueDate: dueDate || undefined,
          notes: notes.trim()
        });
      } else {
        const created = await data.addDebt({
          personName: trimmedName,
          direction,
          debtType: effectiveDebtType,
          ...(effectiveDebtType === 'item_debt'
            ? {
                itemTitle: itemTitle.trim(),
                expenseCategory: effectiveCategory
              }
            : {}),
          ...(effectiveDebtType === 'money_lent' ? { paymentMethod } : {}),
          originalAmount: numAmount,
          date,
          dueDate: dueDate || undefined,
          notes: notes.trim(),
          idempotencyKey:
            createDebtIdempotencyKeyRef.current ||
            `debt_create_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        });
        createDebtIdempotencyKeyRef.current = '';
        setActiveDirection(created.direction);
      }
      setIsDebtModalOpen(false);
    } catch (err: any) {
      setDebtFormError(sanitizeDatabaseErrorMessage(err, 'Database error: Could not save debt record.'));
    } finally {
      isDebtSubmittingRef.current = false;
      setIsDebtSubmitting(false);
    }
  };

  const handleRecordTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDebtItem) return;
    if (isTxSubmittingRef.current || isTxSubmitting) return;
    if (isOffline) {
      setTxError(new OfflineReadOnlyError().message);
      return;
    }

    const numAmount = parseFloat(txAmount);
    if (!txAmount || isNaN(numAmount) || numAmount <= 0) {
      setTxError('Transaction amount must be greater than zero.');
      return;
    }

    const txCents = Math.round(numAmount * 100);
    const remainingCents = Math.round(selectedDebtItem.remainingBalance * 100);
    if (txCents > remainingCents) {
      setTxError(
        selectedDebtItem.debt.direction === 'receive'
          ? `Collection exceeds remaining receivable balance (${formatCurrency(selectedDebtItem.remainingBalance, data.settings.currency)}).`
          : `Repayment exceeds remaining payable balance (${formatCurrency(selectedDebtItem.remainingBalance, data.settings.currency)}).`
      );
      return;
    }

    if (!txDate) {
      setTxError('Transaction date is required.');
      return;
    }

    isTxSubmittingRef.current = true;
    setIsTxSubmitting(true);
    setTxError(null);

    try {
      await data.recordDebtTransaction({
        debtId: selectedDebtItem.debt.id,
        amount: numAmount,
        date: txDate,
        paymentMethod: txMethod,
        notes: txNotes.trim(),
        idempotencyKey:
          txIdempotencyKeyRef.current ||
          `debt_tx_${selectedDebtItem.debt.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      });
      setTxAmount('');
      setTxNotes('');
      txIdempotencyKeyRef.current = `debt_tx_${selectedDebtItem.debt.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    } catch (err: any) {
      setTxError(sanitizeDatabaseErrorMessage(err, 'Could not record debt transaction.'));
    } finally {
      isTxSubmittingRef.current = false;
      setIsTxSubmitting(false);
    }
  };

  const handleToggleArchive = async (debt: DebtRecord) => {
    setActionFeedbackError(null);
    if (isOffline) {
      setActionFeedbackError(new OfflineReadOnlyError().message);
      return;
    }
    try {
      if (debt.isArchived) {
        await data.unarchiveDebt(debt.id);
      } else {
        await data.archiveDebt(debt.id);
      }
    } catch (err: any) {
      setActionFeedbackError(sanitizeDatabaseErrorMessage(err, 'Could not update archive status.'));
    }
  };

  const isReceiveSection = activeDirection === 'receive';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Debt"
        description="Manage money to receive and money to pay separately from routine spending until settled."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setIsActivityLogOpen(true)}
              type="button"
              className={SECONDARY_BUTTON_CLASS}
            >
              <History className="w-4 h-4" />
              <span>Activity Log</span>
            </button>
            <button
              onClick={() => openCreateModal(activeDirection)}
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              type="button"
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>Add Debt</span>
            </button>
          </div>
        }
      />

      <SectionDateFilterBar
        preset={datePreset}
        onPresetChange={setDatePreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
        ariaLabel="Filter debt records by date"
      />

      {actionFeedbackError && (
        <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
          {actionFeedbackError}
        </div>
      )}

      {(() => {
        const debtLoadError = getSectionFetchError(data.fetchErrors, ['debts', 'debt_repayments']);
        const showDebtErrorStage = Boolean(
          debtLoadError && data.debts.length === 0 && data.debtRepayments.length === 0
        );
        if (!debtLoadError) return null;
        if (showDebtErrorStage) {
          return (
            <SectionErrorState
              title="Could not load debt records"
              message={debtLoadError}
              onRetry={data.retryFetchData}
            />
          );
        }
        return (
          <SectionErrorState
            variant="banner"
            title="Could not refresh debt records"
            message={debtLoadError}
            onRetry={data.retryFetchData}
          />
        );
      })()}

      {!(getSectionFetchError(data.fetchErrors, ['debts', 'debt_repayments']) && data.debts.length === 0 && data.debtRepayments.length === 0) && (
      <>
      {/* Unified Overview Stage */}
      <section aria-label="Debt Overview" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between text-xs font-medium text-[#6e6e73]">
              <span>Money to Receive</span>
              <ArrowDownLeft className="w-4 h-4 text-[#1f7a4c]" />
            </div>
            <div>
              <div className="text-[22px] sm:text-[24px] font-semibold font-mono tabular-nums tracking-[-0.025em] text-[#1d1d1f] leading-tight">
                {formatCurrency(summary.totalToReceive, data.settings.currency)}
              </div>
              <p className="mt-1 text-xs text-[#86868b] font-mono tabular-nums">
                {summary.activeReceivableCount} active · {formatCurrency(summary.totalCollected, data.settings.currency)} received
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col justify-between gap-2">
            <span className="text-xs font-medium text-[#6e6e73]">Outstanding Receivables</span>
            <div>
              <div
                className={`text-[22px] sm:text-[24px] font-semibold font-mono tabular-nums tracking-[-0.025em] leading-tight ${
                  summary.outstandingReceivables > 0 ? 'text-[#1f7a4c]' : 'text-[#1d1d1f]'
                }`}
              >
                {formatCurrency(summary.outstandingReceivables, data.settings.currency)}
              </div>
              <p className="mt-1 text-xs text-[#86868b]">
                Remaining balance owed to you
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between text-xs font-medium text-[#6e6e73]">
              <span>Money to Pay</span>
              <ArrowUpRight className="w-4 h-4 text-[#c92a2a]" />
            </div>
            <div>
              <div className="text-[22px] sm:text-[24px] font-semibold font-mono tabular-nums tracking-[-0.025em] text-[#1d1d1f] leading-tight">
                {formatCurrency(summary.totalToPay, data.settings.currency)}
              </div>
              <p className="mt-1 text-xs text-[#86868b] font-mono tabular-nums">
                {summary.activePayableCount} active · {formatCurrency(summary.totalPaidOut, data.settings.currency)} paid
              </p>
            </div>
          </div>

          <div className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col justify-between gap-2">
            <span className="text-xs font-medium text-[#6e6e73]">Outstanding Payables</span>
            <div>
              <div
                className={`text-[22px] sm:text-[24px] font-semibold font-mono tabular-nums tracking-[-0.025em] leading-tight ${
                  summary.outstandingPayables > 0 ? 'text-[#c92a2a]' : 'text-[#1d1d1f]'
                }`}
              >
                {formatCurrency(summary.outstandingPayables, data.settings.currency)}
              </div>
              <p className="mt-1 text-xs text-[#86868b]">
                Remaining balance you owe
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Primary Two-Section Switcher: Money to Receive vs Money to Pay */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <SegmentedControl
          ariaLabel="Debt direction sections"
          size="md"
          value={activeDirection}
          onChange={setActiveDirection}
          options={[
            { id: 'receive', label: `Money to Receive (${summary.activeReceivableCount})` },
            { id: 'pay', label: `Money to Pay (${summary.activePayableCount})` }
          ]}
        />

        <div className="flex items-center gap-2">
          <SegmentedControl
            ariaLabel="Archive filter"
            size="sm"
            value={archiveMode}
            onChange={setArchiveMode}
            options={[
              { id: 'active', label: 'Active' },
              { id: 'archived', label: `Archived (${summary.archivedCount})` }
            ]}
          />
        </div>
      </div>

      <FilterBar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder={
          isReceiveSection
            ? 'Search borrower name or notes…'
            : 'Search lender name or notes…'
        }
        searchAriaLabel="Search debt records"
        filters={
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilterMode)}
            aria-label="Filter by debt status"
            className={`${SELECT_CLASS} sm:w-44`}
          >
            <option value="all">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Partially Paid">Partially Paid</option>
            <option value="Paid">Paid</option>
          </select>
        }
      />

      {/* Debt List & Table */}
      {filteredDebts.length === 0 ? (
        <EmptyState
          icon={isReceiveSection ? ArrowDownLeft : ArrowUpRight}
          iconName="debt"
          title={
            datePreset !== 'all' && data.debts.length > 0
              ? `No debts recorded in ${activePeriodLabel}`
              : archiveMode === 'archived'
                ? `No archived ${isReceiveSection ? 'receivable' : 'payable'} debts`
                : isReceiveSection
                  ? 'No Money to Receive recorded'
                  : 'No Money to Pay recorded'
          }
          description={
            datePreset !== 'all' || searchQuery || statusFilter !== 'all'
              ? 'No debt records match your active date, search, or status filter.'
              : isReceiveSection
                ? 'Track money lent (creates Debt Expense now & Debt Collection Income later) or items owed to you.'
                : 'Track cash borrowed (adds Income & Available Money) or item purchases separately from spending.'
          }
          actionLabel={archiveMode === 'archived' ? undefined : isReceiveSection ? 'Add Receivable' : 'Add Payable'}
          actionDisabled={isOffline}
          actionTitle={isOffline ? 'You are currently offline. You can view only.' : undefined}
          onAction={archiveMode === 'archived' ? undefined : () => openCreateModal(activeDirection)}
        />
      ) : (
        <>
          {/* Mobile Card List */}
          <div className="md:hidden divide-y divide-black/[0.06] bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            {visibleDebts.map((item) => {
              const { debt, originalAmount, totalPaid, remainingBalance, progressPercentage, status, isOverdue } = item;
              const dType = resolveDebtType(debt);
              return (
                <div key={debt.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="font-medium text-sm text-[#1d1d1f] block truncate">
                        {debt.personName}
                      </span>
                      <span className="text-[11px] font-medium text-[#0071e3] block truncate mt-0.5">
                        {getDebtTypeLabel(debt)}
                        {(dType === 'item_debt' || dType === 'credit_purchase') && debt.itemTitle
                          ? ` · ${debt.itemTitle}`
                          : ''}
                      </span>
                      <span className="text-xs text-[#6e6e73] block mt-0.5">
                        {status} · {formatHumanDate(debt.date)}
                        {debt.dueDate ? ` · Due ${formatHumanDate(debt.dueDate)}` : ''}
                        {isOverdue ? ' · Overdue' : ''}
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`font-mono font-semibold text-sm block tabular-nums ${
                          remainingBalance === 0
                            ? 'text-[#6e6e73]'
                            : debt.direction === 'receive'
                              ? 'text-[#1f7a4c]'
                              : 'text-[#c92a2a]'
                        }`}
                      >
                        {formatCurrency(remainingBalance, data.settings.currency)}
                      </span>
                      <span className="text-[11px] text-[#86868b] font-mono tabular-nums block">
                        of {formatCurrency(originalAmount, data.settings.currency)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="h-1.5 w-full rounded-full bg-[#f5f5f7] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          debt.direction === 'receive' ? 'bg-[#1f7a4c]' : 'bg-[#0071e3]'
                        }`}
                        style={{ width: `${progressPercentage}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#86868b] font-mono tabular-nums">
                      <span>
                        {debt.direction === 'receive' ? 'Received' : 'Paid'}: {formatCurrency(totalPaid, data.settings.currency)}
                      </span>
                      <span>{progressPercentage}%</span>
                    </div>
                  </div>

                  {debt.notes && (
                    <p className="text-xs text-[#6e6e73] leading-relaxed">{debt.notes}</p>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    {!debt.isArchived && remainingBalance > 0 && !isOffline ? (
                      <button
                        type="button"
                        onClick={() => openDetailsModal(item)}
                        className="min-h-[40px] px-3 rounded-xl bg-[#e8f2ff] hover:bg-[#dcebff] text-[#0071e3] text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {debt.direction === 'receive' ? 'Record Collection' : 'Record Repayment'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openDetailsModal(item)}
                        className="min-h-[40px] px-3 rounded-xl bg-[#f5f5f7] hover:bg-[#e8e8ed] text-[#1d1d1f] text-xs font-medium transition-colors cursor-pointer"
                      >
                        View History
                      </button>
                    )}

                    <div className="flex items-center gap-0.5">
                      <ActionIconButton
                        icon={Edit3}
                        label="Edit debt"
                        variant="edit"
                        disabled={isOffline}
                        onClick={() => openEditModal(item)}
                      />
                      <ActionIconButton
                        icon={debt.isArchived ? ArchiveRestore : Archive}
                        label={debt.isArchived ? 'Restore debt' : 'Archive debt'}
                        variant="neutral"
                        disabled={isOffline}
                        onClick={() => handleToggleArchive(debt)}
                      />
                      <ActionIconButton
                        icon={Trash2}
                        label="Delete debt"
                        variant="delete"
                        disabled={isOffline}
                        onClick={() => {
                          setDeleteDebtError(null);
                          setDeleteDebtTarget(item);
                        }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#fbfbfd] border-b border-black/[0.06] text-[11px] font-medium text-[#6e6e73]">
                  <th className="py-3 px-4">{isReceiveSection ? 'Borrower / Person' : 'Lender / Person'}</th>
                  <th className="py-3 px-4">Dates</th>
                  <th className="py-3 px-4 text-right">Original</th>
                  <th className="py-3 px-4 text-right">{isReceiveSection ? 'Received' : 'Paid'}</th>
                  <th className="py-3 px-4 text-right">Remaining</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-[13px] text-[#1d1d1f]">
                {visibleDebts.map((item) => {
                  const { debt, originalAmount, totalPaid, remainingBalance, progressPercentage, status, isOverdue } = item;
                  const dType = resolveDebtType(debt);
                  return (
                    <tr key={debt.id} className="hover:bg-[#f5f5f7]/60 transition-colors">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => openDetailsModal(item)}
                          className="font-medium text-[#1d1d1f] hover:text-[#0071e3] text-left cursor-pointer block transition-colors"
                        >
                          {debt.personName}
                        </button>
                        <span className="text-[11px] font-medium text-[#0071e3] block mt-0.5">
                          {getDebtTypeLabel(debt)}
                          {(dType === 'item_debt' || dType === 'credit_purchase') && debt.itemTitle
                            ? ` · ${debt.itemTitle}`
                            : ''}
                        </span>
                        {debt.notes && (
                          <span className="text-xs text-[#6e6e73] block mt-0.5 line-clamp-1">
                            {debt.notes}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#6e6e73] tabular-nums">
                        <div>{formatHumanDate(debt.date)}</div>
                        {debt.dueDate && (
                          <div className={isOverdue ? 'text-[#c92a2a]' : 'text-[#86868b]'}>
                            Due {formatHumanDate(debt.dueDate)}{isOverdue ? ' · Overdue' : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#1d1d1f]">
                        {formatCurrency(originalAmount, data.settings.currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#6e6e73]">
                        {formatCurrency(totalPaid, data.settings.currency)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-semibold tabular-nums ${
                          remainingBalance === 0
                            ? 'text-[#6e6e73]'
                            : debt.direction === 'receive'
                              ? 'text-[#1f7a4c]'
                              : 'text-[#c92a2a]'
                        }`}
                      >
                        {formatCurrency(remainingBalance, data.settings.currency)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="space-y-1 min-w-[110px]">
                          <div className="text-xs font-medium text-[#1d1d1f]">
                            {status}
                            {debt.isArchived ? ' · Archived' : ''}
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[#f5f5f7] overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                debt.direction === 'receive' ? 'bg-[#1f7a4c]' : 'bg-[#0071e3]'
                              }`}
                              style={{ width: `${progressPercentage}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          {!debt.isArchived && remainingBalance > 0 && (
                            <button
                              type="button"
                              disabled={isOffline}
                              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                              onClick={() => openDetailsModal(item)}
                              className="min-h-[34px] px-2.5 rounded-lg bg-[#e8f2ff] hover:bg-[#dcebff] text-[#0071e3] text-xs font-semibold transition-colors cursor-pointer mr-1 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              {debt.direction === 'receive' ? 'Collect' : 'Pay'}
                            </button>
                          )}
                          <ActionIconButton
                            icon={Eye}
                            label="View debt details"
                            variant="neutral"
                            onClick={() => openDetailsModal(item)}
                          />
                          <ActionIconButton
                            icon={Edit3}
                            label="Edit debt"
                            variant="edit"
                            disabled={isOffline}
                            onClick={() => openEditModal(item)}
                          />
                          <ActionIconButton
                            icon={debt.isArchived ? ArchiveRestore : Archive}
                            label={debt.isArchived ? 'Restore debt' : 'Archive debt'}
                            variant="neutral"
                            disabled={isOffline}
                            onClick={() => handleToggleArchive(debt)}
                          />
                          <ActionIconButton
                            icon={Trash2}
                            label="Delete debt"
                            variant="delete"
                            disabled={isOffline}
                            onClick={() => {
                              setDeleteDebtError(null);
                              setDeleteDebtTarget(item);
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {filteredDebts.length > visibleDebts.length && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
              <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                Showing {visibleDebts.length} of {filteredDebts.length} debt records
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
                  onClick={() => setVisibleLimit(filteredDebts.length)}
                  className="min-h-[40px] px-3 py-2 text-xs font-medium text-[#0071e3] hover:bg-[#e8f2ff] rounded-xl transition-colors cursor-pointer"
                >
                  Show all
                </button>
              </div>
            </div>
          )}
        </>
      )}
        </>
      )}

      {/* Create / Edit Debt Modal */}
      <Modal
        isOpen={isDebtModalOpen}
        onClose={() => { if (!isDebtSubmitting) setIsDebtModalOpen(false); }}
        disableClose={isDebtSubmitting}
        title={editingDebt ? 'Edit Debt Record' : 'Add Debt'}
        subtitle={
          editingDebt
            ? 'Update obligation details without altering historical settlements.'
            : 'Track an obligation separately from routine spending and income.'
        }
        footer={
          <>
            <button
              type="button"
              disabled={isDebtSubmitting}
              onClick={() => { if (!isDebtSubmitting) setIsDebtModalOpen(false); }}
              className={SECONDARY_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="submit"
              form={debtFormId}
              disabled={isOffline || isDebtSubmitting}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isDebtSubmitting ? 'Saving…' : editingDebt ? 'Update Debt' : 'Save Debt'}
            </button>
          </>
        }
      >
        <form id={debtFormId} onSubmit={handleSaveDebt} className="space-y-4">
          {(() => {
            const modalType: DebtType = editingDebt
              ? resolveDebtType(editingDebt.debt)
              : selectedCategory === 'Money'
                ? direction === 'receive'
                  ? 'money_lent'
                  : 'cash_borrowed'
                : 'item_debt';
            const isDirectionLocked = Boolean(
              editingDebt &&
                (editingDebt.repayments.length > 0 || modalType !== 'item_debt')
            );
            const showItemFields =
              selectedCategory !== 'Money' ||
              modalType === 'item_debt' ||
              modalType === 'credit_purchase';
            const showMoneyLentMethod = !editingDebt && modalType === 'money_lent';

            return (
              <>
                <div className="p-3 text-xs bg-[#fbfbfd] border border-black/[0.08] text-[#6e6e73] rounded-xl leading-relaxed">
                  {modalType === 'cash_borrowed' &&
                    (editingDebt
                      ? 'Linked to a Debt Borrowed Income entry. Updating amount, lender name, date, or notes updates that Income entry automatically.'
                      : 'Adds a Debt Borrowed Income entry and increases Available Money immediately. Repayments later create a Debt Expense and reduce Available Money.')}
                  {modalType === 'money_lent' &&
                    (editingDebt
                      ? 'Linked to a Money Lent Expense entry (Debt category). Updating amount, borrower name, date, or notes updates that Expense entry automatically.'
                      : 'Logs a Debt Expense and reduces Available Money immediately. Collections later add a Debt Collection Income entry.')}
                  {modalType === 'item_debt' &&
                    'Tracked strictly inside the Debt module. Creates 0 Expenses and 0 Income on creation or settlement, leaving Available Money unchanged.'}
                  {modalType === 'credit_purchase' &&
                    (editingDebt
                      ? 'Linked to a historical Credit Purchase Expense entry. Updating amount, item title, category, date, or notes updates that Expense entry automatically.'
                      : 'Adds an Expense under the selected category immediately without reducing Available Money yet.')}
                  {modalType === 'receivable' &&
                    'Legacy receivable record. Collections create linked Debt Collection Income entries when received.'}
                  {modalType === 'legacy' &&
                    'Legacy payable record. Repayments create linked Debt expense entries when paid.'}
                </div>

                {debtFormError && (
                  <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
                    {debtFormError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={LABEL_CLASS}>Direction</label>
                    <select
                      value={direction}
                      disabled={isDirectionLocked}
                      onChange={(e) => {
                        const nextDir = e.target.value as DebtDirection;
                        setDirection(nextDir);
                        if (selectedCategory === 'Money') {
                          setDebtType(nextDir === 'receive' ? 'money_lent' : 'cash_borrowed');
                        } else {
                          setDebtType('item_debt');
                        }
                      }}
                      className={`${SELECT_CLASS} disabled:opacity-60 disabled:cursor-not-allowed`}
                    >
                      <option value="receive">Money to Receive (someone owes me)</option>
                      <option value="pay">Money to Pay (I owe someone)</option>
                    </select>
                  </div>

                  <div>
                    <label className={LABEL_CLASS}>Category *</label>
                    <select
                      value={selectedCategory}
                      disabled={Boolean(
                        editingDebt &&
                          modalType !== 'item_debt' &&
                          modalType !== 'credit_purchase'
                      )}
                      onChange={(e) => {
                        const nextCat = e.target.value;
                        setSelectedCategory(nextCat);
                        if (nextCat === 'Money') {
                          setDebtType(direction === 'receive' ? 'money_lent' : 'cash_borrowed');
                          setItemTitle('');
                        } else {
                          setExpenseCategory(nextCat as ExpenseCategory);
                          if (!editingDebt) {
                            setDebtType('item_debt');
                          }
                        }
                      }}
                      className={`${SELECT_CLASS} disabled:opacity-60 disabled:cursor-not-allowed`}
                    >
                      {(!editingDebt ||
                        (modalType !== 'item_debt' && modalType !== 'credit_purchase')) && (
                        <option value="Money">
                          {direction === 'receive'
                            ? 'Money (Lending cash · affects Balance)'
                            : 'Money (Borrowing cash · affects Balance)'}
                        </option>
                      )}
                      <optgroup label="Item / Purchase Categories (Debt-only)">
                        {itemCategoryOptions.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                </div>

                {isDirectionLocked && (
                  <p className="-mt-2 text-[11px] text-[#86868b]">
                    Direction and type are locked for linked or settled debt records.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={LABEL_CLASS}>
                      {direction === 'receive'
                        ? 'Borrower / Person Name *'
                        : showItemFields
                          ? 'Merchant / Seller / Lender *'
                          : 'Lender / Person Name *'}
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      placeholder={
                        direction === 'receive'
                          ? 'e.g. Arun Kumar'
                          : showItemFields
                            ? 'e.g. Clothing Store / Friend'
                            : 'e.g. Father / Rahul'
                      }
                      value={personName}
                      onChange={(e) => setPersonName(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div>
                    <label className={LABEL_CLASS}>Amount ({data.settings.currency}) *</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      placeholder="0.00"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className={MONO_INPUT_CLASS}
                    />
                  </div>
                </div>

                {showItemFields && (
                  <div>
                    <label className={LABEL_CLASS}>Item Name *</label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      placeholder="e.g. T-shirt, Headphones, Dinner"
                      value={itemTitle}
                      onChange={(e) => setItemTitle(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                )}

                {showMoneyLentMethod && (
                  <div>
                    <label className={LABEL_CLASS}>Payment Method</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className={SELECT_CLASS}
                    >
                      <option value="Cash">Cash</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Digital Wallet">Digital Wallet</option>
                      <option value="Debit Card">Debit Card</option>
                      <option value="Credit Card">Credit Card</option>
                    </select>
                  </div>
                )}
              </>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Date *</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label className={LABEL_CLASS}>Due Date (Optional)</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div>
            <label className={LABEL_CLASS}>Notes (Optional)</label>
            <textarea
              rows={2}
              maxLength={500}
              placeholder="Optional agreement context or reference"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={TEXTAREA_CLASS}
            />
          </div>
        </form>
      </Modal>

      {/* Debt Details & Repayment/Collection Modal */}
      <Modal
        isOpen={selectedDebtItem !== null}
        onClose={() => { if (!isTxSubmitting) setSelectedDebtId(null); }}
        disableClose={isTxSubmitting}
        maxWidth="xl"
        title={
          selectedDebtItem
            ? selectedDebtItem.debt.personName
            : 'Debt Details'
        }
        subtitle={
          selectedDebtItem
            ? `${getDebtTypeLabel(selectedDebtItem.debt)}${(resolveDebtType(selectedDebtItem.debt) === 'item_debt' || resolveDebtType(selectedDebtItem.debt) === 'credit_purchase') && selectedDebtItem.debt.itemTitle ? ` (${selectedDebtItem.debt.itemTitle})` : ''} · Status: ${selectedDebtItem.status}${selectedDebtItem.debt.isArchived ? ' · Archived' : ''}`
            : undefined
        }
        footer={
          <button
            type="button"
            disabled={isTxSubmitting}
            onClick={() => { if (!isTxSubmitting) setSelectedDebtId(null); }}
            className={SECONDARY_BUTTON_CLASS}
          >
            Close
          </button>
        }
      >
        {selectedDebtItem && (
          <div className="space-y-5">
            {/* Summary Strip */}
            <div className="grid grid-cols-3 gap-3 rounded-2xl bg-[#f5f5f7] p-3.5">
              <div>
                <div className="text-[11px] font-medium text-[#6e6e73]">Original Amount</div>
                <div className="mt-1 text-sm sm:text-base font-semibold font-mono tabular-nums text-[#1d1d1f]">
                  {formatCurrency(selectedDebtItem.originalAmount, data.settings.currency)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#6e6e73]">
                  {selectedDebtItem.debt.direction === 'receive' ? 'Total Received' : 'Total Paid'}
                </div>
                <div className="mt-1 text-sm sm:text-base font-semibold font-mono tabular-nums text-[#1f7a4c]">
                  {formatCurrency(selectedDebtItem.totalPaid, data.settings.currency)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#6e6e73]">Remaining</div>
                <div
                  className={`mt-1 text-sm sm:text-base font-semibold font-mono tabular-nums ${
                    selectedDebtItem.remainingBalance > 0
                      ? selectedDebtItem.debt.direction === 'receive'
                        ? 'text-[#0071e3]'
                        : 'text-[#c92a2a]'
                      : 'text-[#6e6e73]'
                  }`}
                >
                  {formatCurrency(selectedDebtItem.remainingBalance, data.settings.currency)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6e6e73]">
              <span>Recorded: {formatHumanDate(selectedDebtItem.debt.date)}</span>
              {selectedDebtItem.debt.dueDate && (
                <span className={selectedDebtItem.isOverdue ? 'text-[#c92a2a] font-medium' : ''}>
                  Due: {formatHumanDate(selectedDebtItem.debt.dueDate)}
                  {selectedDebtItem.isOverdue ? ' · Overdue' : ''}
                </span>
              )}
            </div>

            {selectedDebtItem.debt.notes && (
              <p className="text-xs text-[#6e6e73] bg-[#fbfbfd] border border-black/[0.06] rounded-xl p-3 leading-relaxed">
                {selectedDebtItem.debt.notes}
              </p>
            )}

            {/* Record Partial or Full Repayment / Collection */}
            {!selectedDebtItem.debt.isArchived && selectedDebtItem.remainingBalance > 0 && (
              isOffline ? (
                <div className="rounded-2xl border border-black/[0.08] bg-[#f5f5f7] p-3.5 text-xs text-[#6e6e73]">
                  You are currently offline. You can view transaction history only — recording settlements requires an internet connection.
                </div>
              ) : (
                <form
                  id={txFormId}
                  onSubmit={handleRecordTransaction}
                  className="rounded-2xl border border-black/[0.08] bg-white p-4 space-y-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-[#1d1d1f]">
                      {selectedDebtItem.debt.direction === 'receive'
                        ? 'Record Collection'
                        : 'Record Repayment'}
                    </h4>
                    <button
                      type="button"
                      onClick={() => setTxAmount(String(selectedDebtItem.remainingBalance))}
                      className="text-xs font-medium text-[#0071e3] hover:underline cursor-pointer"
                    >
                      Fill remaining ({formatCurrency(selectedDebtItem.remainingBalance, data.settings.currency)})
                    </button>
                  </div>

                  <div className="p-2.5 text-xs bg-[#e8f2ff]/70 border border-[#0071e3]/15 text-[#004c99] rounded-xl">
                    {resolveDebtType(selectedDebtItem.debt) === 'item_debt'
                      ? 'Item debt settlement stays strictly inside the Debt module without creating an Expense or Income.'
                      : selectedDebtItem.debt.direction === 'receive'
                        ? 'Creates 1 linked Income entry (Debt Collection) and increases Available Money for this exact collected amount.'
                        : resolveDebtType(selectedDebtItem.debt) === 'credit_purchase'
                          ? 'Reduces your remaining Debt balance and Available Money without duplicating the original Expense.'
                          : 'Creates 1 linked Expense entry in the Debt category and reduces your Debt balance & Available Money.'}
                  </div>

                  {txError && (
                    <div className="p-2.5 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
                      {txError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className={LABEL_CLASS}>Amount ({data.settings.currency}) *</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        max={selectedDebtItem.remainingBalance}
                        required
                        placeholder="0.00"
                        value={txAmount}
                        onChange={(e) => setTxAmount(e.target.value)}
                        className={MONO_INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLASS}>Date *</label>
                      <input
                        type="date"
                        required
                        value={txDate}
                        onChange={(e) => setTxDate(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLASS}>Method</label>
                      <select
                        value={txMethod}
                        onChange={(e) => setTxMethod(e.target.value as PaymentMethod)}
                        className={SELECT_CLASS}
                      >
                        <option value="Cash">Cash</option>
                        <option value="Bank Transfer">Bank Transfer</option>
                        <option value="Digital Wallet">Digital Wallet</option>
                        <option value="Debit Card">Debit Card</option>
                        <option value="Credit Card">Credit Card</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                    <div className="flex-1">
                      <label className={LABEL_CLASS}>Notes (Optional)</label>
                      <input
                        type="text"
                        maxLength={500}
                        placeholder="Installment note or reference"
                        value={txNotes}
                        onChange={(e) => setTxNotes(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isOffline || isTxSubmitting}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      {isTxSubmitting
                        ? 'Saving…'
                        : selectedDebtItem.debt.direction === 'receive'
                          ? 'Save Collection'
                          : 'Save Repayment'}
                    </button>
                  </div>
                </form>
              )
            )}

            {/* Transaction History */}
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-[#6e6e73] uppercase tracking-wide">
                Transaction History ({selectedDebtItem.repayments.length})
              </h4>

              {selectedDebtItem.repayments.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-black/[0.1] p-4 text-center text-xs text-[#86868b]">
                  No {selectedDebtItem.debt.direction === 'receive' ? 'collections' : 'repayments'} recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-black/[0.06] rounded-2xl border border-black/[0.08] overflow-hidden bg-white">
                  {selectedDebtItem.repayments.map((rep) => (
                    <div key={rep.id} className="p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-sm text-[#1d1d1f] tabular-nums">
                            {formatCurrency(rep.amount, data.settings.currency)}
                          </span>
                          <span className="text-xs text-[#6e6e73]">
                            · {rep.paymentMethod}
                          </span>
                        </div>
                        <div className="text-xs text-[#86868b] mt-0.5">
                          {formatHumanDate(rep.date)}
                          {rep.notes ? ` · ${rep.notes}` : ''}
                        </div>
                      </div>
                      <ActionIconButton
                        icon={Trash2}
                        label="Delete transaction"
                        variant="delete"
                        disabled={isOffline}
                        onClick={() => {
                          setDeleteRepaymentError(null);
                          setDeleteRepaymentId(rep.id);
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Debt Confirm Dialog */}
      <ConfirmDialog
        isOpen={deleteDebtTarget !== null}
        title="Delete Debt Record"
        message={(() => {
          if (!deleteDebtTarget) return '';
          const t = resolveDebtType(deleteDebtTarget.debt);
          if (t === 'cash_borrowed') {
            return `Delete Cash Borrowed debt for ${deleteDebtTarget.debt.personName}? This will also remove the linked Debt Borrowed income entry and ${deleteDebtTarget.repayments.length} linked repayment ${deleteDebtTarget.repayments.length === 1 ? 'record' : 'records'}.`;
          }
          if (t === 'money_lent') {
            return `Delete Money Lent debt for ${deleteDebtTarget.debt.personName}? This will also remove the linked Money Lent expense entry and ${deleteDebtTarget.repayments.length} linked collection ${deleteDebtTarget.repayments.length === 1 ? 'record' : 'records'}.`;
          }
          if (t === 'item_debt') {
            return `Delete Item Debt for ${deleteDebtTarget.debt.personName}${deleteDebtTarget.debt.itemTitle ? ` (${deleteDebtTarget.debt.itemTitle})` : ''}? This removes only the Debt entry and its internal settlement history.`;
          }
          if (t === 'credit_purchase') {
            return `Delete Credit Purchase debt for ${deleteDebtTarget.debt.personName}? This will also remove the linked expense entry and ${deleteDebtTarget.repayments.length} repayment ${deleteDebtTarget.repayments.length === 1 ? 'record' : 'records'}.`;
          }
          if (deleteDebtTarget.repayments.length > 0) {
            return `Delete debt for ${deleteDebtTarget.debt.personName}? This will also remove ${deleteDebtTarget.repayments.length} linked ${deleteDebtTarget.debt.direction === 'receive' ? 'collection income' : 'repayment expense'} ${deleteDebtTarget.repayments.length === 1 ? 'record' : 'records'}. Use Archive if you want to keep history.`;
          }
          return `Permanently delete debt record for ${deleteDebtTarget.debt.personName || 'this person'}?`;
        })()}
        confirmLabel="Delete Debt"
        isLoading={isDeletingDebt}
        error={deleteDebtError}
        onConfirm={async () => {
          if (!deleteDebtTarget || isDeletingDebt) return;
          if (isOffline) {
            setDeleteDebtError(new OfflineReadOnlyError().message);
            return;
          }
          setIsDeletingDebt(true);
          setDeleteDebtError(null);
          try {
            const targetId = deleteDebtTarget.debt.id;
            await data.deleteDebt(targetId);
            if (selectedDebtId === targetId) {
              setSelectedDebtId(null);
            }
            setDeleteDebtTarget(null);
          } catch (err) {
            setDeleteDebtError(sanitizeDatabaseErrorMessage(err, 'Failed to delete debt record.'));
          } finally {
            setIsDeletingDebt(false);
          }
        }}
        onCancel={() => {
          setDeleteDebtError(null);
          setDeleteDebtTarget(null);
        }}
      />

      {/* Delete Repayment / Collection Confirm Dialog */}
      <ConfirmDialog
        isOpen={deleteRepaymentId !== null}
        title="Delete Transaction"
        message={
          selectedDebtItem && resolveDebtType(selectedDebtItem.debt) === 'item_debt'
            ? 'Deleting this payment restores the Item Debt remaining balance without affecting Expenses or Income. Continue?'
            : selectedDebtItem && resolveDebtType(selectedDebtItem.debt) === 'credit_purchase'
              ? 'Deleting this repayment will restore the Debt remaining balance and Available Money. Continue?'
              : 'Deleting this transaction will also remove its linked Expense/Income record and restore the Debt remaining balance. Continue?'
        }
        confirmLabel="Delete Transaction"
        isLoading={isDeletingRepayment}
        error={deleteRepaymentError}
        onConfirm={async () => {
          if (!deleteRepaymentId || isDeletingRepayment) return;
          if (isOffline) {
            setDeleteRepaymentError(new OfflineReadOnlyError().message);
            return;
          }
          setIsDeletingRepayment(true);
          setDeleteRepaymentError(null);
          try {
            await data.deleteDebtRepayment(deleteRepaymentId);
            setDeleteRepaymentId(null);
          } catch (err) {
            setDeleteRepaymentError(
              sanitizeDatabaseErrorMessage(err, 'Failed to delete transaction.')
            );
          } finally {
            setIsDeletingRepayment(false);
          }
        }}
        onCancel={() => {
          setDeleteRepaymentError(null);
          setDeleteRepaymentId(null);
        }}
      />

      <SectionActivityLogModal
        isOpen={isActivityLogOpen}
        onClose={() => setIsActivityLogOpen(false)}
        section="debt"
      />
    </div>
  );
};
