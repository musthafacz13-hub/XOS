/**
 * Pure, isolated local arithmetic & state-machine engine for the OVELIS Calculator module.
 * Supports: +, −, ×, ÷, %, +/−, decimal input, operator replacement, repeated '=',
 * floating-point noise elimination, division-by-zero handling, and large-number formatting.
 * Uses deterministic arithmetic with zero dynamic code execution or external dependencies.
 */

export type CalculatorOperation = 'add' | 'subtract' | 'multiply' | 'divide';

export interface CalculatorOperationMeta {
  id: CalculatorOperation;
  label: string;
  symbol: '+' | '−' | '×' | '÷';
}

export const CALCULATOR_OPERATIONS: readonly CalculatorOperationMeta[] = [
  { id: 'add', label: 'Add', symbol: '+' },
  { id: 'subtract', label: 'Subtract', symbol: '−' },
  { id: 'multiply', label: 'Multiply', symbol: '×' },
  { id: 'divide', label: 'Divide', symbol: '÷' }
] as const;

export type CalculatorEvaluation =
  | {
      ok: true;
      operation: CalculatorOperation;
      symbol: '+' | '−' | '×' | '÷';
      left: number;
      right: number;
      value: number;
      formatted: string;
    }
  | {
      ok: false;
      code: 'empty' | 'invalid_left' | 'invalid_right' | 'divide_by_zero' | 'out_of_range';
      error: string;
    };

export type ParsedNumberResult =
  | { ok: true; value: number; decimalPlaces: number }
  | { ok: false; reason: 'empty' | 'invalid' };

const STRICT_DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const MAX_PRECISION_DIGITS = 12;
const MAX_INPUT_DIGITS = 12;

export function getSymbolForOperation(operation: CalculatorOperation): '+' | '−' | '×' | '÷' {
  switch (operation) {
    case 'add':
      return '+';
    case 'subtract':
      return '−';
    case 'multiply':
      return '×';
    case 'divide':
      return '÷';
  }
}

export function parseCalculatorNumber(raw: string): ParsedNumberResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }

  if (!STRICT_DECIMAL_PATTERN.test(trimmed)) {
    // Allow scientific notation values produced internally after large results
    if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(trimmed)) {
      const expNum = Number(trimmed);
      if (Number.isFinite(expNum)) {
        return {
          ok: true,
          value: Object.is(expNum, -0) ? 0 : expNum,
          decimalPlaces: 0
        };
      }
    }
    return { ok: false, reason: 'invalid' };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { ok: false, reason: 'invalid' };
  }

  const dotIndex = trimmed.indexOf('.');
  const decimalPlaces = dotIndex === -1 ? 0 : trimmed.length - dotIndex - 1;

  return {
    ok: true,
    value: Object.is(parsed, -0) ? 0 : parsed,
    decimalPlaces
  };
}

/**
 * Eliminates common IEEE-754 floating-point artifacts (e.g., 0.1 + 0.2 -> 0.3)
 * and prevents displaying -0.
 */
export function normalizeCalculatorNumber(value: number): number {
  if (!Number.isFinite(value)) return value;
  const zeroNormalized = Object.is(value, -0) || value === 0 ? 0 : value;
  if (zeroNormalized === 0 || Number.isInteger(zeroNormalized)) {
    return zeroNormalized;
  }

  const rounded = Number(zeroNormalized.toPrecision(MAX_PRECISION_DIGITS));
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

export function formatCalculatorNumber(value: number): string {
  const normalized = normalizeCalculatorNumber(value);
  if (!Number.isFinite(normalized)) {
    return 'Error';
  }
  if (normalized === 0) {
    return '0';
  }

  const abs = Math.abs(normalized);
  if (abs >= 1e-9 && abs < 1e12) {
    const rawStr = normalized.toString();
    if (!/[eE]/.test(rawStr)) {
      return rawStr;
    }
    const fixed = normalized.toFixed(MAX_PRECISION_DIGITS);
    return fixed.replace(/\.?0+$/, '');
  }

  // Compact scientific display for very large or tiny values
  const expStr = normalized.toExponential(6);
  return expStr.replace(/\.?0+(e[+-]\d+)$/i, '$1');
}

/**
 * Formats an active raw calculator input string with grouping commas on the integer part
 * while preserving trailing decimals (e.g. "1234." -> "1,234.", "-0" -> "-0").
 */
export function formatDisplayInput(raw: string): string {
  if (!raw) return '0';
  if (raw === 'Error') return 'Error';
  if (/[eE]/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? formatCalculatorNumber(n) : 'Error';
  }

  const isNegative = raw.startsWith('-');
  const unsigned = isNegative ? raw.slice(1) : raw;
  const dotIdx = unsigned.indexOf('.');
  const intPart = dotIdx === -1 ? unsigned : unsigned.slice(0, dotIdx);
  const fracPart = dotIdx === -1 ? '' : unsigned.slice(dotIdx);

  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${isNegative ? '-' : ''}${groupedInt || '0'}${fracPart}`;
}

export function calculateBinaryOperation(
  leftInput: string,
  rightInput: string,
  operation: CalculatorOperation
): CalculatorEvaluation {
  const leftParsed = parseCalculatorNumber(leftInput);
  const rightParsed = parseCalculatorNumber(rightInput);

  if (!leftParsed.ok && leftParsed.reason === 'invalid') {
    return {
      ok: false,
      code: 'invalid_left',
      error: 'Enter a valid numeric value for the first number.'
    };
  }

  if (!rightParsed.ok && rightParsed.reason === 'invalid') {
    return {
      ok: false,
      code: 'invalid_right',
      error: 'Enter a valid numeric value for the second number.'
    };
  }

  if (!leftParsed.ok || !rightParsed.ok) {
    return {
      ok: false,
      code: 'empty',
      error: 'Please enter both numbers to calculate.'
    };
  }

  const left = leftParsed.value;
  const right = rightParsed.value;
  const symbol = getSymbolForOperation(operation);

  if (operation === 'divide' && right === 0) {
    return {
      ok: false,
      code: 'divide_by_zero',
      error: 'Cannot divide by zero'
    };
  }

  let rawResult: number;

  const maxDecimals = Math.max(leftParsed.decimalPlaces, rightParsed.decimalPlaces);
  const canScaleCleanly = maxDecimals > 0 && maxDecimals <= 8;

  if (operation === 'add') {
    if (canScaleCleanly) {
      const factor = 10 ** maxDecimals;
      const intLeft = Math.round(left * factor);
      const intRight = Math.round(right * factor);
      if (
        Number.isSafeInteger(intLeft) &&
        Number.isSafeInteger(intRight) &&
        Number.isSafeInteger(intLeft + intRight)
      ) {
        rawResult = (intLeft + intRight) / factor;
      } else {
        rawResult = left + right;
      }
    } else {
      rawResult = left + right;
    }
  } else if (operation === 'subtract') {
    if (canScaleCleanly) {
      const factor = 10 ** maxDecimals;
      const intLeft = Math.round(left * factor);
      const intRight = Math.round(right * factor);
      if (
        Number.isSafeInteger(intLeft) &&
        Number.isSafeInteger(intRight) &&
        Number.isSafeInteger(intLeft - intRight)
      ) {
        rawResult = (intLeft - intRight) / factor;
      } else {
        rawResult = left - right;
      }
    } else {
      rawResult = left - right;
    }
  } else if (operation === 'multiply') {
    const combinedDecimals = leftParsed.decimalPlaces + rightParsed.decimalPlaces;
    if (combinedDecimals > 0 && combinedDecimals <= 10) {
      const factorA = 10 ** leftParsed.decimalPlaces;
      const factorB = 10 ** rightParsed.decimalPlaces;
      const intLeft = Math.round(left * factorA);
      const intRight = Math.round(right * factorB);
      if (
        Number.isSafeInteger(intLeft) &&
        Number.isSafeInteger(intRight) &&
        Number.isSafeInteger(intLeft * intRight)
      ) {
        rawResult = (intLeft * intRight) / (factorA * factorB);
      } else {
        rawResult = left * right;
      }
    } else {
      rawResult = left * right;
    }
  } else {
    rawResult = left / right;
  }

  if (!Number.isFinite(rawResult)) {
    return {
      ok: false,
      code: 'out_of_range',
      error: 'Result is out of range'
    };
  }

  const normalized = normalizeCalculatorNumber(rawResult);
  return {
    ok: true,
    operation,
    symbol,
    left,
    right,
    value: normalized,
    formatted: formatCalculatorNumber(normalized)
  };
}

// ============================================================================
// Apple-Style Keypad State Machine
// ============================================================================

export interface CalculatorState {
  currentInput: string;
  storedValue: number | null;
  pendingOperator: CalculatorOperation | null;
  lastOperator: CalculatorOperation | null;
  lastOperand: number | null;
  expression: string;
  shouldResetInput: boolean;
  hasError: boolean;
  errorMessage: string | null;
}

export function createInitialCalculatorState(): CalculatorState {
  return {
    currentInput: '0',
    storedValue: null,
    pendingOperator: null,
    lastOperator: null,
    lastOperand: null,
    expression: '',
    shouldResetInput: false,
    hasError: false,
    errorMessage: null
  };
}

function countInputDigits(raw: string): number {
  return raw.replace(/[^0-9]/g, '').length;
}

export function clearCalculator(): CalculatorState {
  return createInitialCalculatorState();
}

export function shouldShowEntryClear(state: CalculatorState): boolean {
  if (state.hasError) return false;
  if (state.pendingOperator !== null && !state.shouldResetInput && state.currentInput !== '0') {
    return true;
  }
  return false;
}

export function clearActiveOrAll(state: CalculatorState): CalculatorState {
  if (shouldShowEntryClear(state)) {
    return {
      ...state,
      currentInput: '0',
      shouldResetInput: false,
      hasError: false,
      errorMessage: null
    };
  }
  return createInitialCalculatorState();
}

export function inputDigit(state: CalculatorState, digit: string): CalculatorState {
  if (!/^[0-9]$/.test(digit)) return state;

  if (state.hasError) {
    return {
      ...createInitialCalculatorState(),
      currentInput: digit
    };
  }

  if (state.shouldResetInput) {
    const startingFresh = state.pendingOperator === null;
    return {
      ...state,
      currentInput: digit,
      storedValue: startingFresh ? null : state.storedValue,
      lastOperator: startingFresh ? null : state.lastOperator,
      lastOperand: startingFresh ? null : state.lastOperand,
      expression: startingFresh ? '' : state.expression,
      shouldResetInput: false
    };
  }

  if (state.currentInput === '0') {
    return { ...state, currentInput: digit };
  }
  if (state.currentInput === '-0') {
    return { ...state, currentInput: `-${digit}` };
  }

  if (countInputDigits(state.currentInput) >= MAX_INPUT_DIGITS) {
    return state;
  }

  return {
    ...state,
    currentInput: `${state.currentInput}${digit}`
  };
}

export function inputDecimal(state: CalculatorState): CalculatorState {
  if (state.hasError) {
    return {
      ...createInitialCalculatorState(),
      currentInput: '0.'
    };
  }

  if (state.shouldResetInput) {
    const startingFresh = state.pendingOperator === null;
    return {
      ...state,
      currentInput: '0.',
      storedValue: startingFresh ? null : state.storedValue,
      lastOperator: startingFresh ? null : state.lastOperator,
      lastOperand: startingFresh ? null : state.lastOperand,
      expression: startingFresh ? '' : state.expression,
      shouldResetInput: false
    };
  }

  if (state.currentInput.includes('.')) {
    return state;
  }

  return {
    ...state,
    currentInput: `${state.currentInput}.`
  };
}

export function toggleSign(state: CalculatorState): CalculatorState {
  if (state.hasError) return state;

  if (state.currentInput === '0') {
    return {
      ...state,
      currentInput: '-0',
      shouldResetInput: false
    };
  }
  if (state.currentInput === '-0') {
    return {
      ...state,
      currentInput: '0',
      shouldResetInput: false
    };
  }

  const nextInput = state.currentInput.startsWith('-')
    ? state.currentInput.slice(1)
    : `-${state.currentInput}`;

  const parsed = parseCalculatorNumber(nextInput);
  const nextStored =
    state.shouldResetInput && state.pendingOperator === null && parsed.ok
      ? parsed.value
      : state.storedValue;

  return {
    ...state,
    currentInput: nextInput,
    storedValue: nextStored
  };
}

export function applyPercent(state: CalculatorState): CalculatorState {
  if (state.hasError) return state;

  const parsed = parseCalculatorNumber(state.currentInput);
  if (!parsed.ok) return state;

  // Classic iOS percentage behavior:
  // For "A + B %" or "A − B %", B% represents A * (B / 100).
  if (
    state.storedValue !== null &&
    (state.pendingOperator === 'add' || state.pendingOperator === 'subtract')
  ) {
    const ratio = calculateBinaryOperation(state.currentInput, '100', 'divide');
    if (!ratio.ok) return state;
    const scaled = calculateBinaryOperation(String(state.storedValue), ratio.formatted, 'multiply');
    if (!scaled.ok) {
      return {
        ...createInitialCalculatorState(),
        currentInput: 'Error',
        hasError: true,
        errorMessage: scaled.error
      };
    }
    return {
      ...state,
      currentInput: scaled.formatted,
      shouldResetInput: false
    };
  }

  const div100 = calculateBinaryOperation(state.currentInput, '100', 'divide');
  if (!div100.ok) {
    return {
      ...createInitialCalculatorState(),
      currentInput: 'Error',
      hasError: true,
      errorMessage: div100.error
    };
  }

  return {
    ...state,
    currentInput: div100.formatted,
    storedValue: state.pendingOperator === null ? div100.value : state.storedValue,
    shouldResetInput: state.pendingOperator === null
  };
}

export function chooseOperator(
  state: CalculatorState,
  operator: CalculatorOperation
): CalculatorState {
  if (state.hasError) return state;

  const symbol = getSymbolForOperation(operator);

  // Operator replacement: user switched operator before typing the second operand
  if (state.shouldResetInput && state.pendingOperator !== null && state.storedValue !== null) {
    return {
      ...state,
      pendingOperator: operator,
      expression: `${formatDisplayInput(formatCalculatorNumber(state.storedValue))} ${symbol}`
    };
  }

  const parsed = parseCalculatorNumber(state.currentInput);
  if (!parsed.ok) return state;

  // Chain calculation (e.g., 10 + 5 × -> evaluates 15 first)
  if (state.storedValue !== null && state.pendingOperator !== null && !state.shouldResetInput) {
    const evaluated = calculateBinaryOperation(
      formatCalculatorNumber(state.storedValue),
      state.currentInput,
      state.pendingOperator
    );
    if (!evaluated.ok) {
      return {
        ...createInitialCalculatorState(),
        currentInput: 'Error',
        hasError: true,
        errorMessage: evaluated.error,
        expression: `${formatDisplayInput(formatCalculatorNumber(state.storedValue))} ${getSymbolForOperation(state.pendingOperator)} ${formatDisplayInput(state.currentInput)}`
      };
    }

    return {
      ...state,
      currentInput: evaluated.formatted,
      storedValue: evaluated.value,
      pendingOperator: operator,
      lastOperator: null,
      lastOperand: null,
      expression: `${formatDisplayInput(evaluated.formatted)} ${symbol}`,
      shouldResetInput: true
    };
  }

  const normalizedInput = formatCalculatorNumber(parsed.value);
  return {
    ...state,
    currentInput: normalizedInput,
    storedValue: parsed.value,
    pendingOperator: operator,
    lastOperator: null,
    lastOperand: null,
    expression: `${formatDisplayInput(normalizedInput)} ${symbol}`,
    shouldResetInput: true
  };
}

export function evaluateEquals(state: CalculatorState): CalculatorState {
  if (state.hasError) return state;

  const parsedCurrent = parseCalculatorNumber(state.currentInput);
  if (!parsedCurrent.ok) return state;

  // Case 1: Active pending calculation
  if (state.storedValue !== null && state.pendingOperator !== null) {
    const symbol = getSymbolForOperation(state.pendingOperator);
    const leftFormatted = formatCalculatorNumber(state.storedValue);
    const rightFormatted = formatCalculatorNumber(parsedCurrent.value);
    const evaluated = calculateBinaryOperation(leftFormatted, rightFormatted, state.pendingOperator);

    if (!evaluated.ok) {
      return {
        ...createInitialCalculatorState(),
        currentInput: 'Error',
        hasError: true,
        errorMessage: evaluated.error,
        expression: `${formatDisplayInput(leftFormatted)} ${symbol} ${formatDisplayInput(rightFormatted)} =`
      };
    }

    return {
      ...state,
      currentInput: evaluated.formatted,
      storedValue: evaluated.value,
      pendingOperator: null,
      lastOperator: state.pendingOperator,
      lastOperand: parsedCurrent.value,
      expression: `${formatDisplayInput(leftFormatted)} ${symbol} ${formatDisplayInput(rightFormatted)} =`,
      shouldResetInput: true,
      hasError: false,
      errorMessage: null
    };
  }

  // Case 2: Repeated '=' repeats the last operation with the previous right operand
  if (state.lastOperator !== null && state.lastOperand !== null) {
    const symbol = getSymbolForOperation(state.lastOperator);
    const leftFormatted = formatCalculatorNumber(parsedCurrent.value);
    const rightFormatted = formatCalculatorNumber(state.lastOperand);
    const evaluated = calculateBinaryOperation(leftFormatted, rightFormatted, state.lastOperator);

    if (!evaluated.ok) {
      return {
        ...createInitialCalculatorState(),
        currentInput: 'Error',
        hasError: true,
        errorMessage: evaluated.error,
        expression: `${formatDisplayInput(leftFormatted)} ${symbol} ${formatDisplayInput(rightFormatted)} =`
      };
    }

    return {
      ...state,
      currentInput: evaluated.formatted,
      storedValue: evaluated.value,
      pendingOperator: null,
      expression: `${formatDisplayInput(leftFormatted)} ${symbol} ${formatDisplayInput(rightFormatted)} =`,
      shouldResetInput: true,
      hasError: false,
      errorMessage: null
    };
  }

  // Case 3: Single value normalization on '='
  const normalized = formatCalculatorNumber(parsedCurrent.value);
  return {
    ...state,
    currentInput: normalized,
    storedValue: parsedCurrent.value,
    shouldResetInput: true
  };
}

export function backspaceDigit(state: CalculatorState): CalculatorState {
  if (state.hasError) {
    return createInitialCalculatorState();
  }
  if (state.shouldResetInput) {
    return state;
  }

  if (state.currentInput.length <= 1 || (state.currentInput.startsWith('-') && state.currentInput.length === 2)) {
    return { ...state, currentInput: '0' };
  }

  const sliced = state.currentInput.slice(0, -1);
  return {
    ...state,
    currentInput: sliced === '-' ? '0' : sliced
  };
}
