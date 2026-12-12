import { chromium } from 'playwright'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const errors = []
const origin = 'https://hublo.test'

async function checkLayout(page, width) {
  const dimensions = await page.evaluate(async () => {
    await document.fonts.ready
    const title = document.querySelector('h1')
    const lines = Math.round(title.offsetHeight / parseFloat(getComputedStyle(title).lineHeight))
    return { width: document.documentElement.scrollWidth, lines }
  })
  assert.deepEqual(dimensions, { width, lines: 2 })
}

async function checkInteractions(page, width) {
  if (width === 390) {
    await page.click('.menu-toggle')
    await page.keyboard.press('Escape')
    assert.equal(await page.isVisible('nav'), false)
    await page.click('.menu-toggle')
  }
  await page.click('nav a[href="#ozellikler"]')
  assert.equal(new URL(page.url()).hash, '#ozellikler')
  for (const kind of ['desktop', 'docker', 'usage', 'terminal', 'settings', 'files']) {
    await page.click(`[data-screen="${kind}"]`)
    const preview = page.locator('.preview img')
    await preview.evaluate(img => img.decode())
    assert.ok((await preview.getAttribute('src')).includes(kind + '-tr.webp'))
  }
  await page.click('.preview')
  const frame = page.frameLocator('iframe')
  await frame.getByRole('dialog').first().waitFor()
  assert.equal(await frame.locator('html').getAttribute('lang'), 'tr')
  assert.match(await frame.locator('body').innerText(), /Dosyalar/)
  await page.click('.close')
  await page.locator('iframe').waitFor({ state: 'detached' })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.click('.copy')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.textContent('pre code'))
  await page.locator('summary').first().click()
  assert.ok(await page.locator('details p').first().isVisible())
}

try {
  for (const width of [320, 390, 560, 561, 820, 1024, 1280, 1440, 1920]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 1280 ? 720 : 900 },
      reducedMotion: 'reduce',
    })
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(10000)
    // Serve only the build output. A working demo should never need a real Hublo server.
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        errors.push(url.href)
        return route.abort()
      }
      return route.fulfill({ path: resolve('dist' + url.pathname) })
    })
    await page.goto(origin + '/index.html')
    assert.equal(await page.getAttribute('html', 'lang'), 'en')
    assert.match(await page.locator('h1').innerText(), /One desktop for/)
    assert.match(await page.getAttribute('.preview img', 'src'), /desktop-en\.webp$/)
    await checkLayout(page, width)
    await page.click('.language-toggle')
    await page.click('button[lang="tr"]')
    assert.equal(await page.getAttribute('html', 'lang'), 'tr')
    await checkLayout(page, width)
    if (width === 390 || width === 1440) await checkInteractions(page, width)
    await page.reload()
    assert.equal(await page.getAttribute('html', 'lang'), 'tr')
    await page.click('.language-toggle')
    await page.click('button[lang="en"]')
    await checkLayout(page, width)
    assert.equal(await page.getAttribute('html', 'lang'), 'en')
    if (width === 390 || width === 1440) {
      await page.reload()
      await page.click('.secondary')
      const frame = page.frameLocator('iframe')
      await frame.locator('main h1').waitFor()
      assert.equal(await frame.locator('html').getAttribute('lang'), 'en')
      assert.match(await frame.locator('main h1').textContent(), /^Good /)
      await frame.locator('main').getByText('CPU', { exact: true }).click()
      await frame.getByRole('dialog').first().waitFor()
      await page.click('.close')
    }
    await page.close()
    console.log('Passed at ' + width + 'px')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
