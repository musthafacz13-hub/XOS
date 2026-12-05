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
  'rounded-full flex items-center justify-center font-normal transition-colors duration-100 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black';

const NUMBER_KEY_CLASS = `${BASE_KEY_CLASS} aspect-square w-full bg-[#333333] text-[#FFFFFF] hover:bg-[#424242] active:bg-[#737373] text-[26px] sm:text-[30px]`;

const ZERO_KEY_CLASS = `${BASE_KEY_CLASS} col-span-2 w-full h-full bg-[#333333] text-[#FFFFFF] hover:bg-[#424242] active:bg-[#737373] text-[26px] sm:text-[30px] justify-start`;

const UTILITY_KEY_CLASS = `${BASE_KEY_CLASS} aspect-square w-full bg-[#A5A5A5] text-[#000000] font-medium hover:bg-[#B8B8B8] active:bg-[#D9D9D9] text-[20px] sm:text-[23px]`;

function getOperatorKeyClass(isArmed: boolean): string {
  if (isArmed) {
    return `${BASE_KEY_CLASS} aspect-square w-full bg-[#FFFFFF] text-[#FF9F0A] active:bg-[#E5E5EA] text-[28px] sm:text-[32px]`;
  }
  return `${BASE_KEY_CLASS} aspect-square w-full bg-[#FF9F0A] text-[#FFFFFF] hover:bg-[#FFB03B] active:bg-[#FBC78D] text-[28px] sm:text-[32px]`;
}

function getDisplaySizeClass(displayText: string): string {
  const len = displayText.length;
  if (len <= 6) {
    return 'text-[56px] sm:text-[68px]';
  }
  if (len <= 9) {
    return 'text-[44px] sm:text-[54px]';
  }
  if (len <= 12) {
    return 'text-[34px] sm:text-[42px]';
  }
  return 'text-[26px] sm:text-[32px]';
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
    <div className="w-full flex flex-col items-center justify-center sm:py-2">
      <section
        aria-label="Calculator"
        className="w-full max-w-[390px] bg-[#000000] text-[#FFFFFF] rounded-[28px] sm:rounded-[36px] px-3.5 sm:px-5 pt-10 sm:pt-14 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] sm:pb-6 overflow-hidden"
      >
        {/* Display Area */}
        <div
          aria-live="polite"
          className="px-1.5 sm:px-2 pb-4 sm:pb-5 min-h-[116px] sm:min-h-[136px] flex flex-col justify-end text-right"
        >
          <div
            data-testid="calculator-expression"
            className="min-h-[22px] text-[15px] sm:text-[17px] font-normal text-white/55 tracking-tight tabular-nums truncate mb-1"
          >
            {state.expression}
          </div>

          <div
            data-testid="calculator-display"
            className={`${displaySizeClass} font-light text-[#FFFFFF] tracking-[-0.03em] leading-[1.06] tabular-nums whitespace-nowrap overflow-hidden select-text`}
          >
            {displayText}
          </div>

          {state.hasError && state.errorMessage && (
            <div
              role="alert"
              className="mt-1.5 text-[12px] font-normal text-[#FF9F0A] truncate"
            >
              {state.errorMessage}
            </div>
          )}
        </div>

        {/* 4-Column Apple-Style Circular Keypad */}
        <div className="grid grid-cols-4 gap-2.5 sm:gap-3.5">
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

          {/* Row 5: 0 (wide pill) / . / = */}
          <button
            type="button"
            onClick={() => handleDigit('0')}
            aria-label="0"
            className={ZERO_KEY_CLASS}
          >
            <span className="w-[calc(50%-5px)] sm:w-[calc(50%-7px)] flex items-center justify-center">
              0
            </span>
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
            className={getOperatorKeyClass(false)}
          >
            =
          </button>
        </div>
      </section>
    </div>
  );
};
