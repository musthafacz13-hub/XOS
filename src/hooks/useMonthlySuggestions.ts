import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '../context/AuthContext';
import { useConnectivity } from './useOnlineStatus';
import {
  monthlySuggestionsService,
  MonthlySuggestionsStoreSnapshot
} from '../services/monthlySuggestionsService';
import {
  buildMonthlySuggestionCycleItems,
  getUserLocalCalendarContext
} from '../utils/monthlySuggestions';
import type {
  ConfirmMonthlySuggestionsInput,
  MonthlyExpenseSuggestionInput
} from '../types/monthlySuggestions';

const subscribe = (cb: () => void) => monthlySuggestionsService.subscribe(cb);
const getSnapshot = (): MonthlySuggestionsStoreSnapshot => monthlySuggestionsService.getSnapshot();

export function useMonthlySuggestions(options?: {
  targetMonth?: string;
  timeZone?: string;
  utcOffsetMinutes?: number;
}) {
  const auth = useOptionalAuth();
  const user = auth?.user ?? null;
  const { isOffline } = useConnectivity();
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const calendar = useMemo(
    () =>
      getUserLocalCalendarContext(new Date(), {
        timeZone: options?.timeZone,
        utcOffsetMinutes: options?.utcOffsetMinutes
      }),
    [options?.timeZone, options?.utcOffsetMinutes]
  );

  const activeTargetMonth = options?.targetMonth || calendar.targetMonth;

  useEffect(() => {
    void monthlySuggestionsService.loadUserData(false).catch(() => {
      // Errors stored safely in snapshot.error
    });
  }, [user?.id, isOffline]);

  const cycleItems = useMemo(
    () =>
      buildMonthlySuggestionCycleItems(
        snapshot.suggestions,
        snapshot.logs,
        activeTargetMonth
      ),
    [snapshot.suggestions, snapshot.logs, activeTargetMonth]
  );

  const currentPromptState = useMemo(
    () => snapshot.promptStates.find(p => p.targetMonth === activeTargetMonth) || null,
    [snapshot.promptStates, activeTargetMonth]
  );

  const activeCount = useMemo(
    () => snapshot.suggestions.filter(s => s.isActive).length,
    [snapshot.suggestions]
  );

  const pendingItems = useMemo(
    () => cycleItems.filter(item => !item.isAddedForMonth),
    [cycleItems]
  );

  const addedItems = useMemo(
    () => cycleItems.filter(item => item.isAddedForMonth),
    [cycleItems]
  );

  const reload = useCallback((forceRefresh = true) => {
    return monthlySuggestionsService.loadUserData(forceRefresh);
  }, []);

  const initializeDefaults = useCallback(() => {
    return monthlySuggestionsService.initializeDefaultSuggestions();
  }, []);

  const createSuggestion = useCallback((input: MonthlyExpenseSuggestionInput) => {
    return monthlySuggestionsService.createSuggestion(input);
  }, []);

  const updateSuggestion = useCallback((id: string, input: MonthlyExpenseSuggestionInput) => {
    return monthlySuggestionsService.updateSuggestion(id, input);
  }, []);

  const toggleSuggestionActive = useCallback((id: string, isActive: boolean) => {
    return monthlySuggestionsService.toggleSuggestionActive(id, isActive);
  }, []);

  const deleteSuggestion = useCallback((id: string) => {
    return monthlySuggestionsService.deleteSuggestion(id);
  }, []);

  const dismissPrompt = useCallback(
    (targetMonth: string = activeTargetMonth) => {
      return monthlySuggestionsService.dismissMonthlyPrompt(targetMonth);
    },
    [activeTargetMonth]
  );

  const confirmSelected = useCallback(
    (input: Omit<ConfirmMonthlySuggestionsInput, 'targetMonth'> & { targetMonth?: string }) => {
      return monthlySuggestionsService.confirmSelectedSuggestions({
        ...input,
        targetMonth: input.targetMonth || activeTargetMonth,
        todayDate: input.todayDate || calendar.todayDate
      });
    },
    [activeTargetMonth, calendar.todayDate]
  );

  return {
    ...snapshot,
    calendar,
    targetMonth: activeTargetMonth,
    cycleItems,
    pendingItems,
    addedItems,
    activeCount,
    currentPromptState,
    reload,
    initializeDefaults,
    createSuggestion,
    updateSuggestion,
    toggleSuggestionActive,
    deleteSuggestion,
    dismissPrompt,
    confirmSelected
  };
}
