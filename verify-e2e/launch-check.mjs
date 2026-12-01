import { chromium } from 'playwright'
try {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage()
  await page.goto('about:blank')
  console.log('browser launched OK, ua:', await browser.version())
  await browser.close()
} catch (e) {
  console.error('LAUNCH FAILED:', e.message.split('\n').slice(0, 6).join('\n'))
  process.exit(1)
}
