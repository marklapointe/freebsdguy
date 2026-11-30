/**
 * RSS feed surface — endpoint, footer discovery, and XML shape.
 * Falsifiable: remove GET /rss.xml and these fail for the right reason.
 */
import { test, expect } from '@playwright/test';

test.describe('RSS feed', () => {
  test('GET /rss.xml is application/rss+xml with a channel', async ({ request }) => {
    const res = await request.get('/rss.xml');
    expect(res.status(), await res.text()).toBe(200);
    const ct = res.headers()['content-type'] || '';
    expect(ct).toMatch(/application\/rss\+xml/);
    const body = await res.text();
    expect(body).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(body).toContain('<rss version="2.0"');
    expect(body).toContain('<channel>');
    expect(body).toContain('<generator>MDWeb</generator>');
    expect(body).toContain('rel="self" type="application/rss+xml"');
    // Items are optional: a site with no posts still has a valid channel.
    if (body.includes('<item>')) {
      expect(body).toMatch(/<link>https?:\/\/[^<]+\/post\/[^<]+<\/link>/);
      expect(body).not.toMatch(/<author>(?!\s*[^\s@]+@)[^<]*<\/author>/);
    }
  });

  test('the feed parses as XML', async ({ page, request }) => {
    const body = await (await request.get('/rss.xml')).text();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const result = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      return {
        errors: doc.getElementsByTagName('parsererror').length,
        root: doc.documentElement.nodeName,
        channels: doc.getElementsByTagName('channel').length
      };
    }, body);
    expect(result).toEqual({ errors: 0, root: 'rss', channels: 1 });
  });

  test('the served home page advertises the feed in its head', async ({ request }) => {
    const html = await (await request.get('/')).text();
    const links = html.match(/<link rel="alternate" type="application\/rss\+xml"[^>]*>/g) || [];
    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/href="https?:\/\/[^"]+\/rss\.xml"/);
  });

  test('footer exposes an RSS link that reaches the feed', async ({ page, request }) => {
    // Force a footer-visible config so the link is always exercised, whatever the site's own config is.
    await page.route('**/api/config', async route => {
      const response = await route.fetch();
      const cfg = await response.json();
      const headers = { ...response.headers() };
      delete headers['content-length'];
      cfg.footer = { ...cfg.footer, show: true, copyrightText: cfg.footer?.copyrightText || 'Copyright test' };
      await route.fulfill({ status: response.status(), headers, json: cfg });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const footer = page.getByTestId('site-footer');
    await expect(footer).toBeVisible({ timeout: 15000 });
    const rss = footer.getByTestId('footer-rss').locator('a');
    await expect(rss).toBeVisible();
    await expect(rss).toHaveAttribute('href', '/rss.xml');
    await expect(rss).toHaveText('RSS feed');

    const [feedResponse] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/rss.xml') && r.request().method() === 'GET'),
      rss.click()
    ]);
    expect(feedResponse.status()).toBe(200);
    expect(feedResponse.headers()['content-type'] || '').toMatch(/application\/rss\+xml|xml/);
  });
});
