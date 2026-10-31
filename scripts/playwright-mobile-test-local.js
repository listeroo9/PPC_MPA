import fs from 'fs';
import { chromium } from 'playwright';

(async () => {
  // Try common Chrome locations on Windows
  const candidates = [
    process.env.CHROME,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);

  const exe = candidates.find((p) => p && fs.existsSync(p));

  if (!exe) {
    console.error('No local Chrome executable found. Set CHROME env var to the path of chrome.exe');
    process.exit(2);
  }

  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded', timeout: 10000 });

    await page.waitForTimeout(500);
    await page.click('.lg\\:hidden button.h-9').catch(() => {});
    await page.waitForSelector('text=Navigation', { timeout: 3000 }).catch(() => {});

    const scrollArea = await page.$('[class*="overflow-y-auto"]');
    let signOutVisible = await page.isVisible('text=Sign Out').catch(() => false);

    if (!signOutVisible && scrollArea) {
      await scrollArea.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(200);
      signOutVisible = await page.isVisible('text=Sign Out').catch(() => false);
    }

    console.log('SignOut visible:', signOutVisible);

    if (signOutVisible) {
      await page.click('text=Sign Out').catch(() => {});
      try { await page.waitForURL('**/login', { timeout: 3000 }); } catch (e) {}
      console.log('After sign out URL:', page.url());
    }

    // Attempt swipe gesture via mouse drag as fallback
    try {
      await page.mouse.move(5, 200);
      await page.mouse.down();
      await page.mouse.move(200, 200, { steps: 10 });
      await page.mouse.up();
    } catch (err) {}

    const navPresent = await page.isVisible('text=Navigation').catch(() => false);
    console.log('Navigation present after swipe:', navPresent);

    await browser.close();
    process.exit(0);
  } catch (err) {
    console.error('Test error:', err);
    await browser.close();
    process.exit(1);
  }
})();
