/**
 * End-to-end Playwright and axe-core accessibility tests for Krikbuzz Live (UI-1 redesign).
 * Covers live updates, theme persistence, keyboard tabs & menu, flows, offline SW, layout stability, and screenshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(HERE, '..', 'screenshots');
const TABS = ['live', 'scorecard', 'predict', 'leaderboard', 'chat', 'ask'] as const;

async function setThemeAndReload(page: Page, theme: 'dark' | 'light') {
  await page.evaluate((t) => {
    window.localStorage.setItem('krik-theme', t);
  }, theme);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function saveShot(page: Page, name: string) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  });
  await page.waitForTimeout(120);
  const target = path.join(SCREENSHOT_DIR, name);
  try {
    await page.screenshot({ path: target, fullPage: true });
  } catch {
    await page.waitForTimeout(250);
    await page.screenshot({ path: target, fullPage: false });
  }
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

async function scanAxe(page: Page, label: string, theme: 'light' | 'dark') {
  await page.waitForTimeout(50);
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

test.describe('Krikbuzz Live browser verification', () => {
  test('1. Home lists demo match with LIVE badge and captures dark/light home screenshots', async ({
    page
  }, testInfo) => {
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
    await expect(demoCard).toContainText(/Open match centre/i);

    await assertNoHorizontalOverflow(page, 'home-dark');
    await saveShot(page, `home-${testInfo.project.name}-dark.png`);

    await setThemeAndReload(page, 'light');
    await expect(demoCard).toBeVisible();
    await assertNoHorizontalOverflow(page, 'home-light');
    await saveShot(page, `home-${testInfo.project.name}-light.png`);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('2. Match page updates live score cleanly with zero score-area shift and captures screenshots', async ({
    page
  }, testInfo) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/#/match/demo');
    const scoreboard = page.locator('[aria-label="Scoreboard"] .score-main');
    const scoreLine = page.locator('.hero-score-line');
    await expect(scoreboard).toBeVisible();
    const feedRows = page.locator('#panel-live .feed-list > li');
    await expect(feedRows.first()).toBeVisible();

    const bodyText = await page.locator('main').innerText();
    expect(bodyText).not.toContain('Notifications are blocked');

    const beforeScoreLineBox = await scoreLine.boundingBox();
    expect(beforeScoreLineBox).not.toBeNull();

    const initialScoreText = (await scoreboard.textContent()) ?? '';
    const initialFirstRow = (await feedRows.first().textContent()) ?? '';
    const initialCount = await feedRows.count();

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
          return (
            (changes >= 2 || currentCount >= initialCount + 2) &&
            (sawScoreChange || currentCount > initialCount)
          );
        },
        { timeout: 8500, intervals: [300] }
      )
      .toBe(true);

    const afterScoreLineBox = await scoreLine.boundingBox();
    expect(afterScoreLineBox).not.toBeNull();
    expect(Math.abs(afterScoreLineBox!.height - beforeScoreLineBox!.height)).toBeLessThanOrEqual(1);

    await saveShot(page, `live-${testInfo.project.name}-dark.png`);
    await setThemeAndReload(page, 'light');
    await expect(feedRows.first()).toBeVisible();
    await saveShot(page, `live-${testInfo.project.name}-light.png`);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('3. Tabs support keyboard nav, auto-scroll active tab, and show desktop two-column layout', async ({
    page
  }, testInfo) => {
    await page.goto('/#/match/demo');
    const firstTab = page.locator('#tab-live');
    await expect(firstTab).toBeVisible();

    if (testInfo.project.name === 'desktop') {
      const heroBox = await page.locator('[aria-label="Scoreboard"]').boundingBox();
      const panelBox = await page.locator('#panel-live').boundingBox();
      expect(heroBox).not.toBeNull();
      expect(panelBox).not.toBeNull();
      expect(heroBox!.x + heroBox!.width).toBeLessThan(panelBox!.x);
    }

    await firstTab.focus();
    await expect(firstTab).toBeFocused();

    for (let i = 1; i < TABS.length; i++) {
      await page.keyboard.press('ArrowRight');
      const tab = page.locator(`#tab-${TABS[i]}`);
      await expect(tab).toBeFocused();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }

    if (testInfo.project.name === 'mobile') {
      const askBox = await page.locator('#tab-ask').boundingBox();
      expect(askBox).not.toBeNull();
      expect(askBox!.x).toBeGreaterThanOrEqual(0);
      expect(askBox!.x + askBox!.width).toBeLessThanOrEqual(360);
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

  test('4. Menu keyboard focus, theme toggle persistence, and mobile mini scorebar work', async ({
    page
  }, testInfo) => {
    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();

    const trigger = page.locator('.ui-menu-trigger');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const popover = page.locator('.menu-popover');
    await expect(popover).toBeVisible();

    await saveShot(page, `menu-${testInfo.project.name}-dark.png`);

    // Switch theme to Light inside the menu, reload, verify persistence + meta theme-color.
    await popover.getByRole('radio', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#F3F6FB');

    await saveShot(page, `menu-${testInfo.project.name}-light.png`);

    // Keyboard Escape closes menu and restores focus to trigger.
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#F3F6FB');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();

    if (testInfo.project.name === 'mobile') {
      await expect(page.locator('.mini-scorebar')).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 900));
      const mini = page.locator('.mini-scorebar');
      await expect(mini).toBeVisible({ timeout: 5000 });
      await expect(mini).toHaveAttribute('aria-hidden', 'true');
    }
  });

  test('5. Signed-up user completes Predict, Chat, Ask, and Scorecard flows', async ({ page }) => {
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

    await page.click('#tab-predict');
    const predictPanel = page.locator('#panel-predict');
    const pickBtn = predictPanel.locator('.predict-btn:not(:disabled)').first();
    await expect(pickBtn).toBeVisible({ timeout: 10000 });
    await pickBtn.click();
    // If the click raced with the last ball locking that over, retry once on the newly opened over.
    const lockedImmediately = await predictPanel
      .getByText('Locked in')
      .isVisible()
      .catch(() => false);
    if (!lockedImmediately) {
      await page.waitForTimeout(300);
      if (
        !(await predictPanel.getByText('Locked in').isVisible().catch(() => false)) &&
        (await pickBtn.isVisible().catch(() => false))
      ) {
        await pickBtn.click();
      }
    }
    await expect(predictPanel).toContainText('Locked in', { timeout: 8000 });

    await page.click('#tab-chat');
    const msgText = 'Brilliant timing and clean fielding out there today';
    await page.fill('#chat-input', msgText);
    await page.click('#panel-chat button[type="submit"]');
    await expect(page.locator('[role="log"][aria-label="Chat messages"]')).toContainText(msgText, {
      timeout: 8000
    });

    await page.click('#tab-ask');
    const chip = page.locator('#panel-ask .ask-chip').first();
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator('#panel-ask')).toContainText('From match data', { timeout: 8000 });

    await page.click('#tab-scorecard');
    const wormCard = page.locator('[aria-label="Run-rate worm chart"]');
    await expect(wormCard).toBeVisible();
    await expect(wormCard.locator('svg[role="img"]')).toBeVisible();
    const details = wormCard.locator('details.worm-table-details');
    await expect(details).not.toHaveAttribute('open', '');
    await details.locator('summary:has-text("Show data table")').click();
    await expect(details).toHaveAttribute('open', '');
    await details.locator('summary:has-text("Show data table")').click();
    await expect(details).not.toHaveAttribute('open', '');

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('6. Offline scorecard via service worker after initial online reload', async ({
    page,
    context
  }) => {
    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();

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

  for (const theme of ['dark', 'light'] as const) {
    test(`7. Zero horizontal overflow and zero serious/critical axe issues in ${theme} mode`, async ({
      page
    }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto('/#/');
      await setThemeAndReload(page, theme);
      await expect(page.locator('[aria-label="Matches"] a[href="#/match/demo"]')).toBeVisible();
      await assertNoHorizontalOverflow(page, `home-${theme}`);
      await scanAxe(page, 'home', theme);

      await page.goto('/#/login');
      await expect(page.locator('#login-heading')).toBeVisible();
      await assertNoHorizontalOverflow(page, `login-${theme}`);
      await scanAxe(page, 'login', theme);

      await page.goto('/#/signup');
      await expect(page.locator('#signup-heading')).toBeVisible();
      await assertNoHorizontalOverflow(page, `signup-${theme}`);
      await scanAxe(page, 'signup', theme);

      await page.goto('/#/match/demo');
      await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();
      for (const tabId of TABS) {
        await page.click(`#tab-${tabId}`);
        await expect(page.locator(`#panel-${tabId}`)).toBeVisible();
        await assertNoHorizontalOverflow(page, `tab-${tabId}-${theme}`);
        await scanAxe(page, `tab-${tabId}`, theme);
      }

      expect(pageErrors).toEqual([]);
    });
  }

  test('8. Synthetic live SIX overlay appears and auto-hides within 3.2s while real balls keep arriving', async ({
    page
  }) => {
    let injected = false;
    let sawCaughtUp = false;

    await page.routeWebSocket(/\/ws\b/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((msg) => server.send(msg));
      server.onMessage((msg) => {
        ws.send(msg);
        if (typeof msg !== 'string') return;
        try {
          const parsed = JSON.parse(msg) as Record<string, unknown>;
          if (parsed.type === 'caught_up') {
            sawCaughtUp = true;
            return;
          }
          if (sawCaughtUp && !injected && parsed.type === 'ball') {
            injected = true;
            const currentScore = (parsed.score as {
              runs: number;
              wickets: number;
              legalBalls: number;
              overs: string;
            }) ?? { runs: 0, wickets: 0, legalBalls: 1, overs: '0.1' };
            const nextLegal = currentScore.legalBalls + 1;
            const synthetic = {
              ...parsed,
              seq: Number(parsed.seq) + 1,
              delivery: Number(parsed.delivery) + 1,
              legal: true,
              runsBat: 6,
              extraType: null,
              extraRuns: 0,
              totalRuns: 6,
              wicket: false,
              wicketKind: null,
              playerOut: null,
              commentary: null,
              commentarySource: null,
              emittedAt: Date.now(),
              score: {
                runs: currentScore.runs + 6,
                wickets: currentScore.wickets,
                legalBalls: nextLegal,
                overs: `${Math.floor(nextLegal / 6)}.${nextLegal % 6}`
              }
            };
            setTimeout(() => {
              ws.send(JSON.stringify(synthetic));
            }, 150);
          }
        } catch {
          // Ignore non-JSON frames.
        }
      });
    });

    await page.goto('/#/match/demo');
    const burst = page.locator('.moment-burst');
    await expect(burst).toBeVisible({ timeout: 10000 });
    await expect(burst).toContainText('SIX!');
    // Must auto-dismiss well before 3.2s even while real simulator deliveries arrive.
    await expect(burst).toHaveCount(0, { timeout: 3200 });
  });
});
