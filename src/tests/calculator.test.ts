import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CALCULATOR_OPERATIONS,
  calculateBinaryOperation,
  formatCalculatorNumber,
  normalizeCalculatorNumber,
  parseCalculatorNumber
} from '../utils/calculator';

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

test('Calculator accurately computes decimals without IEEE-754 floating-point noise or -0', () => {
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

test('Calculator blocks division by zero with clear validation message', () => {
  for (const zeroStr of ['0', '0.0', '-0', ' 0.000 ']) {
    const res = calculateBinaryOperation('10', zeroStr, 'divide');
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'divide_by_zero');
      assert.match(res.error, /divide by zero/i);
    }
  }
});

test('Calculator handles empty inputs and invalid values safely without eval()', () => {
  const emptyCases: Array<[string, string]> = [
    ['', ''],
    ['10', ''],
    ['', '5'],
    ['   ', '   ']
  ];

  for (const [left, right] of emptyCases) {
    const res = calculateBinaryOperation(left, right, 'add');
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'empty');
      assert.match(res.error, /enter both numbers/i);
    }
  }

  const invalidLeftCases = ['abc', '12abc', '10+5', 'NaN', 'Infinity', '0x10', '--5', '1e999'];
  for (const bad of invalidLeftCases) {
    const parsed = parseCalculatorNumber(bad);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) {
      assert.equal(parsed.reason, 'invalid');
    }

    const res = calculateBinaryOperation(bad, '5', 'add');
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'invalid_left');
      assert.match(res.error, /first number/i);
    }
  }

  const resRightInvalid = calculateBinaryOperation('10', 'not-a-number', 'multiply');
  assert.equal(resRightInvalid.ok, false);
  if (!resRightInvalid.ok) {
    assert.equal(resRightInvalid.code, 'invalid_right');
    assert.match(resRightInvalid.error, /second number/i);
  }
});

test('Calculator module stays strictly local, minimal, and integrated cleanly in More Modules', () => {
  assert.equal(CALCULATOR_OPERATIONS.length, 4);
  assert.deepEqual(
    CALCULATOR_OPERATIONS.map(op => op.id),
    ['add', 'subtract', 'multiply', 'divide']
  );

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
    assert(!/\beval\s*\(/.test(src), `No eval() in ${name}`);
    assert(!/new\s+Function\s*\(/.test(src), `No new Function() in ${name}`);
    assert(!/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/.test(src), `No browser storage in ${name}`);
    assert(!/supabase/i.test(src), `No Supabase access in ${name}`);
    assert(!src.includes('dangerouslySetInnerHTML'), `No raw HTML injection in ${name}`);
  }

  assert(
    viewSrc.includes('text-base sm:text-sm') || viewSrc.includes('MONO_INPUT_CLASS'),
    'CalculatorView uses non-zooming accessible OVELIS form tokens'
  );
  assert(
    mobileNavSrc.includes("'calculator'") && mobileNavSrc.includes("tab: 'calculator', label: 'Calculator'"),
    'Calculator entry is wired inside MobileBottomNav More Modules'
  );
  assert(
    sidebarSrc.includes("| 'calculator'") && sidebarSrc.includes("id: 'calculator', label: 'Calculator'"),
    'Calculator tab registered in Sidebar & Header navigation config'
  );
  assert(
    appSrc.includes("activeTab === 'calculator'") && appSrc.includes('<CalculatorView'),
    'App.tsx lazy-loads and renders CalculatorView for calculator tab'
  );
});
