import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ABOUT_LEGAL_SUPPORT_ITEMS,
  AboutLegalSupportSection,
  SettingsInfoModalType
} from '../components/settings/AboutLegalSupportSection';

function collectButtons(node: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  const results: React.ReactElement<Record<string, unknown>>[] = [];
  const visit = (current: React.ReactNode) => {
    if (!current || typeof current === 'boolean' || typeof current === 'string' || typeof current === 'number') {
      return;
    }
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    if (React.isValidElement(current)) {
      const el = current as React.ReactElement<Record<string, unknown>>;
      if (el.type === 'button') {
        results.push(el);
      }
      if (el.props && el.props.children) {
        visit(el.props.children as React.ReactNode);
      }
    }
  };
  visit(node);
  return results;
}

test('Settings About, Legal & Support section renders Apple-style compact navigation rows and preserves all actions', async (t) => {
  await t.test('Renders all 4 compact navigation rows with icons, inset dividers, chevrons, and OVELIS tokens', () => {
    const html = renderToStaticMarkup(
      React.createElement(AboutLegalSupportSection, { onSelect: () => {} })
    );

    assert.ok(html.includes('About, Legal &amp; Support'));
    assert.ok(html.includes('About OVELIS'));
    assert.ok(html.includes('Privacy Policy'));
    assert.ok(html.includes('Terms &amp; Conditions'));
    assert.ok(html.includes('FAQs'));

    // Inset hairline separators between rows (3 dividers for 4 rows)
    const dividerMatches = html.match(/ml-\[60px\] sm:ml-\[64px\]/g) || [];
    assert.strictEqual(dividerMatches.length, 3);

    // OVELIS white, black, neutral grey, sky-blue accent & >=44px touch target
    assert.ok(html.includes('bg-white'));
    assert.ok(html.includes('text-[#1d1d1f]'));
    assert.ok(html.includes('text-[#6e6e73]'));
    assert.ok(html.includes('text-[#0071e3]'));
    assert.ok(html.includes('bg-[#f5f5f7]'));
    assert.ok(html.includes('min-h-[56px]'));
    assert.ok(html.includes('aria-haspopup="dialog"'));

    // 4 chevron SVG indicators + 4 icon SVGs = 8 SVGs total
    const svgMatches = html.match(/<svg\b/g) || [];
    assert.strictEqual(svgMatches.length, 8);

    // Ensure old oversized "View ..." buttons are removed
    assert.ok(!html.includes('View About'));
    assert.ok(!html.includes('View Privacy Policy'));
    assert.ok(!html.includes('View Terms'));
    assert.ok(!html.includes('View FAQs'));
  });

  await t.test('Every navigation row triggers the exact corresponding info modal action', () => {
    const selected: SettingsInfoModalType[] = [];
    const tree = AboutLegalSupportSection({
      onSelect: (id) => selected.push(id)
    });

    const buttons = collectButtons(tree);
    assert.strictEqual(buttons.length, 4);

    for (const btn of buttons) {
      const onClick = btn.props.onClick as (() => void) | undefined;
      assert.strictEqual(typeof onClick, 'function');
      onClick?.();
    }

    assert.deepStrictEqual(selected, ['about', 'privacy', 'terms', 'faq']);
    assert.deepStrictEqual(
      ABOUT_LEGAL_SUPPORT_ITEMS.map(item => item.id),
      ['about', 'privacy', 'terms', 'faq']
    );
  });

  await t.test('SettingsView preserves all existing legal content, FAQ answers, and GitHub link', () => {
    const settingsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/settings/SettingsView.tsx'),
      'utf8'
    );

    assert.ok(settingsSrc.includes('<AboutLegalSupportSection onSelect={setActiveInfoModal} />'));
    assert.ok(settingsSrc.includes('https://github.com/musthafacz13-hub/XOS'));
    assert.ok(settingsSrc.includes('1. Information We Process'));
    assert.ok(settingsSrc.includes('2. Data Storage &amp; Security'));
    assert.ok(settingsSrc.includes('3. Cookies &amp; Sessions'));
    assert.ok(settingsSrc.includes('4. Data Export &amp; Deletion'));
    assert.ok(settingsSrc.includes('1. Acceptance of Terms'));
    assert.ok(settingsSrc.includes('2. Open-Source Software'));
    assert.ok(settingsSrc.includes('3. User Responsibility'));
    assert.ok(settingsSrc.includes('4. Availability'));
    assert.ok(settingsSrc.includes('How does OVELIS protect my financial and personal data?'));
    assert.ok(settingsSrc.includes('How does OVELIS calculate my earned salary?'));
    assert.ok(settingsSrc.includes('Can I export my data or install OVELIS as an app?'));
    assert.ok(settingsSrc.includes('How do I reset my account data if needed?'));
  });
});
