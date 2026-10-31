import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    window.localStorage.setItem(
      'mpa_user',
      JSON.stringify({
        id: '2',
        email: 'staff@puertoprincesampa.gov',
        name: 'Carlos Rivera',
        role: 'staff',
        avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&h=150&fit=crop',
      })
    );
  });
  const page = await context.newPage();
  try {
    await page.goto('http://localhost:5173/dashboard', { waitUntil: 'networkidle', timeout: 20000 });

    // Open mobile menu via hamburger button in mobile header
    await page.waitForTimeout(500);
    await page.click('[data-testid="mobile-menu-trigger"]');

    // Wait for navigation sheet to appear
    await page.waitForSelector('text=Navigation', { timeout: 3000 });

    // Find the scrollable area inside the sheet
    const scrollArea = await page.$('[class*="overflow-y-auto"]');
    let signOutVisible = await page.isVisible('[data-testid="mobile-signout-button"]');

    if (!signOutVisible && scrollArea) {
      // Scroll to bottom to reveal sign out
      await scrollArea.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(200);
      signOutVisible = await page.isVisible('text=Sign Out');
    }

    console.log('SignOut visible:', signOutVisible);

    // Basic swipe test: close the drawer by sending touch events inside the open sheet
    await page.waitForTimeout(200);
    try {
      await page.dispatchEvent('text=Navigation', 'touchstart', {
        touches: [{ identifier: 1, clientX: 220, clientY: 200, screenX: 220, screenY: 200, pageX: 220, pageY: 200 }],
        changedTouches: [{ identifier: 1, clientX: 220, clientY: 200, screenX: 220, screenY: 200, pageX: 220, pageY: 200 }],
        bubbles: true,
        cancelable: true,
      });
      await page.waitForTimeout(50);
      await page.dispatchEvent('text=Navigation', 'touchend', {
        touches: [],
        changedTouches: [{ identifier: 1, clientX: 40, clientY: 200, screenX: 40, screenY: 200, pageX: 40, pageY: 200 }],
        bubbles: true,
        cancelable: true,
      });
    } catch (err) {
      // ignore
    }

    const navPresentAfterSwipe = await page.isVisible('text=Navigation');
    console.log('Navigation present after swipe close:', navPresentAfterSwipe);

    // Reopen menu to click sign out if available
    if (signOutVisible) {
      await page.click('[data-testid="mobile-menu-trigger"]');
      await page.waitForSelector('text=Navigation', { timeout: 3000 });
      await page.click('[data-testid="mobile-signout-button"]');
      try {
        await page.waitForURL('**/login', { timeout: 3000 });
      } catch (e) {
        // ignore timeout
      }
      console.log('After sign out URL:', page.url());
    }

    await browser.close();
    process.exit(0);
  } catch (err) {
    console.error('Test error:', err);
    await browser.close();
    process.exit(1);
  }
})();
