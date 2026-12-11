import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const browser = await chromium.launch({executablePath: process.env.CHROME_PATH})
try {
  for (const lang of ['tr','en']) {
    for (const screen of ['desktop','files','docker','usage','terminal','settings']) {
      const page = await browser.newPage({viewport:{width:1280,height:800}, deviceScaleFactor:1.5})
      await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin !== 'https://hublo.test') return route.abort()
        return route.fulfill({path:resolve('public'+url.pathname)})
      })
      if (screen === 'desktop') {
        // Populate the five-minute charts from the demo metrics before taking a shot.
        await page.addInitScript(() => {
          const start = new Date(2026, 8, 12, 9, 36).getTime()
          window.Date = class extends Date {
            static now() { return start + performance.now() * 64 }
            constructor(...args) { super(...(args.length ? args : [Date.now()])) }
          }
          const interval = window.setInterval
          window.setInterval = (fn, ms, ...args) => interval(fn, ms === 2000 ? 140 : ms, ...args)
        })
      }
      await page.goto(`https://hublo.test/demo/index.html?lang=${lang}#${screen}`)
      if (screen !== 'desktop') await page.locator('[role=dialog]').first().waitFor()
      await page.locator('main h1').waitFor({state:'attached'})
      await page.waitForTimeout(screen === 'desktop' ? 5200 : 2300)
      const input = await page.screenshot()
      await page.close()
      execFileSync('magick',['png:-','-quality','91','public/images/'+screen+'-'+lang+'.webp'],{input})
    }
  }
} finally { await browser.close() }
