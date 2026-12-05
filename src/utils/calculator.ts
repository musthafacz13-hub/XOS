/**
 * Pure, isolated local arithmetic utility for the OVELIS Calculator module.
 * Supports strictly: addition (+), subtraction (−), multiplication (×), division (÷).
 * Uses strict regex parsing and deterministic integer/decimal arithmetic with zero dynamic code execution.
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

export function parseCalculatorNumber(raw: string): ParsedNumberResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }

  if (!STRICT_DECIMAL_PATTERN.test(trimmed)) {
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
  if (abs >= 1e-9 && abs < 1e15) {
    // Format without scientific notation or trailing fractional zeros
    const rawStr = normalized.toString();
    if (!/[eE]/.test(rawStr)) {
      return rawStr;
    }
    const fixed = normalized.toFixed(MAX_PRECISION_DIGITS);
    return fixed.replace(/\.?0+$/, '');
  }

  return normalized.toString();
}

function getSymbolForOperation(operation: CalculatorOperation): '+' | '−' | '×' | '÷' {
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
      error: 'Cannot divide by zero. Enter a non-zero second number.'
    };
  }

  let rawResult: number;

  // Use exact integer scaling for small decimal inputs on +, −, ×
  const maxDecimals = Math.max(leftParsed.decimalPlaces, rightParsed.decimalPlaces);
  const canScaleCleanly = maxDecimals > 0 && maxDecimals <= 8;

  if (operation === 'add') {
    if (canScaleCleanly) {
      const factor = 10 ** maxDecimals;
      const intLeft = Math.round(left * factor);
      const intRight = Math.round(right * factor);
      if (Number.isSafeInteger(intLeft) && Number.isSafeInteger(intRight) && Number.isSafeInteger(intLeft + intRight)) {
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
      if (Number.isSafeInteger(intLeft) && Number.isSafeInteger(intRight) && Number.isSafeInteger(intLeft - intRight)) {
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
      if (Number.isSafeInteger(intLeft) && Number.isSafeInteger(intRight) && Number.isSafeInteger(intLeft * intRight)) {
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
      error: 'The calculated result is too large to display.'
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
