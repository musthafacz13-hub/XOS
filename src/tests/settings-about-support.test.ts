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
import { SettingsInfoModalContent } from '../components/settings/SettingsInfoModalContent';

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

    const dividerMatches = html.match(/ml-\[60px\] sm:ml-\[64px\]/g) || [];
    assert.strictEqual(dividerMatches.length, 3);

    assert.ok(html.includes('bg-white'));
    assert.ok(html.includes('text-[#1d1d1f]'));
    assert.ok(html.includes('text-[#6e6e73]'));
    assert.ok(html.includes('text-[#0071e3]'));
    assert.ok(html.includes('bg-[#f5f5f7]'));
    assert.ok(html.includes('min-h-[56px]'));
    assert.ok(html.includes('aria-haspopup="dialog"'));

    const svgMatches = html.match(/<svg\b/g) || [];
    assert.strictEqual(svgMatches.length, 8);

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

  await t.test('About, Privacy Policy, Terms & Conditions, and FAQ modals render verified project details', () => {
    const aboutHtml = renderToStaticMarkup(
      React.createElement(SettingsInfoModalContent, { modalType: 'about' })
    );
    assert.ok(aboutHtml.includes('OVELIS (XOS)'));
    assert.ok(aboutHtml.includes('Musthafa CZ'));
    assert.ok(aboutHtml.includes('React 19, TypeScript, Vite PWA, Tailwind CSS'));
    assert.ok(aboutHtml.includes('Supabase Auth (PKCE) &amp; PostgreSQL Row-Level Security'));
    assert.ok(aboutHtml.includes('Groq &amp; Google Gemini'));
    assert.ok(!/github\.com|musthafacz13-hub/i.test(aboutHtml));
    assert.ok(!aboutHtml.includes('View GitHub Repository'));
    assert.ok(!/open-source/i.test(aboutHtml));
    assert.ok(aboutHtml.includes('privately developed and maintained by Musthafa CZ'));

    const privacyHtml = renderToStaticMarkup(
      React.createElement(SettingsInfoModalContent, { modalType: 'privacy' })
    );
    assert.ok(privacyHtml.includes('1. Information We Process'));
    assert.ok(privacyHtml.includes('2. Supabase Storage &amp; Access Isolation'));
    assert.ok(privacyHtml.includes('3. Browser Storage, Sessions &amp; PWA Caching'));
    assert.ok(privacyHtml.includes('4. Server-Side AI &amp; Voice Processing'));
    assert.ok(privacyHtml.includes('5. Security Boundaries &amp; Third-Party Disclosures'));
    assert.ok(privacyHtml.includes('6. Data Export, Reset &amp; Account Deletion'));
    assert.ok(privacyHtml.includes('auth.uid()'));
    assert.ok(privacyHtml.includes('xos_auth_session'));
    assert.ok(privacyHtml.includes('/api/ai/assistant'));
    assert.ok(privacyHtml.includes('no self-service authentication account deletion button'));
    assert.ok(!/github\.com|open-source/i.test(privacyHtml));
    assert.ok(privacyHtml.includes('private software project'));

    const termsHtml = renderToStaticMarkup(
      React.createElement(SettingsInfoModalContent, { modalType: 'terms' })
    );
    assert.ok(termsHtml.includes('1. Acceptance &amp; Intended Scope'));
    assert.ok(termsHtml.includes('2. Account &amp; Data Responsibility'));
    assert.ok(termsHtml.includes('3. Acceptable Use'));
    assert.ok(termsHtml.includes('4. Financial &amp; AI Calculation Disclaimers'));
    assert.ok(termsHtml.includes('5. Service Availability &amp; Limitations'));
    assert.ok(termsHtml.includes('6. Intellectual Property'));
    assert.ok(termsHtml.includes('7. Disclaimer of Warranties &amp; Limitation of Liability'));
    assert.ok(!/github\.com|musthafacz13-hub|upstream repository/i.test(termsHtml));
    assert.ok(termsHtml.includes('proprietary software owned by Musthafa CZ'));

    const faqHtml = renderToStaticMarkup(
      React.createElement(SettingsInfoModalContent, { modalType: 'faq' })
    );
    assert.ok(faqHtml.includes('How does OVELIS protect my financial and personal data?'));
    assert.ok(faqHtml.includes('How does OVELIS calculate my earned salary?'));
    assert.ok(faqHtml.includes('Can I export my data or install OVELIS as an app?'));
    assert.ok(faqHtml.includes('How do I reset my account data if needed?'));
  });

  await t.test('SettingsView integrates AboutLegalSupportSection and SettingsInfoModalContent cleanly', () => {
    const settingsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/settings/SettingsView.tsx'),
      'utf8'
    );

    assert.ok(settingsSrc.includes('<AboutLegalSupportSection onSelect={setActiveInfoModal} />'));
    assert.ok(settingsSrc.includes('<SettingsInfoModalContent modalType={activeInfoModal} />'));
  });
});
