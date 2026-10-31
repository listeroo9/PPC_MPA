import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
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
  await page.goto('http://localhost:5173/dashboard', { waitUntil: 'networkidle', timeout: 20000 });
  const trigger = await page.$('[data-testid="mobile-menu-trigger"]');
  console.log('trigger exists:', !!trigger);
  const storageValue = await page.evaluate(() => window.localStorage.getItem('mpa_user'));
  console.log('localStorage mpa_user length:', storageValue?.length ?? 0);
  const url = page.url();
  console.log('page url:', url);
  const title = await page.title();
  console.log('page title:', title);
  const loginFormExists = await page.$('form') !== null;
  console.log('form exists:', loginFormExists);
  await browser.close();
})();
