import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  NAVIGATION_REGISTRY,
  getNavigationEntry,
  getSearchablePages,
  isPageAllowedForRole,
} from '../src/config/navigation.ts';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('navigation registry separates customer and admin pages consistently', () => {
  const customerAllowed = ['overview', 'projects', 'prompt-history', 'usage', 'policy', 'settings', 'explain'] as const;
  const adminOnly = [
    'admin',
    'prompt-intelligence',
    'business',
    'analytics',
    'reports',
    'library',
    'agents',
    'integrations',
    'logs',
    'knowledge',
    'important-prompts',
  ] as const;

  for (const id of customerAllowed) {
    assert.equal(getNavigationEntry(id)?.audience, 'customer', `${id} should be customer-facing`);
    assert.equal(isPageAllowedForRole(id, false), true, `${id} should be allowed for customer`);
    assert.equal(isPageAllowedForRole(id, true), true, `${id} should be allowed for admin`);
  }

  for (const id of adminOnly) {
    assert.equal(getNavigationEntry(id)?.audience, 'admin', `${id} should be admin-only`);
    assert.equal(isPageAllowedForRole(id, false), false, `${id} must be blocked for customer`);
    assert.equal(isPageAllowedForRole(id, true), true, `${id} should be allowed for admin`);
  }

  const customerSearchIds = new Set(getSearchablePages(false).map((e) => e.id));
  const adminSearchIds = new Set(getSearchablePages(true).map((e) => e.id));

  for (const id of adminOnly) {
    assert.equal(customerSearchIds.has(id), false, `${id} must not appear in customer global search`);
  }
  assert.equal(adminSearchIds.has('admin'), true, 'admin console should appear in admin search');
  assert.ok(NAVIGATION_REGISTRY.length >= customerAllowed.length + adminOnly.length);
});

test('server enforces verified admin authorization on privileged endpoints', () => {
  const server = readProjectFile('server.ts');

  const subscriptionBlock = server.slice(
    server.indexOf("app.patch('/api/subscription'"),
    server.indexOf("app.patch('/api/subscription'") + 700
  );
  assert.match(subscriptionBlock, /isVerifiedAdminUser\(req\.user\)/);
  assert.match(subscriptionBlock, /res\.status\(403\)/);

  const discoverBlock = server.slice(
    server.indexOf("app.post('/api/managed-ai/discover-models'"),
    server.indexOf("app.post('/api/managed-ai/discover-models'") + 700
  );
  assert.match(discoverBlock, /isVerifiedAdminUser\(req\.user\)/);
  assert.match(discoverBlock, /res\.status\(403\)/);

  const adminMetricsBlock = server.slice(
    server.indexOf("app.get('/api/admin/intelligence-metrics'"),
    server.indexOf("app.get('/api/admin/intelligence-metrics'") + 900
  );
  assert.match(adminMetricsBlock, /isVerifiedAdminUser\(req\.user\)/);
  assert.match(adminMetricsBlock, /res\.status\(403\)/);
});

test('customer Settings has strictly 4 tabs and excludes admin, BYOK, budget, and plan switching', () => {
  const settings = readProjectFile('src/components/pages/SettingsPage.tsx');

  for (const label of ['General', 'Preferences', 'Privacy & History', 'Plan & Usage']) {
    assert.ok(settings.includes(`label: '${label}'`), `Settings missing tab ${label}`);
  }
  assert.doesNotMatch(settings, /label:\s*'Advanced'/);
  assert.doesNotMatch(settings, /ConnectedProvidersSection/);
  assert.doesNotMatch(settings, /PREVIEW_PLANS/);
  assert.doesNotMatch(settings, /\/api\/subscription/);
  assert.doesNotMatch(settings, /monthlyBudget/);
  assert.doesNotMatch(settings, /\/api\/budget/);
  assert.match(settings, /No payment details are collected/);
});

test('Admin Console consolidates all 8 logical sections and reuses existing modules', () => {
  const admin = readProjectFile('src/components/pages/AdminConsolePage.tsx');

  for (const label of [
    'Overview',
    'API Management',
    'Refinement Intelligence',
    'Customer Intelligence',
    'Plans & Pricing',
    'Business Intelligence',
    'Development Tools',
    'System Health',
  ]) {
    assert.ok(admin.includes(`label: '${label}'`), `Admin Console missing section ${label}`);
  }

  assert.match(admin, /<AiProviderConfigSection/);
  assert.match(admin, /<ConnectedProvidersSection/);
  assert.match(admin, /<BusinessModelPage/);
  assert.match(admin, /\/api\/subscription/);
  assert.match(admin, /no real billing/i);
});

test('customer AI Intelligence and Prompt History respect customer separation', () => {
  const usage = readProjectFile('src/components/pages/UsageIntelligencePage.tsx');
  assert.match(usage, /Prompt improvements/);
  assert.match(usage, /Prompt activity/);
  assert.match(usage, /Efficiency insights/);
  assert.match(usage, /AI-assisted refinements/);
  assert.match(usage, /Optional personal API tracking/);
  assert.match(usage, /useState\(false\)/); // collapsed by default

  const history = readProjectFile('src/components/pages/PromptHistoryPage.tsx');
  assert.doesNotMatch(history, /onNavigate\('prompt-intelligence'\)/);
  assert.match(history, /onNavigate\('overview'\)/);
  assert.match(history, /Export CSV/);
  assert.match(history, /downloadCSV/);
});

test('frontend never exposes ADMIN_EMAILS', () => {
  const files = collectFiles(path.join(process.cwd(), 'src')).filter(
    (f) => !f.includes(`${path.sep}server${path.sep}`)
  );
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /ADMIN_EMAILS/, `ADMIN_EMAILS must not appear in ${file}`);
  }
});
