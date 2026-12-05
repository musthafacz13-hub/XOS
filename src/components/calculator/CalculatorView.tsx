import React, { useMemo, useState } from 'react';
import { AlertCircle, RotateCcw } from 'lucide-react';
import {
  CALCULATOR_OPERATIONS,
  CalculatorOperation,
  calculateBinaryOperation,
  formatCalculatorNumber,
  parseCalculatorNumber
} from '../../utils/calculator';
import {
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SectionCard
} from '../ui';

export const CalculatorView: React.FC = () => {
  const [firstInput, setFirstInput] = useState<string>('');
  const [secondInput, setSecondInput] = useState<string>('');
  const [selectedOperation, setSelectedOperation] = useState<CalculatorOperation | null>(null);
  const [showEmptyError, setShowEmptyError] = useState<boolean>(false);

  const firstParsed = useMemo(() => parseCalculatorNumber(firstInput), [firstInput]);
  const secondParsed = useMemo(() => parseCalculatorNumber(secondInput), [secondInput]);

  const evaluation = useMemo(() => {
    if (!selectedOperation) {
      if (!firstParsed.ok && firstParsed.reason === 'invalid') {
        return {
          ok: false as const,
          code: 'invalid_left' as const,
          error: 'Enter a valid numeric value for the first number.'
        };
      }
      if (!secondParsed.ok && secondParsed.reason === 'invalid') {
        return {
          ok: false as const,
          code: 'invalid_right' as const,
          error: 'Enter a valid numeric value for the second number.'
        };
      }
      return null;
    }

    return calculateBinaryOperation(firstInput, secondInput, selectedOperation);
  }, [firstInput, secondInput, selectedOperation, firstParsed, secondParsed]);

  const handleOperationSelect = (operation: CalculatorOperation) => {
    setSelectedOperation(operation);
    const result = calculateBinaryOperation(firstInput, secondInput, operation);
    setShowEmptyError(!result.ok && result.code === 'empty');
  };

  const handleFirstChange = (value: string) => {
    setFirstInput(value);
    setShowEmptyError(false);
  };

  const handleSecondChange = (value: string) => {
    setSecondInput(value);
    setShowEmptyError(false);
  };

  const handleClear = () => {
    setFirstInput('');
    setSecondInput('');
    setSelectedOperation(null);
    setShowEmptyError(false);
  };

  const visibleError = useMemo(() => {
    if (!evaluation || evaluation.ok) return null;
    if (evaluation.code === 'empty' && !showEmptyError) return null;
    return evaluation.error;
  }, [evaluation, showEmptyError]);

  const hasAnyValue =
    firstInput.trim().length > 0 ||
    secondInput.trim().length > 0 ||
    selectedOperation !== null;

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        title="Calculator"
        description="Simple local arithmetic for addition, subtraction, multiplication, and division."
      />

      <div className="max-w-xl mx-auto">
        <SectionCard padding="lg" className="space-y-5">
          {/* Result Display */}
          <div
            aria-live="polite"
            className="rounded-xl bg-[#fbfbfd] border border-black/[0.06] px-4 py-4 sm:px-5 sm:py-5"
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-xs font-medium text-[#6e6e73]">Result</span>
              {evaluation?.ok && (
                <span className="text-xs font-mono tabular-nums text-[#86868b] truncate">
                  {formatCalculatorNumber(evaluation.left)} {evaluation.symbol}{' '}
                  {formatCalculatorNumber(evaluation.right)} =
                </span>
              )}
            </div>

            {evaluation?.ok ? (
              <div
                data-testid="calculator-result"
                className="text-[28px] sm:text-[34px] font-semibold font-mono tabular-nums tracking-[-0.03em] text-[#1d1d1f] break-all leading-tight"
              >
                {evaluation.formatted}
              </div>
            ) : (
              <div
                data-testid="calculator-result"
                className="text-[28px] sm:text-[34px] font-semibold font-mono tabular-nums tracking-[-0.03em] text-[#86868b] leading-tight"
              >
                —
              </div>
            )}

            {visibleError ? (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-1.5 text-xs font-medium text-[#c92a2a]"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{visibleError}</span>
              </div>
            ) : (
              !evaluation?.ok && (
                <p className="mt-2 text-xs text-[#86868b]">
                  Enter two numbers and choose an operation below.
                </p>
              )
            )}
          </div>

          {/* Numeric Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="calc-first-number" className={LABEL_CLASS}>
                First Number
              </label>
              <input
                id="calc-first-number"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="e.g. 10 or 12.5"
                value={firstInput}
                onChange={(e) => handleFirstChange(e.target.value)}
                aria-invalid={!firstParsed.ok && firstParsed.reason === 'invalid'}
                className={MONO_INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="calc-second-number" className={LABEL_CLASS}>
                Second Number
              </label>
              <input
                id="calc-second-number"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="e.g. 5 or 2.5"
                value={secondInput}
                onChange={(e) => handleSecondChange(e.target.value)}
                aria-invalid={!secondParsed.ok && secondParsed.reason === 'invalid'}
                className={MONO_INPUT_CLASS}
              />
            </div>
          </div>

          {/* Four Basic Operations */}
          <div>
            <span className={LABEL_CLASS}>Operation</span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {CALCULATOR_OPERATIONS.map((op) => {
                const isActive = selectedOperation === op.id;
                return (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => handleOperationSelect(op.id)}
                    aria-pressed={isActive}
                    aria-label={`${op.label} (${op.symbol})`}
                    className={`min-h-[48px] sm:min-h-[44px] px-3 py-2 rounded-xl border flex items-center justify-center gap-2 text-sm font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] active:scale-[0.985] ${
                      isActive
                        ? 'bg-[#0071e3] border-[#0071e3] text-white shadow-2xs'
                        : 'bg-white border-black/[0.12] text-[#1d1d1f] hover:bg-[#f5f5f7]'
                    }`}
                  >
                    <span className="text-lg leading-none font-semibold" aria-hidden="true">
                      {op.symbol}
                    </span>
                    <span className="text-xs">{op.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clear Action */}
          <div className="pt-1 flex justify-end border-t border-black/[0.06]">
            <button
              type="button"
              onClick={handleClear}
              disabled={!hasAnyValue}
              className={`${SECONDARY_BUTTON_CLASS} mt-3`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </SectionCard>
      </div>
    </div>
  );
};
