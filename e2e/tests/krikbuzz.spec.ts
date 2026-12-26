/**
 * End-to-end Playwright and axe-core accessibility tests for Krikbuzz Live.
 * Verifies live updates, keyboard tabs, user flows, offline SW cache, overflow, and WCAG a11y.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(HERE, '..', 'screenshots');
const TABS = ['live', 'scorecard', 'predict', 'leaderboard', 'chat', 'ask'] as const;

async function saveMobileScreenshot(page: Page, projectName: string, fileName: string) {
  if (projectName !== 'mobile') return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const target = path.join(SCREENSHOT_DIR, fileName);
  await page.screenshot({ path: target, fullPage: true });
  console.log(`SCREENSHOT: ${target}`);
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

async function scanAxe(page: Page, label: string, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme });
  // Wait one frame for CSS media variables to repaint cleanly.
  await page.waitForTimeout(50);
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical'
  );
  if (severe.length > 0) {
    console.error(
      `AXE_VIOLATIONS [${scheme}] ${label}:`,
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
  expect(severe, `Axe serious/critical violations on ${label} (${scheme})`).toEqual([]);
}

test.describe('Krikbuzz Live browser verification', () => {
  test('1. Home lists demo match with LIVE badge', async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/#/');
    const matchesSection = page.locator('[aria-label="Matches"]');
    await expect(matchesSection).toBeVisible();
    const demoCard = matchesSection.locator('a[href="#/match/demo"]');
    await expect(demoCard).toBeVisible();
    await expect(demoCard).toContainText(/LIVE/i);

    await assertNoHorizontalOverflow(page, 'home');
    await saveMobileScreenshot(page, testInfo.project.name, 'home.png');
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('2. Match page updates live score and feed within 8 seconds', async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/#/match/demo');
    const scoreboard = page.locator('[aria-label="Scoreboard"] .score-main');
    await expect(scoreboard).toBeVisible();
    const feedRows = page.locator('#panel-live .feed-list > li');
    await expect(feedRows.first()).toBeVisible();

    const initialScoreText = (await scoreboard.textContent()) ?? '';
    const initialFirstRow = (await feedRows.first().textContent()) ?? '';
    const initialCount = await feedRows.count();

    // Wait up to 8.5s for at least 2 new balls: first ball arrives, then a second distinct ball changes the feed again.
    let changes = 0;
    let lastSeenRow = initialFirstRow;
    let sawScoreChange = false;
    await expect
      .poll(
        async () => {
          const currentScore = (await scoreboard.textContent()) ?? '';
          if (currentScore !== initialScoreText) sawScoreChange = true;
          const currentFirst = (await feedRows.first().textContent()) ?? '';
          if (currentFirst && currentFirst !== lastSeenRow) {
            changes += 1;
            lastSeenRow = currentFirst;
          }
          const currentCount = await feedRows.count();
          return (changes >= 2 || currentCount >= initialCount + 2) && (sawScoreChange || currentCount > initialCount);
        },
        { timeout: 8500, intervals: [300] }
      )
      .toBe(true);

    await saveMobileScreenshot(page, testInfo.project.name, 'live.png');
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('3. Tabs support ArrowRight, ArrowLeft, Home, End, and Tab out', async ({ page }) => {
    await page.goto('/#/match/demo');
    const firstTab = page.locator('#tab-live');
    await expect(firstTab).toBeVisible();
    await firstTab.focus();
    await expect(firstTab).toBeFocused();

    // ArrowRight moves sequentially through all 6 tabs and wraps at the end.
    for (let i = 1; i < TABS.length; i++) {
      await page.keyboard.press('ArrowRight');
      const tab = page.locator(`#tab-${TABS[i]}`);
      await expect(tab).toBeFocused();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }

    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#tab-chat')).toBeFocused();
    await expect(page.locator('#tab-chat')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Home');
    await expect(page.locator('#tab-live')).toBeFocused();
    await expect(page.locator('#tab-live')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('End');
    await expect(page.locator('#tab-ask')).toBeFocused();
    await expect(page.locator('#tab-ask')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Tab');
    const focusedInsideTablist = await page.evaluate(() => {
      const el = document.activeElement;
      return Boolean(el && el.closest('[role="tablist"]'));
    });
    expect(focusedInsideTablist).toBe(false);
  });

  test('4. Signed-up user completes Predict, Chat, Ask, and Scorecard flows', async ({
    page
  }, testInfo) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const unique = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    await page.goto('/#/signup');
    await page.fill('#signup-name', 'Playwright Fan');
    await page.fill('#signup-email', `e2e-${unique}@example.com`);
    await page.fill('#signup-password', 'StrongPass123!');
    await page.click('button[type="submit"]');

    await expect(page).toHaveURL(/#\/?$/);
    await expect(page.locator('[aria-label="Matches"]')).toBeVisible();

    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();

    // Predict tab: pick first bucket and verify Locked in (wait if between games briefly).
    await page.click('#tab-predict');
    const pickBtn = page.locator('#panel-predict .predict-btn:not(:disabled)').first();
    await expect(pickBtn).toBeVisible({ timeout: 10000 });
    await pickBtn.click();
    await expect(page.locator('#panel-predict')).toContainText('Locked in', { timeout: 8000 });
    await saveMobileScreenshot(page, testInfo.project.name, 'predict.png');

    // Chat tab: send a clean digit-free message and see it rendered.
    await page.click('#tab-chat');
    const msgText = 'Brilliant timing and clean fielding out there today';
    await page.fill('#chat-input', msgText);
    await page.click('#panel-chat button[type="submit"]');
    await expect(page.locator('[role="log"][aria-label="Chat messages"]')).toContainText(msgText, {
      timeout: 8000
    });
    await saveMobileScreenshot(page, testInfo.project.name, 'chat.png');

    // Ask tab: press a suggestion chip and see a grounded answer.
    await page.click('#tab-ask');
    const chip = page.locator('#panel-ask .ask-chip').first();
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator('#panel-ask')).toContainText('From match data', { timeout: 8000 });
    await saveMobileScreenshot(page, testInfo.project.name, 'ask.png');

    // Scorecard tab: worm chart present and Show data table details toggles.
    await page.click('#tab-scorecard');
    const wormCard = page.locator('[aria-label="Run-rate worm chart"]');
    await expect(wormCard).toBeVisible();
    await expect(wormCard.locator('svg[role="img"]')).toBeVisible();
    const details = wormCard.locator('details.worm-table-details');
    await expect(details).not.toHaveAttribute('open', '');
    await details.locator('summary:has-text("Show data table")').click();
    await expect(details).toHaveAttribute('open', '');
    await saveMobileScreenshot(page, testInfo.project.name, 'scorecard.png');
    await details.locator('summary:has-text("Show data table")').click();
    await expect(details).not.toHaveAttribute('open', '');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('5. Offline scorecard via service worker after initial online reload', async ({
    page,
    context
  }) => {
    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();

    // Wait for service worker activation, then reload once online so controller is attached.
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller)), {
        timeout: 8000
      })
      .toBe(true);

    // Ensure match state is warm in runtime cache before switching offline.
    await page.click('#tab-scorecard');
    await expect(page.locator('#panel-scorecard .card').first()).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect(page.locator('.offline-banner')).toBeVisible({ timeout: 8000 });
    await page.click('#tab-scorecard');
    await expect(page.locator('#panel-scorecard .card').first()).toBeVisible();

    await context.setOffline(false);
    await expect(page.locator('.offline-banner')).toHaveCount(0, { timeout: 8000 });
  });

  test('6. Zero horizontal overflow and zero serious/critical axe issues in light & dark', async ({
    page
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/#/login');
    await expect(page.locator('#login-heading')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'login');
    await scanAxe(page, 'login', 'light');
    await scanAxe(page, 'login', 'dark');

    await page.goto('/#/signup');
    await expect(page.locator('#signup-heading')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'signup');
    await scanAxe(page, 'signup', 'light');
    await scanAxe(page, 'signup', 'dark');

    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();
    for (const tabId of TABS) {
      await page.click(`#tab-${tabId}`);
      await expect(page.locator(`#panel-${tabId}`)).toBeVisible();
      await assertNoHorizontalOverflow(page, `tab-${tabId}`);
      await scanAxe(page, `tab-${tabId}`, 'light');
      await scanAxe(page, `tab-${tabId}`, 'dark');
    }

    expect(pageErrors).toEqual([]);
  });
});
