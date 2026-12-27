/**
 * End-to-end Playwright and axe-core verification for Krikbuzz Live (UI-1B Scorebook theme + Celebrations).
 * Verifies live score/timeline, tabular numerals, Celebrations toggle & synthetic-six canvas, theme defaults, and screenshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(HERE, '..', 'screenshots');
const TABS = ['live', 'scorecard', 'predict', 'leaderboard', 'chat', 'ask'] as const;

async function setThemeAndReload(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    window.localStorage.setItem('krik-theme', t);
  }, theme);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function saveShot(page: Page, name: string, keepScroll = false) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(async (preserve) => {
    if (!preserve) window.scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  }, keepScroll);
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
  await page.waitForTimeout(60);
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

async function setupSyntheticSixRoute(page: Page) {
  await page.routeWebSocket(/\/ws\b/, (ws) => {
    let injected = false;
    let sawCaughtUp = false;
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
}

test.describe('Krikbuzz Live Scorebook browser verification', () => {
  test('1. Default theme stays light under emulated dark, Home lists LIVE demo card, and saves light/dark home shots', async ({
    page
  }, testInfo) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/#/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#F4EEE1');

    const matchesSection = page.locator('[aria-label="Matches"]');
    await expect(matchesSection).toBeVisible();
    const demoCard = matchesSection.locator('a[href="#/match/demo"]');
    await expect(demoCard).toBeVisible();
    await expect(demoCard).toContainText(/LIVE/i);
    await expect(demoCard).toContainText(/Open match centre/i);

    await assertNoHorizontalOverflow(page, 'home-light');
    await saveShot(page, `home-${testInfo.project.name}-light.png`);

    await setThemeAndReload(page, 'dark');
    await expect(demoCard).toBeVisible();
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#14110E');
    await assertNoHorizontalOverflow(page, 'home-dark');
    await saveShot(page, `home-${testInfo.project.name}-dark.png`);

    expect(pageErrors).toEqual([]);
    const nonExpectedConsoleErrors = consoleErrors.filter((e) => !e.includes('422'));
    expect(nonExpectedConsoleErrors).toEqual([]);
  });

  test('2. Live score updates without height shift, digits are tabular, and saves live & scorecard shots', async ({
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

    // Measure rendered tabular widths of 0..9 in var(--font-num).
    await page.evaluate(() => document.fonts.ready);
    const digitWidths = await page.evaluate(() => {
      const div = document.createElement('div');
      div.style.cssText =
        'position:fixed;top:-999px;font-family:var(--font-num);font-size:64px;font-weight:700;font-variant-numeric:tabular-nums;';
      const spans = '0123456789'.split('').map((ch) => {
        const s = document.createElement('span');
        s.style.display = 'inline-block';
        s.textContent = ch;
        div.appendChild(s);
        return s;
      });
      document.body.appendChild(div);
      const out = spans.map((s) => Math.round(s.getBoundingClientRect().width * 100) / 100);
      div.remove();
      return out;
    });
    expect(new Set(digitWidths).size, `Non-tabular digits: ${JSON.stringify(digitWidths)}`).toBe(1);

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

    await saveShot(page, `live-${testInfo.project.name}-light.png`);
    await page.click('#tab-scorecard');
    await expect(page.locator('[aria-label="Run-rate worm chart"] svg[role="img"]')).toBeVisible();
    await saveShot(page, `scorecard-${testInfo.project.name}-light.png`);

    await setThemeAndReload(page, 'dark');
    await expect(feedRows.first()).toBeVisible();
    await saveShot(page, `live-${testInfo.project.name}-dark.png`);
    await page.click('#tab-scorecard');
    await expect(page.locator('[aria-label="Run-rate worm chart"] svg[role="img"]')).toBeVisible();
    await saveShot(page, `scorecard-${testInfo.project.name}-dark.png`);

    expect(pageErrors).toEqual([]);
    const nonExpectedConsoleErrors = consoleErrors.filter((e) => !e.includes('422'));
    expect(nonExpectedConsoleErrors).toEqual([]);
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

  test('4. Menu keyboard focus, Dark/Light & Celebrations switch persistence, no canvas when off, and mini scorebar work', async ({
    page
  }, testInfo) => {
    await page.goto('/#/match/demo');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();
    await expect(page.locator('canvas.fx-canvas')).toHaveCount(1);

    const trigger = page.locator('.ui-menu-trigger');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const popover = page.locator('.menu-popover');
    await expect(popover).toBeVisible();

    await saveShot(page, `menu-${testInfo.project.name}-light.png`);

    // Turn Celebrations off -> canvas must be removed immediately and stay absent after reload.
    const fxSwitch = popover.getByRole('switch', { name: /Celebrations/i });
    await expect(fxSwitch).toHaveAttribute('aria-checked', 'true');
    await fxSwitch.click();
    await expect(fxSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('canvas.fx-canvas')).toHaveCount(0);

    // Switch theme to Dark inside menu -> data-theme='dark', meta=#14110E, persists on reload.
    await popover.getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#14110E');

    await saveShot(page, `menu-${testInfo.project.name}-dark.png`);

    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#14110E');
    await expect(page.locator('[aria-label="Scoreboard"]')).toBeVisible();
    await expect(page.locator('canvas.fx-canvas')).toHaveCount(0);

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
    await expect
      .poll(
        async () => {
          const locked = await predictPanel
            .getByText('Locked in')
            .isVisible()
            .catch(() => false);
          if (locked) return true;
          if (await pickBtn.isVisible().catch(() => false)) {
            await pickBtn.click().catch(() => undefined);
          }
          return await predictPanel
            .getByText('Locked in')
            .isVisible()
            .catch(() => false);
        },
        { timeout: 10000, intervals: [400, 600, 800] }
      )
      .toBe(true);

    await page.click('#tab-chat');
    const blockedText = 'you are a fucking idiot';
    await page.fill('#chat-input', blockedText);
    await page.click('#panel-chat button[type="submit"]');
    const inlineNote = page.locator('#chat-inline-note');
    await expect(inlineNote).toContainText('Your message was blocked', { timeout: 8000 });
    await expect(page.locator('#chat-input')).toHaveValue(blockedText);
    await expect(page.locator('[role="log"][aria-label="Chat messages"]')).not.toContainText(
      blockedText
    );
    await expect(page.locator('#panel-chat').getByRole('button', { name: /Retry/ })).toHaveCount(0);

    const msgText = 'Brilliant timing and clean fielding out there today';
    await page.fill('#chat-input', msgText);
    await expect(inlineNote).toHaveCount(0);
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
    const nonExpectedConsoleErrors = consoleErrors.filter((e) => !e.includes('422'));
    expect(nonExpectedConsoleErrors).toEqual([]);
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

  for (const theme of ['light', 'dark'] as const) {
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

  for (const theme of ['light', 'dark'] as const) {
    test(`8. Synthetic live SIX triggers mid-celebration capture (~700ms) and hides cleanly within 3.2s (${theme})`, async ({
      page
    }, testInfo) => {
      if (theme === 'dark') {
        await page.addInitScript(() => {
          window.localStorage.setItem('krik-theme', 'dark');
        });
      }
      await setupSyntheticSixRoute(page);
      await page.goto('/#/match/demo');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const burst = page.locator('.moment-burst');
      await expect(burst).toBeVisible({ timeout: 10000 });
      await expect(burst).toContainText('SIX!');
      await page.waitForTimeout(700);
      await saveShot(page, `celebration-${testInfo.project.name}-${theme}.png`);
      await expect(burst).toHaveCount(0, { timeout: 3200 });
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`9. Chat blocked restore and Not sent Retry/Edit/Discard pass axe, 360px overflow, and screenshots (${theme})`, async ({
      page
    }, testInfo) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      if (theme === 'dark') {
        await page.addInitScript(() => {
          window.localStorage.setItem('krik-theme', 'dark');
        });
      }

      const unique = `chatfx-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      await page.goto('/#/signup');
      await page.fill('#signup-name', 'Chat Recovery Fan');
      await page.fill('#signup-email', `${unique}@example.com`);
      await page.fill('#signup-password', 'StrongPass123!');
      await page.click('button[type="submit"]');
      await expect(page).toHaveURL(/#\/?$/);

      await page.goto('/#/match/demo');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.click('#tab-chat');

      const blockedMsg = 'you are a fucking idiot';
      await page.fill('#chat-input', blockedMsg);
      await page.click('#panel-chat button[type="submit"]');
      await expect(page.locator('#chat-inline-note')).toContainText('Your message was blocked', {
        timeout: 8000
      });
      await expect(page.locator('#chat-input')).toHaveValue(blockedMsg);
      await assertNoHorizontalOverflow(page, `chat-blocked-${testInfo.project.name}-${theme}`);
      await scanAxe(page, 'Chat blocked note', theme);
      await saveShot(page, `chat-blocked-${testInfo.project.name}-${theme}.png`, true);

      // Clear inline note and simulate a transient 503 failure -> Not sent bubble with Retry/Edit/Discard
      await page.fill('#chat-input', '');
      let interceptOnce = true;
      await page.route('**/api/matches/demo/chat', async (route) => {
        if (route.request().method() === 'POST' && interceptOnce) {
          interceptOnce = false;
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              error: {
                code: 'MODERATION_UNAVAILABLE',
                message: 'Chat is checking messages, please try again in a moment.'
              }
            })
          });
          return;
        }
        await route.continue();
      });

      const transientMsg = 'Checking retry edit and discard flow';
      await page.fill('#chat-input', transientMsg);
      await page.click('#panel-chat button[type="submit"]');

      const failedBubble = page.locator('.chat-item-failed');
      await expect(failedBubble).toContainText('Not sent', { timeout: 8000 });
      await expect(failedBubble.getByRole('button', { name: /Retry sending:/ })).toBeVisible();
      await expect(failedBubble.getByRole('button', { name: /Edit unsent message:/ })).toBeVisible();
      await expect(failedBubble.getByRole('button', { name: /Discard unsent message:/ })).toBeVisible();

      await assertNoHorizontalOverflow(page, `chat-notsent-${testInfo.project.name}-${theme}`);
      await scanAxe(page, 'Chat not sent bubble', theme);
      await saveShot(page, `chat-notsent-${testInfo.project.name}-${theme}.png`, true);

      // Verify Edit removes bubble and puts text back into textarea cleanly
      await failedBubble.getByRole('button', { name: /Edit unsent message:/ }).click();
      await expect(page.locator('.chat-item-failed')).toHaveCount(0);
      await expect(page.locator('#chat-input')).toHaveValue(transientMsg);

      expect(pageErrors).toEqual([]);
    });
  }
});
