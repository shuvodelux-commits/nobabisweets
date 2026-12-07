'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PROD = path.join(ROOT, 'production');

test('Phase 10: Gemini + Cal minimal pure-white canvas & subtle rose-pink (#be185d) design tokens are wired cleanly', () => {
  const designMd = fs.readFileSync(path.join(ROOT, 'DESIGN.md'), 'utf8');
  assert.ok(designMd.includes('#be185d'), 'DESIGN.md must document #be185d rose-pink accent');
  assert.ok(designMd.includes('#ffffff'), 'DESIGN.md must document pure #ffffff canvas');

  const theme = fs.readFileSync(path.join(PROD, 'nobabiTheme.html'), 'utf8');
  assert.ok(theme.includes('--color-bg: #ffffff;'), 'Page canvas must be pure white #ffffff');
  assert.ok(theme.includes('--color-surface: #ffffff;'), 'Card surface must be pure white #ffffff');
  assert.ok(theme.includes('--color-primary: #be185d;'), 'Accent color must be subtle rose-pink #be185d');
  assert.ok(theme.includes('--radius-sm: 8px;'), 'Buttons/inputs must use crisp 8px radius');
  assert.ok(theme.includes('tabular-nums'), 'Numeric columns and KPI values must enforce tabular-nums');
  assert.ok(theme.includes('--duration-modal: 250ms;'), 'Standardized motion tokens must remain present');
  assert.ok(theme.includes('body.sidebar-collapsed .sidebar'), 'Collapsed sidebar rail rule must be present');
  assert.ok(theme.includes('.topbar-date-popover:not(.is-open)'), 'Date popover toggle state must be respected');
  assert.equal(theme.includes('linear-gradient('), false, 'Theme must not contain multi-stop AI-slop gradients');
  assert.equal(theme.includes('radial-gradient('), false, 'Theme must not contain radial pink gradients');

  const indexHtml = fs.readFileSync(path.join(PROD, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('content="#ffffff"'), 'Mobile theme-color meta tag must be #ffffff');
  assert.ok(indexHtml.includes("include('nobabiTheme')"), 'index.html must include nobabiTheme');

  for (const file of ['dashboard.html', 'sweetFactory.html', 'reports.html']) {
    const html = fs.readFileSync(path.join(PROD, file), 'utf8');
    assert.equal(html.includes('border-left:4px solid'), false, `${file} must not use thick 4px colored borders`);
    assert.equal(html.includes('border-top:4px solid'), false, `${file} must not use thick 4px colored top borders`);
  }
});
