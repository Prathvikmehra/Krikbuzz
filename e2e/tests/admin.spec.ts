/**
 * Playwright and axe-core E2E suite for the #/admin console across 360x740 mobile and 1280x800 desktop viewports.
 * Verifies fan access denial with zero /api/admin calls, admin login return redirect, Tick/Boost/Stop-Cancel flows, and light/dark screenshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(HERE, '..', 'screenshots');

function loadEnvValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  const envPath = path.resolve(HERE, '..', '..', 'server', '.env');
  if (!fs.existsSync(envPath)) return undefined;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k === key) {
      return trimmed.slice(eq + 1).trim();
    }
  }
  return undefined;
}

function getE2eAdminCredentials(): { email: string; password: string } {
  const email = loadEnvValue('E2E_ADMIN_EMAIL') ?? loadEnvValue('ADMIN_EMAIL');
  const password = loadEnvValue('E2E_ADMIN_PASSWORD') ?? loadEnvValue('ADMIN_PASSWORD');
  if (!email || !password) {
    throw new Error('Set E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD (or server/.env ADMIN_EMAIL / ADMIN_PASSWORD) before running admin E2E.');
  }
  return { email, password };
}

async function setThemeAndReload(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    window.localStorage.setItem('krik-theme', t);
  }, theme);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function scanAxe(page: Page, label: string, theme: 'light' | 'dark') {
  await page.waitForTimeout(80);
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical'
  );
  if (severe.length > 0) {
    console.error(
      `AXE_VIOLATIONS [${theme}] ${label}:`,
      JSON.stringify(
        severe.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary }))
        })),
        null,
        2
      )
    );
  }
  expect(severe, `Axe serious/critical violations on ${label} (${theme})`).toEqual([]);
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }));
  expect(
    dims.scrollWidth,
    `Horizontal overflow on ${label}: scrollWidth=${dims.scrollWidth} > innerWidth=${dims.innerWidth}`
  ).toBeLessThanOrEqual(dims.innerWidth);
}

async function saveAdminShot(page: Page, filename: string) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
  await page.waitForTimeout(100);
  const out = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: out, fullPage: true });
  console.log(`SCREENSHOT: ${out}`);
}

test.describe('Admin console (#/admin)', () => {
  test('1. Fan sees no Admin console menu link, #/admin renders denied page, and fires zero /api/admin requests', async ({
    page
  }) => {
    const adminRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/admin')) {
        adminRequests.push(`${req.method()} ${req.url()}`);
      }
    });

    const unique = `fan-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    await page.goto('/#/signup');
    await page.fill('#signup-name', 'Fan Observer');
    await page.fill('#signup-email', `${unique}@example.com`);
    await page.fill('#signup-password', 'StrongPass123!');
    await page.click('button[type="submit"]');
    await expect(page.locator('#main-content')).toContainText('Every ball. Every fan.');

    // Menu must NOT expose Admin console link for fan role
    await page.locator('.ui-menu-trigger').click();
    await expect(page.getByRole('link', { name: 'Admin console' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Navigating directly to #/admin shows Admin only and sends no /api/admin API requests
    await page.goto('/#/admin');
    await expect(page.getByRole('heading', { name: 'Admin only' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to matches' })).toBeVisible();
    await page.waitForTimeout(400);
    expect(adminRequests).toEqual([]);
  });

  test('2. Logged-out #/admin redirects to login and returns to #/admin after sign-in', async ({
    page
  }) => {
    const { email, password } = getE2eAdminCredentials();

    await page.goto('/#/admin');
    await expect(page).toHaveURL(/#\/login\?next=%2Fadmin|#\/login\?next=\/admin/);
    await page.fill('#login-email', email);
    await page.fill('#login-password', password);
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL(/#\/admin/);
    await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();

    await page.locator('.ui-menu-trigger').click();
    await expect(page.getByRole('link', { name: 'Admin console' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('3. Admin console Tick, Boost start/cancel, Stop inline confirm/cancel, axe & screenshots (light/dark)', async ({
    page
  }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    const { email, password } = getE2eAdminCredentials();
    await page.goto('/#/login?next=/admin');
    await page.fill('#login-email', email);
    await page.fill('#login-password', password);
    await page.click('button[type="submit"]');

    await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Simulator' })).toBeVisible();

    // Tick increases latestSeq
    const simCard = page.locator('section.admin-card', { hasText: 'Simulator' });
    const seqNode = simCard.locator('.admin-kv-grid > div', { hasText: 'Latest seq' }).locator('strong');
    const beforeSeq = Number(await seqNode.textContent());
    await simCard.getByRole('button', { name: 'Tick', exact: true }).click();
    await expect(simCard).toContainText('Simulator tick succeeded', { timeout: 8000 });
    await expect
      .poll(async () => Number(await seqNode.textContent()), { timeout: 8000 })
      .toBeGreaterThan(beforeSeq);

    // Boost Start then Cancel
    const boostCard = page.locator('section.admin-card', { hasText: 'Commentary boost' });
    await boostCard.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(boostCard).toContainText('Active', { timeout: 8000 });
    await boostCard.getByRole('button', { name: 'Cancel boost', exact: true }).click();
    await expect(boostCard).toContainText('Inactive', { timeout: 8000 });

    // Stop inline two-step confirm + Cancel aborts without pausing simulator
    await simCard.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(simCard.getByRole('button', { name: 'Confirm stop' })).toBeVisible();
    await simCard.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(simCard.getByRole('button', { name: 'Confirm stop' })).toHaveCount(0);
    await expect(simCard).toContainText('Running');

    // Light theme verify + axe + screenshot
    const project = testInfo.project.name;
    await setThemeAndReload(page, 'light');
    await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
    await assertNoHorizontalOverflow(page, `${project}-admin-light`);
    if (project === 'desktop') {
      const sysScroll = await page
        .locator('[role="region"][aria-label="Discovered instances"]')
        .evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      expect(
        sysScroll.scrollWidth,
        `System table clipped on desktop: scrollWidth=${sysScroll.scrollWidth} > clientWidth=${sysScroll.clientWidth}`
      ).toBeLessThanOrEqual(sysScroll.clientWidth);
    }
    await scanAxe(page, 'Admin console', 'light');
    await saveAdminShot(page, `admin-${project}-light.png`);

    // Dark theme verify + axe + screenshot
    await setThemeAndReload(page, 'dark');
    await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
    await assertNoHorizontalOverflow(page, `${project}-admin-dark`);
    await scanAxe(page, 'Admin console', 'dark');
    await saveAdminShot(page, `admin-${project}-dark.png`);

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });
});
