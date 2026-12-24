import { useEffect, useMemo, useState } from 'react';
import { repository } from '../services/repository';

const REPOSITORY_ACTIONS = {
  saveSettings: (s: Parameters<typeof repository.saveSettings>[0]) => repository.saveSettings(s),
  persistSettingsBundle: (b: Parameters<typeof repository.persistSettingsBundle>[0]) => repository.persistSettingsBundle(b),
  persistSalaryConfig: (c: Parameters<typeof repository.persistSalaryConfig>[0]) => repository.persistSalaryConfig(c),
  addGoal: (g: Parameters<typeof repository.addGoal>[0]) => repository.addGoal(g),
  updateGoal: (id: string, u: Parameters<typeof repository.updateGoal>[1]) => repository.updateGoal(id, u),
  deleteGoal: (id: string) => repository.deleteGoal(id),

  addExpense: (e: Parameters<typeof repository.addExpense>[0]) => repository.addExpense(e),
  updateExpense: (id: string, u: Parameters<typeof repository.updateExpense>[1]) => repository.updateExpense(id, u),
  deleteExpense: (id: string) => repository.deleteExpense(id),

  addIncome: (i: Parameters<typeof repository.addIncome>[0]) => repository.addIncome(i),
  updateIncome: (id: string, u: Parameters<typeof repository.updateIncome>[1]) => repository.updateIncome(id, u),
  deleteIncome: (id: string) => repository.deleteIncome(id),

  upsertAttendanceRecord: (r: Parameters<typeof repository.upsertAttendanceRecord>[0]) => repository.upsertAttendanceRecord(r),
  deleteAttendanceRecord: (id: string) => repository.deleteAttendanceRecord(id),

  addSavingsGoal: (g: Parameters<typeof repository.addSavingsGoal>[0]) => repository.addSavingsGoal(g),
  updateSavingsGoal: (id: string, u: Parameters<typeof repository.updateSavingsGoal>[1]) => repository.updateSavingsGoal(id, u),
  deleteSavingsGoal: (id: string) => repository.deleteSavingsGoal(id),
  addSavingsTransaction: (tx: Parameters<typeof repository.addSavingsTransaction>[0]) => repository.addSavingsTransaction(tx),
  deleteSavingsTransaction: (id: string) => repository.deleteSavingsTransaction(id),

  recordSalaryPayout: (p: Parameters<typeof repository.recordSalaryPayout>[0], sync?: boolean, allowReplace?: boolean) =>
    repository.recordSalaryPayout(p, sync, allowReplace),
  getPayoutByPeriod: (periodMonth: string) => repository.getPayoutByPeriod(periodMonth),
  deleteSalaryPayout: (id: string) => repository.deleteSalaryPayout(id),

  addDebt: (d: Parameters<typeof repository.addDebt>[0]) => repository.addDebt(d),
  updateDebt: (id: string, u: Parameters<typeof repository.updateDebt>[1]) => repository.updateDebt(id, u),
  archiveDebt: (id: string) => repository.archiveDebt(id),
  unarchiveDebt: (id: string) => repository.unarchiveDebt(id),
  deleteDebt: (id: string) => repository.deleteDebt(id),
  recordDebtTransaction: (t: Parameters<typeof repository.recordDebtTransaction>[0]) =>
    repository.recordDebtTransaction(t),
  deleteDebtRepayment: (id: string) => repository.deleteDebtRepayment(id),

  addAccountTransfer: (t: Parameters<typeof repository.addAccountTransfer>[0]) =>
    repository.addAccountTransfer(t),
  recordCreditCardRepayment: (t: Parameters<typeof repository.recordCreditCardRepayment>[0]) =>
    repository.recordCreditCardRepayment(t),
  deleteAccountTransfer: (id: string) => repository.deleteAccountTransfer(id),

  clearAllData: () => repository.clearAllData(),
  resetUserData: () => repository.resetUserData(),
  retryFetchData: () => repository.refreshUserData(),
  fetchDashboardPeriodData: (
    filter: Parameters<typeof repository.fetchDashboardPeriodData>[0],
    options?: Parameters<typeof repository.fetchDashboardPeriodData>[1]
  ) => repository.fetchDashboardPeriodData(filter, options),
  invalidateDashboardPeriodCache: () => repository.invalidateDashboardPeriodCache(),
  exportJSON: () => repository.exportJSON(),
  importJSON: (s: string) => repository.importJSON(s)
};

export function useXOSData() {
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsubscribe = repository.subscribe(() => {
      setTick(prev => prev + 1);
    });
    return unsubscribe;
  }, []);

  const settings = repository.getSettings();
  const goals = repository.getGoals();
  const expenses = repository.getExpenses();
  const incomes = repository.getIncomes();
  const attendance = repository.getAttendance();
  const savingsGoals = repository.getSavingsGoals();
  const savingsTransactions = repository.getSavingsTransactions();
  const salaryPayouts = repository.getSalaryPayouts();
  const debts = repository.getDebts();
  const debtRepayments = repository.getDebtRepayments();
  const accountTransfers = repository.getAccountTransfers();
  const backendStatus = repository.getBackendStatus();
  const fetchErrors = repository.getFetchErrors();
  const schemaDiagnostics = repository.getSchemaDiagnostics();
  const hydrationState = repository.getHydrationState();
  const offlineCacheState = repository.getOfflineCacheState();
  const dashboardPeriod = repository.getDashboardPeriodState();

  return useMemo(
    () => ({
      settings,
      goals,
      expenses,
      incomes,
      attendance,
      savingsGoals,
      savingsTransactions,
      salaryPayouts,
      debts,
      debtRepayments,
      accountTransfers,
      backendStatus,
      fetchErrors,
      schemaDiagnostics,
      hasHydrated: hydrationState.hasHydrated,
      isHydrating: hydrationState.isHydrating,
      offlineCacheState,
      dashboardPeriod,
      ...REPOSITORY_ACTIONS
    }),
    [
      settings,
      goals,
      expenses,
      incomes,
      attendance,
      savingsGoals,
      savingsTransactions,
      salaryPayouts,
      debts,
      debtRepayments,
      accountTransfers,
      backendStatus,
      fetchErrors,
      schemaDiagnostics,
      hydrationState.hasHydrated,
      hydrationState.isHydrating,
      offlineCacheState.lastSyncedAt,
      offlineCacheState.isServingOfflineCache,
      offlineCacheState.hasCachedCore,
      dashboardPeriod
    ]
  );
}
