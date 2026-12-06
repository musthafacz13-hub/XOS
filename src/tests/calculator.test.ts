import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyPercent,
  backspaceDigit,
  CALCULATOR_OPERATIONS,
  calculateBinaryOperation,
  CalculatorState,
  chooseOperator,
  clearActiveOrAll,
  clearCalculator,
  createInitialCalculatorState,
  evaluateEquals,
  formatCalculatorNumber,
  formatDisplayInput,
  inputDecimal,
  inputDigit,
  normalizeCalculatorNumber,
  parseCalculatorNumber,
  shouldShowEntryClear,
  toggleSign
} from '../utils/calculator';

function pressDigits(state: CalculatorState, sequence: string): CalculatorState {
  let curr = state;
  for (const ch of sequence) {
    if (ch === '.') {
      curr = inputDecimal(curr);
    } else {
      curr = inputDigit(curr, ch);
    }
  }
  return curr;
}

test('Calculator performs exact required basic operations: +, −, ×, ÷', () => {
  const addRes = calculateBinaryOperation('10', '5', 'add');
  assert.equal(addRes.ok, true);
  if (addRes.ok) {
    assert.equal(addRes.value, 15);
    assert.equal(addRes.formatted, '15');
    assert.equal(addRes.symbol, '+');
  }

  const subRes = calculateBinaryOperation('10', '5', 'subtract');
  assert.equal(subRes.ok, true);
  if (subRes.ok) {
    assert.equal(subRes.value, 5);
    assert.equal(subRes.formatted, '5');
    assert.equal(subRes.symbol, '−');
  }

  const mulRes = calculateBinaryOperation('10', '5', 'multiply');
  assert.equal(mulRes.ok, true);
  if (mulRes.ok) {
    assert.equal(mulRes.value, 50);
    assert.equal(mulRes.formatted, '50');
    assert.equal(mulRes.symbol, '×');
  }

  const divRes = calculateBinaryOperation('10', '5', 'divide');
  assert.equal(divRes.ok, true);
  if (divRes.ok) {
    assert.equal(divRes.value, 2);
    assert.equal(divRes.formatted, '2');
    assert.equal(divRes.symbol, '÷');
  }
});

test('Calculator accurately computes decimals without floating-point display errors or -0', () => {
  const cases: Array<[string, string, 'add' | 'subtract' | 'multiply' | 'divide', number, string]> = [
    ['0.1', '0.2', 'add', 0.3, '0.3'],
    ['0.3', '0.1', 'subtract', 0.2, '0.2'],
    ['1.005', '100', 'multiply', 100.5, '100.5'],
    ['12.5', '0.4', 'multiply', 5, '5'],
    ['7.5', '2.5', 'divide', 3, '3'],
    ['-4.5', '1.25', 'add', -3.25, '-3.25'],
    ['-10', '0', 'multiply', 0, '0'],
    ['.5', '.25', 'add', 0.75, '0.75']
  ];

  for (const [left, right, op, expectedNum, expectedFormatted] of cases) {
    const res = calculateBinaryOperation(left, right, op);
    assert.equal(res.ok, true, `Expected ${left} ${op} ${right} to succeed`);
    if (res.ok) {
      assert.equal(res.value, expectedNum);
      assert.equal(res.formatted, expectedFormatted);
      assert.equal(Object.is(res.value, -0), false);
    }
  }

  assert.equal(normalizeCalculatorNumber(-0), 0);
  assert.equal(Object.is(normalizeCalculatorNumber(-0), -0), false);
  assert.equal(formatCalculatorNumber(-0), '0');
});

test('Calculator state machine supports decimal entry, +/−, %, operator replacement, chained & repeated =', () => {
  // Decimal entry ignores duplicate decimal point
  let s = createInitialCalculatorState();
  s = pressDigits(s, '0.1');
  s = inputDecimal(s); // ignored
  s = chooseOperator(s, 'add');
  s = pressDigits(s, '0.2');
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '0.3');
  assert.equal(s.expression, '0.1 + 0.2 =');

  // Repeated '=' repeats previous operation (+ 0.2)
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '0.5');
  assert.equal(s.expression, '0.3 + 0.2 =');

  // Operator replacement: 10 + switched to × before second operand -> 10 × 5 = 50
  s = clearCalculator();
  s = pressDigits(s, '10');
  s = chooseOperator(s, 'add');
  s = chooseOperator(s, 'multiply');
  assert.equal(s.pendingOperator, 'multiply');
  assert.equal(s.expression, '10 ×');
  s = pressDigits(s, '5');
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '50');

  // Positive/negative toggle
  s = toggleSign(s);
  assert.equal(s.currentInput, '-50');
  s = chooseOperator(s, 'add');
  s = pressDigits(s, '15');
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '-35');

  // Percentage standalone: 50% -> 0.5
  s = clearCalculator();
  s = pressDigits(s, '50');
  s = applyPercent(s);
  assert.equal(s.currentInput, '0.5');

  // Percentage contextual add/subtract: 200 + 10% = 220
  s = clearCalculator();
  s = pressDigits(s, '200');
  s = chooseOperator(s, 'add');
  s = pressDigits(s, '10');
  s = applyPercent(s);
  assert.equal(s.currentInput, '20');
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '220');

  // Chained calculation: 10 + 5 × 2 = 30
  s = clearCalculator();
  s = pressDigits(s, '10');
  s = chooseOperator(s, 'add');
  s = pressDigits(s, '5');
  s = chooseOperator(s, 'multiply');
  assert.equal(s.currentInput, '15');
  s = pressDigits(s, '2');
  s = evaluateEquals(s);
  assert.equal(s.currentInput, '30');
});

test('Calculator state machine handles Clear (C vs AC), Backspace, large-number display, and division by zero', () => {
  // Entry clear (C) clears second operand only, then AC clears all
  let s = createInitialCalculatorState();
  s = pressDigits(s, '10');
  s = chooseOperator(s, 'add');
  s = pressDigits(s, '9');
  assert.equal(shouldShowEntryClear(s), true);
  s = clearActiveOrAll(s);
  assert.equal(s.currentInput, '0');
  assert.equal(s.storedValue, 10);
  assert.equal(s.pendingOperator, 'add');
  assert.equal(shouldShowEntryClear(s), false);
  s = clearActiveOrAll(s);
  assert.equal(s.storedValue, null);
  assert.equal(s.pendingOperator, null);

  // Backspace trims current digits down to 0 cleanly
  s = pressDigits(s, '42');
  s = backspaceDigit(s);
  assert.equal(s.currentInput, '4');
  s = backspaceDigit(s);
  assert.equal(s.currentInput, '0');

  // Division by zero enters Error state cleanly and recovers on next digit or AC
  s = clearCalculator();
  s = pressDigits(s, '10');
  s = chooseOperator(s, 'divide');
  s = pressDigits(s, '0');
  s = evaluateEquals(s);
  assert.equal(s.hasError, true);
  assert.equal(s.currentInput, 'Error');
  assert.match(s.errorMessage || '', /divide by zero/i);

  // Recovers when typing new digit after Error
  s = inputDigit(s, '7');
  assert.equal(s.hasError, false);
  assert.equal(s.currentInput, '7');

  // Large number formatting & scientific notation fallback
  assert.equal(formatDisplayInput('1234567.89'), '1,234,567.89');
  assert.equal(formatDisplayInput('1234.'), '1,234.');
  assert.equal(formatDisplayInput('-0'), '-0');
  assert.match(formatCalculatorNumber(1e15), /^1e\+15$/);

  // Pure validation checks for invalid/empty edge cases
  const invalidParsed = parseCalculatorNumber('12abc');
  assert.equal(invalidParsed.ok, false);
  const divZeroRes = calculateBinaryOperation('10', '0', 'divide');
  assert.equal(divZeroRes.ok, false);
  if (!divZeroRes.ok) {
    assert.equal(divZeroRes.code, 'divide_by_zero');
  }
});

test('Redesigned CalculatorView matches OVELIS brand palette, 4-col layout & preserves OVELIS integrations', () => {
  assert.equal(CALCULATOR_OPERATIONS.length, 4);

  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const utilSrc = fs.readFileSync(path.join(rootDir, 'src/utils/calculator.ts'), 'utf8');
  const viewSrc = fs.readFileSync(path.join(rootDir, 'src/components/calculator/CalculatorView.tsx'), 'utf8');
  const mobileNavSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/MobileBottomNav.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Sidebar.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');

  for (const [name, src] of [
    ['calculator.ts', utilSrc],
    ['CalculatorView.tsx', viewSrc]
  ]) {
    assert(!/\beval\s*\(/.test(src), `No dynamic evaluation in ${name}`);
    assert(!/new\s+Function\s*\(/.test(src), `No new Function() in ${name}`);
    assert(!/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(src), `No browser storage in ${name}`);
    assert(!/supabase/i.test(src), `No Supabase access in ${name}`);
    assert(!src.includes('dangerouslySetInnerHTML'), `No raw HTML injection in ${name}`);
  }

  // Exact OVELIS brand palette tokens, grid geometry, and keypad order
  for (const requiredToken of [
    'bg-white',
    'bg-[#fbfbfd]',
    'bg-[#f5f5f7]',
    'bg-[#e8f2ff]',
    'bg-[#0071e3]',
    'text-[#1d1d1f]',
    'border border-black/[0.08]',
    'min-h-[54px]',
    'grid-cols-4',
    'rounded-2xl',
    'col-span-2',
    'select-none',
    '+/−',
    "'AC'",
    "'%'",
    'aria-label="Delete last digit"'
  ]) {
    assert(viewSrc.includes(requiredToken), `CalculatorView includes ${requiredToken}`);
  }

  // Ensure legacy orange/silver/black iPhone calculator palette is completely absent
  assert(!/#ff9f0a|#a5a5a5|#d4d4d2|orange-|amber-|silver/i.test(viewSrc), 'CalculatorView removes orange and silver colors');

  // Check exact button layout order in JSX
  const orderedLabels = [
    "aria-label={showClearEntry ? 'Clear current entry' : 'All clear'}",
    'aria-label="Toggle positive or negative sign"',
    'aria-label="Percentage"',
    'aria-label="Divide"',
    'aria-label="7"',
    'aria-label="8"',
    'aria-label="9"',
    'aria-label="Multiply"',
    'aria-label="4"',
    'aria-label="5"',
    'aria-label="6"',
    'aria-label="Subtract"',
    'aria-label="1"',
    'aria-label="2"',
    'aria-label="3"',
    'aria-label="Add"',
    'aria-label="0"',
    'aria-label="Decimal point"',
    'aria-label="Equals"'
  ];
  let prevIdx = -1;
  for (const label of orderedLabels) {
    const idx = viewSrc.indexOf(label);
    assert(idx > prevIdx, `Keypad button "${label}" appears in exact reference order`);
    prevIdx = idx;
  }

  // OVELIS integration preserved
  assert(
    mobileNavSrc.includes("'calculator'") && mobileNavSrc.includes("tab: 'calculator', label: 'Calculator'"),
    'Calculator entry preserved in MobileBottomNav More Modules'
  );
  assert(
    sidebarSrc.includes("| 'calculator'") && sidebarSrc.includes("id: 'calculator', label: 'Calculator'"),
    'Calculator entry preserved in Sidebar & Header navigation'
  );
  assert(
    appSrc.includes("activeTab === 'calculator'") && appSrc.includes('<CalculatorView'),
    'App.tsx renders CalculatorView for calculator tab'
  );
});
