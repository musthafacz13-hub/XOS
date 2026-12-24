import React, { useDeferredValue, useEffect, useState, useMemo, useRef, useId } from 'react';
import { CalendarClock, CreditCard, History, Plus, Trash2, Edit3, WifiOff } from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { useMonthlySuggestions } from '../../hooks/useMonthlySuggestions';
import { useXOSData } from '../../hooks/useXOSData';
import { Expense, ExpenseCategory, PaymentMethod, RecurrenceFrequency } from '../../types';
import {
  calculateAccountBalances,
  filterRecordsByDateRange,
  getActiveSavingsGoalsFromSnapshot,
  getSpendableAccountBalance,
  resolveDebtType,
  resolveExpenseAccount
} from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getTodayString } from '../../utils/formatters';
import { EmptyState } from '../common/EmptyState';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import {
  SectionDateFilterBar,
  SectionDatePreset,
  formatSectionPeriodLabel
} from '../common/SectionDateFilterBar';
import { SectionActivityLogModal } from '../activity/SectionActivityLogModal';
import { MonthlySuggestionsManagerModal } from '../monthly-suggestions/MonthlySuggestionsManagerModal';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  ActionIconButton,
  FilterBar,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  MetricCard,
  Modal,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard
} from '../ui';

const CHART_COLORS = ['#0071e3', '#1d1d1f', '#5ac8fa', '#6e6e73', '#aeaeb2', '#005bb5', '#d2d2d7'];

export const ExpensesView: React.FC = () => {
  const { isOffline } = useConnectivity();
  const data = useXOSData();
  const monthlySuggestions = useMonthlySuggestions();
  const [isMonthlyManagerOpen, setIsMonthlyManagerOpen] = useState(false);

  const addedSuggestionIdsForMonth = useMemo(
    () =>
      new Set(
        monthlySuggestions.addedItems.map(item => item.suggestion.id)
      ),
    [monthlySuggestions.addedItems]
  );

  const [datePreset, setDatePreset] = useState<SectionDatePreset>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(50);

  useEffect(() => {
    setVisibleLimit(50);
  }, [datePreset, customStart, customEnd, deferredSearchQuery, selectedCategory, selectedPaymentMethod]);

  // Confirmation dialog state
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);

  // Modal state
  const baseFormId = useId();
  const [modalSeq, setModalSeq] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);
  const expenseFormId = `${baseFormId}-expense-${modalSeq}`;

  // Form fields
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>(() => data.settings.customExpenseCategories[0] || 'Other');
  const [date, setDate] = useState(getTodayString());
  const [time, setTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Credit Card');
  const [notes, setNotes] = useState('');
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurringFrequency, setRecurringFrequency] = useState<RecurrenceFrequency>('Monthly');

  const openCreateModal = () => {
    isSubmittingRef.current = false;
    setEditingExpense(null);
    setFormError(null);
    setIsSubmitting(false);
    setTitle('');
    setAmount('');
    setCategory(data.settings.customExpenseCategories[0] || 'Other');
    setDate(getTodayString());
    setTime(new Date().toTimeString().slice(0, 5));
    setPaymentMethod('Credit Card');
    setNotes('');
    setIsRecurring(false);
    setRecurringFrequency('Monthly');
    setModalSeq(seq => seq + 1);
    setIsModalOpen(true);
  };

  const openEditModal = (exp: Expense) => {
    isSubmittingRef.current = false;
    setEditingExpense(exp);
    setFormError(null);
    setIsSubmitting(false);
    setTitle(exp.title);
    setAmount(String(exp.amount));
    setCategory(exp.category);
    setDate(exp.date);
    setTime(exp.time || '12:00');
    setPaymentMethod(exp.paymentMethod);
    setNotes(exp.notes || '');
    setIsRecurring(!!exp.isRecurring);
    setRecurringFrequency(
      exp.recurringFrequency && exp.recurringFrequency !== 'None' ? exp.recurringFrequency : 'Monthly'
    );
    setModalSeq(seq => seq + 1);
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;
    if (isOffline) {
      setFormError('You are currently offline. You can view only.');
      return;
    }

    if (!title.trim()) {
      setFormError('Expense title is required.');
      return;
    }

    const numAmount = parseFloat(amount);
    if (!amount || isNaN(numAmount) || numAmount <= 0) {
      setFormError('Amount must be greater than zero.');
      return;
    }

    isSubmittingRef.current = true;
    setFormError(null);
    setIsSubmitting(true);

    const payload = {
      title: title.trim(),
      amount: numAmount,
      category,
      date,
      time,
      paymentMethod,
      notes: notes.trim(),
      isRecurring,
      recurringFrequency: isRecurring ? recurringFrequency : 'None'
    };

    try {
      if (editingExpense) {
        await data.updateExpense(editingExpense.id, payload);
      } else {
        await data.addExpense(payload);
      }
      setIsModalOpen(false);
    } catch (err: any) {
      if (import.meta.env?.DEV) {
        console.error('Failed to save expense:', err);
      }
      setFormError(sanitizeDatabaseErrorMessage(err, 'Database error: Could not save expense.'));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleDelete = (id: string) => {
    setDeleteError(null);
    setDeleteTargetId(id);
  };

  const dateFilteredExpenses = useMemo(
    () => filterRecordsByDateRange(data.expenses, datePreset, customStart, customEnd),
    [data.expenses, datePreset, customStart, customEnd]
  );

  const filteredExpenses = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase();
    return dateFilteredExpenses.filter(e => {
      if (selectedCategory !== 'all' && e.category !== selectedCategory) return false;
      if (selectedPaymentMethod !== 'all' && e.paymentMethod !== selectedPaymentMethod) return false;
      if (q) {
        return (
          e.title.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q) ||
          (e.notes && e.notes.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [dateFilteredExpenses, selectedCategory, selectedPaymentMethod, deferredSearchQuery]);

  const activePeriodLabel = formatSectionPeriodLabel(datePreset, customStart, customEnd);

  const visibleExpenses = useMemo(
    () => filteredExpenses.slice(0, visibleLimit),
    [filteredExpenses, visibleLimit]
  );

  const totalExpenseSum = useMemo(
    () => filteredExpenses.reduce((sum, e) => sum + e.amount, 0),
    [filteredExpenses]
  );

  const globalAccountBalances = useMemo(() => {
    const activeSavings = getActiveSavingsGoalsFromSnapshot(data.goals, data.savingsGoals);
    return calculateAccountBalances(
      data.incomes,
      data.expenses,
      activeSavings,
      data.savingsTransactions,
      {
        debts: data.debts,
        debtRepayments: data.debtRepayments,
        accountTransfers: data.accountTransfers
      }
    );
  }, [
    data.incomes,
    data.expenses,
    data.goals,
    data.savingsGoals,
    data.savingsTransactions,
    data.debts,
    data.debtRepayments,
    data.accountTransfers
  ]);

  const categoryChartData = useMemo(() => {
    const categoryMap: Record<string, number> = {};
    filteredExpenses.forEach(e => {
      categoryMap[e.category] = (categoryMap[e.category] || 0) + e.amount;
    });

    return Object.entries(categoryMap)
      .map(([name, value]) => ({
        name,
        value: Number(value.toFixed(2))
      }))
      .sort((a, b) => b.value - a.value);
  }, [filteredExpenses]);

  const expenseCategoryOptions = useMemo(() => {
    const base = (data.settings.customExpenseCategories || []).filter(Boolean);
    return base.length > 0 ? Array.from(new Set(base)) : ['Other'];
  }, [data.settings.customExpenseCategories]);

  const filterCategoryOptions = useMemo(() => {
    const merged = new Set(expenseCategoryOptions);
    data.expenses.forEach(exp => {
      if (exp.category) merged.add(exp.category);
    });
    return Array.from(merged);
  }, [expenseCategoryOptions, data.expenses]);

  const debtById = useMemo(
    () => new Map(data.debts.map(d => [d.id, d])),
    [data.debts]
  );

  const isMoneyLentOriginExpense = (exp: Expense | null | undefined): boolean => {
    if (!exp?.debtOriginId) return false;
    const originDebt = debtById.get(exp.debtOriginId);
    if (originDebt) {
      return resolveDebtType(originDebt) === 'money_lent';
    }
    return exp.category === 'Debt';
  };

  const modalCategoryOptions = useMemo(() => {
    if (category && !expenseCategoryOptions.includes(category)) {
      return [category, ...expenseCategoryOptions];
    }
    return expenseCategoryOptions;
  }, [expenseCategoryOptions, category]);

  const expensesLoadError = getSectionFetchError(data.fetchErrors, ['expenses']);
  const showExpensesErrorStage = Boolean(expensesLoadError && data.expenses.length === 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Expenses"
        description="Log, categorize, and analyze your personal expenditures."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setIsMonthlyManagerOpen(true)}
              type="button"
              className={SECONDARY_BUTTON_CLASS}
            >
              <CalendarClock className="w-4 h-4 text-[#0071e3]" />
              <span>Monthly Suggestions</span>
            </button>
            <button
              onClick={() => setIsActivityLogOpen(true)}
              type="button"
              className={SECONDARY_BUTTON_CLASS}
            >
              <History className="w-4 h-4" />
              <span>Activity Log</span>
            </button>
            <button
              onClick={openCreateModal}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>Add Expense</span>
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
        ariaLabel="Filter expenses by date"
      />

      {expensesLoadError && !showExpensesErrorStage && (
        <SectionErrorState
          variant="banner"
          title="Could not refresh expenses"
          message={expensesLoadError}
          onRetry={data.retryFetchData}
        />
      )}

      {showExpensesErrorStage ? (
        <SectionErrorState
          title="Could not load expenses"
          message={expensesLoadError!}
          onRetry={data.retryFetchData}
        />
      ) : (
        <>
          {/* Unified Summary & Distribution Stage */}
          <section aria-label="Expense Overview" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div className="lg:col-span-4 rounded-2xl bg-white border border-black/[0.06] p-5 sm:p-6 flex flex-col justify-between gap-4">
                <span className="text-xs font-medium text-[#6e6e73]">Total Expenses · {activePeriodLabel}</span>
                <div>
                  <div className="text-[28px] sm:text-[32px] font-semibold font-mono tabular-nums tracking-[-0.03em] text-[#1d1d1f] leading-tight">
                    {formatCurrency(totalExpenseSum, data.settings.currency)}
                  </div>
                  <p className="mt-1.5 text-xs text-[#86868b]">
                    {filteredExpenses.length} {filteredExpenses.length === 1 ? 'transaction' : 'transactions'} · {categoryChartData.length} {categoryChartData.length === 1 ? 'category' : 'categories'}
                  </p>
                </div>
              </div>

              <SectionCard
                title="Expense Distribution"
                subtitle="Spending breakdown by category"
                className="lg:col-span-8"
              >
                {categoryChartData.length === 0 ? (
                  <div className="h-36 flex items-center justify-center text-xs text-[#86868b]">
                    No expense transactions logged yet. Add an expense to view distribution.
                  </div>
                ) : (
                  <div className="h-44 w-full flex items-center justify-center">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={categoryChartData}
                          cx="50%"
                          cy="50%"
                          innerRadius={40}
                          outerRadius={60}
                          paddingAngle={2}
                          dataKey="value"
                        >
                          {categoryChartData.map((_, index) => (
                            <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(val: any) => [formatCurrency(Number(val || 0), data.settings.currency), 'Amount']}
                          contentStyle={{
                            backgroundColor: '#ffffff',
                            color: '#1d1d1f',
                            borderRadius: '12px',
                            fontSize: '12px',
                            border: '1px solid rgba(0,0,0,0.08)',
                            boxShadow: '0 8px 24px rgba(0,0,0,0.08)'
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '11px', color: '#6e6e73' }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </SectionCard>
            </div>
          </section>

          {/* Filters */}
          <FilterBar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search expense titles or notes…"
            searchAriaLabel="Search expenses"
            filters={
              <>
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  aria-label="Filter by category"
                  className={`${SELECT_CLASS} sm:w-44`}
                >
                  <option value="all">All Categories</option>
                  {filterCategoryOptions.map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>

                <select
                  value={selectedPaymentMethod}
                  onChange={(e) => setSelectedPaymentMethod(e.target.value)}
                  aria-label="Filter by payment method"
                  className={`${SELECT_CLASS} sm:w-48`}
                >
                  <option value="all">All Payment Methods</option>
                  <option value="Cash">Cash</option>
                  <option value="Credit Card">Credit Card</option>
                  <option value="Debit Card">Debit Card</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Digital Wallet">Digital Wallet</option>
                </select>
              </>
            }
          />

          {/* Data Presentation */}
          {filteredExpenses.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              iconName="expenses"
              title={datePreset !== 'all' && data.expenses.length > 0 ? 'No expenses in this period' : 'No expenses recorded yet'}
              description={
                datePreset !== 'all' || searchQuery || selectedCategory !== 'all' || selectedPaymentMethod !== 'all'
                  ? 'No transactions found with the active date or filter criteria.'
                  : 'Keep track of where your money goes by recording your first expense entry.'
              }
              actionLabel="Log Expense"
              onAction={openCreateModal}
              actionDisabled={isOffline}
              actionTitle={isOffline ? 'You are currently offline. You can view only.' : undefined}
            />
          ) : (
        <>
          {/* Mobile List */}
          <div className="md:hidden divide-y divide-black/[0.06] bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            {visibleExpenses.map((exp) => (
                <div key={exp.id} className="cv-auto p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="font-medium text-sm text-[#1d1d1f] block truncate">{exp.title}</span>
                      <span className="text-xs text-[#6e6e73] block truncate mt-0.5">
                        {exp.category} · {exp.paymentMethod}
                        {exp.sourceNoteId ? ' · From Note' : ''}
                        {exp.debtRepaymentId ? ' · Debt Repayment' : ''}
                        {exp.debtOriginId ? (isMoneyLentOriginExpense(exp) ? ' · Money Lent' : ' · Credit Purchase') : ''}
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-mono font-semibold text-sm text-[#1d1d1f] block tabular-nums">
                        {formatCurrency(exp.amount, data.settings.currency)}
                      </span>
                      <span className="text-[11px] text-[#86868b] font-mono tabular-nums block">
                        {formatHumanDate(exp.date)}{exp.time ? ` · ${exp.time}` : ''}
                      </span>
                    </div>
                  </div>

                  {exp.notes && (
                    <p className="text-xs text-[#6e6e73] leading-relaxed">
                      {exp.notes}
                    </p>
                  )}

                  <div className="flex items-center justify-between pt-1 text-xs text-[#86868b]">
                    <span>{exp.isRecurring ? `Recurring · ${exp.recurringFrequency}` : 'One-time'}</span>
                    <div className="flex items-center gap-1 -mr-1">
                      <ActionIconButton
                        icon={Edit3}
                        label="Edit expense"
                        variant="edit"
                        disabled={isOffline}
                        onClick={() => openEditModal(exp)}
                      />
                      <ActionIconButton
                        icon={Trash2}
                        label="Delete expense"
                        variant="delete"
                        disabled={isOffline}
                        onClick={() => handleDelete(exp.id)}
                      />
                    </div>
                  </div>
                </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#fbfbfd] border-b border-black/[0.06] text-[11px] font-medium text-[#6e6e73]">
                  <th className="py-3 px-4">Title &amp; Notes</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Payment Method</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-[13px] text-[#1d1d1f]">
                {visibleExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-[#f5f5f7]/60 transition-colors">
                      <td className="py-3 px-4">
                        <span className="font-medium text-[#1d1d1f] block">
                          {exp.title}
                          {exp.sourceNoteId && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">· From Note</span>
                          )}
                          {exp.debtRepaymentId && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">· Debt Repayment</span>
                          )}
                          {exp.debtOriginId && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">
                              {isMoneyLentOriginExpense(exp) ? '· Money Lent' : '· Credit Purchase'}
                            </span>
                          )}
                        </span>
                        {exp.notes && <span className="text-xs text-[#6e6e73] block mt-0.5">{exp.notes}</span>}
                      </td>
                      <td className="py-3 px-4 text-[#1d1d1f]">
                        {exp.category}
                        {exp.isRecurring && (
                          <span className="text-xs text-[#6e6e73] ml-1.5">· {exp.recurringFrequency}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#6e6e73] tabular-nums">
                        {formatHumanDate(exp.date)} {exp.time ? `· ${exp.time}` : ''}
                      </td>
                      <td className="py-3 px-4 text-[#6e6e73]">
                        {exp.paymentMethod}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-[#1d1d1f] tabular-nums">
                        {formatCurrency(exp.amount, data.settings.currency)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-0.5">
                          <ActionIconButton
                            icon={Edit3}
                            label="Edit expense"
                            variant="edit"
                            disabled={isOffline}
                            onClick={() => openEditModal(exp)}
                          />
                          <ActionIconButton
                            icon={Trash2}
                            label="Delete expense"
                            variant="delete"
                            disabled={isOffline}
                            onClick={() => handleDelete(exp.id)}
                          />
                        </div>
                      </td>
                    </tr>
                ))}
              </tbody>
            </table>
          </div>

          {filteredExpenses.length > visibleExpenses.length && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
              <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                Showing {visibleExpenses.length} of {filteredExpenses.length} expenses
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
                  onClick={() => setVisibleLimit(filteredExpenses.length)}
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

      {/* Modal Add / Edit Expense */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { if (!isSubmitting) setIsModalOpen(false); }}
        disableClose={isSubmitting}
        title={editingExpense ? 'Edit Expense' : 'Log Expense'}
        subtitle="Record transaction details and payment method."
        footer={
          <>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                if (!isSubmitting) setIsModalOpen(false);
              }}
              className={SECONDARY_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="submit"
              form={expenseFormId}
              disabled={isSubmitting || isOffline}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isSubmitting ? 'Saving…' : (editingExpense ? 'Update Expense' : 'Save Expense')}
            </button>
          </>
        }
      >
        <form id={expenseFormId} onSubmit={handleSubmit} className="space-y-4">
          {isOffline && (
            <div className="p-3 text-xs bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] rounded-xl flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>You are currently offline. You can view only.</span>
            </div>
          )}

          {editingExpense?.debtRepaymentId && (
            <div className="p-3 text-xs bg-[#e8f2ff] border border-[#0071e3]/20 text-[#004c99] rounded-xl leading-relaxed">
              This expense is linked to a Debt repayment. Updating the amount or date automatically updates the Debt balance and status.
            </div>
          )}

          {editingExpense?.debtOriginId && (
            <div className="p-3 text-xs bg-[#e8f2ff] border border-[#0071e3]/20 text-[#004c99] rounded-xl leading-relaxed">
              {isMoneyLentOriginExpense(editingExpense)
                ? 'This expense originated from a Money Lent Debt. Updating the amount or date automatically updates the linked Debt.'
                : 'This expense originated from a Credit Purchase Debt. Updating the amount, title, category, or date automatically updates the linked Debt.'}
            </div>
          )}

          {formError && (
            <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Title *</label>
              <input
                type="text"
                required
                maxLength={120}
                placeholder="e.g. Grocery supplies"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                disabled={Boolean(editingExpense?.debtRepaymentId || isMoneyLentOriginExpense(editingExpense))}
                title={
                  editingExpense?.debtRepaymentId || isMoneyLentOriginExpense(editingExpense)
                    ? 'Debt-linked expense category must remain Debt.'
                    : undefined
                }
                className={`${SELECT_CLASS} disabled:opacity-60 disabled:cursor-not-allowed`}
              >
                {modalCategoryOptions.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL_CLASS}>Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Time (HH:mm)</label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={MONO_INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Payment Method</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className={SELECT_CLASS}
              >
                <option value="Cash">Cash</option>
                <option value="Credit Card">Credit Card</option>
                <option value="Debit Card">Debit Card</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Digital Wallet">Digital Wallet</option>
              </select>
              {(() => {
                const resolved = resolveExpenseAccount(paymentMethod);
                if (resolved.account === 'credit_card') {
                  return (
                    <p className="mt-1 text-[11px] text-[#6e6e73]">
                      Charged to Credit Card balance (does not reduce liquid accounts now)
                    </p>
                  );
                }
                const available = getSpendableAccountBalance(globalAccountBalances, resolved.account);
                return (
                  <p className="mt-1 text-[11px] text-[#6e6e73] font-mono tabular-nums">
                    Available in {resolved.account === 'bank' ? 'Bank' : resolved.account === 'cash' ? 'Cash' : 'Digital Wallet'}:{' '}
                    {formatCurrency(available, data.settings.currency)}
                  </p>
                );
              })()}
            </div>
            <div>
              <label className={LABEL_CLASS}>Notes</label>
              <input
                type="text"
                maxLength={500}
                placeholder="Optional memo"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-[#1d1d1f] cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={isRecurring}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsRecurring(checked);
                    if (checked && recurringFrequency === 'None') {
                      setRecurringFrequency('Monthly');
                    }
                  }}
                  className="rounded border-black/20 text-[#0071e3] focus:ring-[#0071e3]"
                />
                <span>Mark as recurring</span>
              </label>

              {isRecurring && (
                <select
                  value={recurringFrequency}
                  onChange={(e) => setRecurringFrequency(e.target.value as RecurrenceFrequency)}
                  className={`${SELECT_CLASS} sm:w-40`}
                >
                  <option value="Daily">Daily</option>
                  <option value="Weekly">Weekly</option>
                  <option value="Monthly">Monthly</option>
                  <option value="Yearly">Yearly</option>
                </select>
              )}
            </div>
            {isRecurring && (
              <p className="text-xs text-[#6e6e73]">
                Labels this expense with a recurring schedule for tracking; future entries are logged manually.
              </p>
            )}
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTargetId !== null}
        title="Delete Expense Record"
        message={(() => {
          const target = data.expenses.find(e => e.id === deleteTargetId);
          if (target?.debtRepaymentId) {
            return 'Deleting this Debt-linked expense will also remove the linked repayment record and restore the Debt remaining balance. Continue?';
          }
          if (target?.debtOriginId) {
            return isMoneyLentOriginExpense(target)
              ? 'Deleting this Money Lent expense will also remove the linked Debt record and any collection history. Continue?'
              : 'Deleting this Credit Purchase expense will also remove the linked Debt record and any repayment history. Continue?';
          }
          return 'Are you sure you want to permanently delete this expense from your records?';
        })()}
        confirmLabel="Delete Expense"
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!deleteTargetId || isDeleting) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await data.deleteExpense(deleteTargetId);
            setDeleteTargetId(null);
          } catch (err) {
            if (import.meta.env?.DEV) {
              console.error('Delete expense failed:', err);
            }
            setDeleteError(sanitizeDatabaseErrorMessage(err, 'Failed to delete expense record.'));
          } finally {
            setIsDeleting(false);
          }
        }}
        onCancel={() => {
          setDeleteError(null);
          setDeleteTargetId(null);
        }}
      />

      <SectionActivityLogModal
        isOpen={isActivityLogOpen}
        onClose={() => setIsActivityLogOpen(false)}
        section="expenses"
      />

      <MonthlySuggestionsManagerModal
        isOpen={isMonthlyManagerOpen}
        onClose={() => setIsMonthlyManagerOpen(false)}
        currency={data.settings.currency}
        monthLabel={monthlySuggestions.calendar.monthLabel}
        expenseCategories={data.settings.customExpenseCategories}
        suggestions={monthlySuggestions.suggestions}
        addedSuggestionIdsForMonth={addedSuggestionIdsForMonth}
        isOffline={isOffline}
        onInitializeDefaults={monthlySuggestions.initializeDefaults}
        onCreateSuggestion={monthlySuggestions.createSuggestion}
        onUpdateSuggestion={monthlySuggestions.updateSuggestion}
        onToggleSuggestionActive={monthlySuggestions.toggleSuggestionActive}
        onDeleteSuggestion={monthlySuggestions.deleteSuggestion}
      />
    </div>
  );
};
