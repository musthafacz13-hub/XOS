import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalculatorOperation,
  CalculatorState,
  applyPercent,
  backspaceDigit,
  chooseOperator,
  clearActiveOrAll,
  clearCalculator,
  createInitialCalculatorState,
  evaluateEquals,
  formatDisplayInput,
  inputDecimal,
  inputDigit,
  shouldShowEntryClear,
  toggleSign
} from '../../utils/calculator';

const BASE_KEY_CLASS =
  'rounded-2xl flex items-center justify-center font-medium transition-colors duration-100 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]';

const NUMBER_KEY_CLASS = `${BASE_KEY_CLASS} bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#ebebf0] active:bg-[#e0e0e5] text-lg sm:text-xl py-3.5 sm:py-4`;

const ZERO_KEY_CLASS = `${BASE_KEY_CLASS} col-span-2 bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#ebebf0] active:bg-[#e0e0e5] text-lg sm:text-xl py-3.5 sm:py-4 justify-start pl-6`;

const UTILITY_KEY_CLASS = `${BASE_KEY_CLASS} bg-[#fbfbfd] border border-black/[0.06] text-[#6e6e73] hover:bg-[#f5f5f7] active:bg-[#ebebf0] text-sm sm:text-base py-3.5 sm:py-4`;

function getOperatorKeyClass(isArmed: boolean): string {
  if (isArmed) {
    return `${BASE_KEY_CLASS} bg-[#0071e3] text-white hover:bg-[#0077ed] active:bg-[#0062c2] text-lg sm:text-xl py-3.5 sm:py-4 font-semibold`;
  }
  return `${BASE_KEY_CLASS} bg-[#e8f2ff] text-[#0071e3] hover:bg-[#dcebff] active:bg-[#cce3ff] text-lg sm:text-xl py-3.5 sm:py-4 font-semibold`;
}

function getDisplaySizeClass(displayText: string): string {
  const len = displayText.length;
  if (len <= 6) {
    return 'text-[40px] sm:text-[48px]';
  }
  if (len <= 9) {
    return 'text-[32px] sm:text-[38px]';
  }
  if (len <= 12) {
    return 'text-[26px] sm:text-[32px]';
  }
  return 'text-[22px] sm:text-[26px]';
}

export const CalculatorView: React.FC = () => {
  const [state, setState] = useState<CalculatorState>(() => createInitialCalculatorState());

  const handleDigit = useCallback((digit: string) => {
    setState(prev => inputDigit(prev, digit));
  }, []);

  const handleDecimal = useCallback(() => {
    setState(prev => inputDecimal(prev));
  }, []);

  const handleClear = useCallback(() => {
    setState(prev => clearActiveOrAll(prev));
  }, []);

  const handleAllClear = useCallback(() => {
    setState(() => clearCalculator());
  }, []);

  const handleToggleSign = useCallback(() => {
    setState(prev => toggleSign(prev));
  }, []);

  const handlePercent = useCallback(() => {
    setState(prev => applyPercent(prev));
  }, []);

  const handleOperator = useCallback((op: CalculatorOperation) => {
    setState(prev => chooseOperator(prev, op));
  }, []);

  const handleEquals = useCallback(() => {
    setState(prev => evaluateEquals(prev));
  }, []);

  const handleBackspace = useCallback(() => {
    setState(prev => backspaceDigit(prev));
  }, []);

  // Desktop keyboard shortcuts (non-intrusive on mobile)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const { key } = event;
      if (/^[0-9]$/.test(key)) {
        event.preventDefault();
        handleDigit(key);
        return;
      }
      if (key === '.') {
        event.preventDefault();
        handleDecimal();
        return;
      }
      if (key === '+') {
        event.preventDefault();
        handleOperator('add');
        return;
      }
      if (key === '-') {
        event.preventDefault();
        handleOperator('subtract');
        return;
      }
      if (key === '*') {
        event.preventDefault();
        handleOperator('multiply');
        return;
      }
      if (key === '/') {
        event.preventDefault();
        handleOperator('divide');
        return;
      }
      if (key === '%') {
        event.preventDefault();
        handlePercent();
        return;
      }
      if (key === 'Enter' || key === '=') {
        event.preventDefault();
        handleEquals();
        return;
      }
      if (key === 'Escape') {
        event.preventDefault();
        handleAllClear();
        return;
      }
      if (key === 'Backspace') {
        event.preventDefault();
        handleBackspace();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleDigit,
    handleDecimal,
    handleOperator,
    handlePercent,
    handleEquals,
    handleAllClear,
    handleBackspace
  ]);

  const showClearEntry = shouldShowEntryClear(state);
  const displayText = useMemo(() => formatDisplayInput(state.currentInput), [state.currentInput]);
  const displaySizeClass = getDisplaySizeClass(displayText);

  const isArmed = (op: CalculatorOperation) =>
    !state.hasError && state.pendingOperator === op && state.shouldResetInput;

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 flex flex-col items-center justify-center">
      <div className="mb-6 text-center max-w-md">
        <h1 className="text-2xl sm:text-3xl font-semibold text-[#1d1d1f] tracking-tight">Calculator</h1>
        <p className="text-sm text-[#6e6e73] mt-1">Clean, native OVELIS financial calculation utility</p>
      </div>

      <section
        aria-label="Calculator"
        className="w-full max-w-[380px] bg-white text-[#1d1d1f] rounded-3xl border border-black/[0.08] p-5 sm:p-6 shadow-sm overflow-hidden"
      >
        {/* Display Area */}
        <div
          aria-live="polite"
          className="bg-[#fbfbfd] border border-black/[0.06] rounded-2xl px-4 py-3.5 min-h-[104px] sm:min-h-[116px] flex flex-col justify-end text-right mb-4"
        >
          <div
            data-testid="calculator-expression"
            className="min-h-[20px] text-xs sm:text-sm font-medium text-[#6e6e73] tracking-tight tabular-nums truncate mb-1"
          >
            {state.expression}
          </div>

          <div
            data-testid="calculator-display"
            className={`${displaySizeClass} font-semibold text-[#1d1d1f] tracking-[-0.02em] leading-[1.1] tabular-nums whitespace-nowrap overflow-hidden select-text`}
          >
            {displayText}
          </div>

          {state.hasError && state.errorMessage && (
            <div
              role="alert"
              className="mt-1.5 text-xs font-medium text-[#c92a2a] truncate"
            >
              {state.errorMessage}
            </div>
          )}
        </div>

        {/* 4-Column OVELIS Brand-Aligned Keypad */}
        <div className="grid grid-cols-4 gap-2.5 sm:gap-3">
          {/* Row 1: AC / +/− / % / ÷ */}
          <button
            type="button"
            onClick={handleClear}
            aria-label={showClearEntry ? 'Clear current entry' : 'All clear'}
            className={UTILITY_KEY_CLASS}
          >
            {showClearEntry ? 'C' : 'AC'}
          </button>

          <button
            type="button"
            onClick={handleToggleSign}
            aria-label="Toggle positive or negative sign"
            className={UTILITY_KEY_CLASS}
          >
            +/−
          </button>

          <button
            type="button"
            onClick={handlePercent}
            aria-label="Percentage"
            className={UTILITY_KEY_CLASS}
          >
            %
          </button>

          <button
            type="button"
            onClick={() => handleOperator('divide')}
            aria-label="Divide"
            aria-pressed={isArmed('divide')}
            className={getOperatorKeyClass(isArmed('divide'))}
          >
            ÷
          </button>

          {/* Row 2: 7 / 8 / 9 / × */}
          <button
            type="button"
            onClick={() => handleDigit('7')}
            aria-label="7"
            className={NUMBER_KEY_CLASS}
          >
            7
          </button>
          <button
            type="button"
            onClick={() => handleDigit('8')}
            aria-label="8"
            className={NUMBER_KEY_CLASS}
          >
            8
          </button>
          <button
            type="button"
            onClick={() => handleDigit('9')}
            aria-label="9"
            className={NUMBER_KEY_CLASS}
          >
            9
          </button>
          <button
            type="button"
            onClick={() => handleOperator('multiply')}
            aria-label="Multiply"
            aria-pressed={isArmed('multiply')}
            className={getOperatorKeyClass(isArmed('multiply'))}
          >
            ×
          </button>

          {/* Row 3: 4 / 5 / 6 / − */}
          <button
            type="button"
            onClick={() => handleDigit('4')}
            aria-label="4"
            className={NUMBER_KEY_CLASS}
          >
            4
          </button>
          <button
            type="button"
            onClick={() => handleDigit('5')}
            aria-label="5"
            className={NUMBER_KEY_CLASS}
          >
            5
          </button>
          <button
            type="button"
            onClick={() => handleDigit('6')}
            aria-label="6"
            className={NUMBER_KEY_CLASS}
          >
            6
          </button>
          <button
            type="button"
            onClick={() => handleOperator('subtract')}
            aria-label="Subtract"
            aria-pressed={isArmed('subtract')}
            className={getOperatorKeyClass(isArmed('subtract'))}
          >
            −
          </button>

          {/* Row 4: 1 / 2 / 3 / + */}
          <button
            type="button"
            onClick={() => handleDigit('1')}
            aria-label="1"
            className={NUMBER_KEY_CLASS}
          >
            1
          </button>
          <button
            type="button"
            onClick={() => handleDigit('2')}
            aria-label="2"
            className={NUMBER_KEY_CLASS}
          >
            2
          </button>
          <button
            type="button"
            onClick={() => handleDigit('3')}
            aria-label="3"
            className={NUMBER_KEY_CLASS}
          >
            3
          </button>
          <button
            type="button"
            onClick={() => handleOperator('add')}
            aria-label="Add"
            aria-pressed={isArmed('add')}
            className={getOperatorKeyClass(isArmed('add'))}
          >
            +
          </button>

          {/* Row 5: 0 (span 2) / . / = */}
          <button
            type="button"
            onClick={() => handleDigit('0')}
            aria-label="0"
            className={ZERO_KEY_CLASS}
          >
            0
          </button>
          <button
            type="button"
            onClick={handleDecimal}
            aria-label="Decimal point"
            className={NUMBER_KEY_CLASS}
          >
            .
          </button>
          <button
            type="button"
            onClick={handleEquals}
            aria-label="Equals"
            className={`${BASE_KEY_CLASS} bg-[#0071e3] text-white hover:bg-[#0077ed] active:bg-[#0062c2] text-xl sm:text-2xl py-3.5 sm:py-4 font-semibold`}
          >
            =
          </button>
        </div>
      </section>
    </div>
  );
};
