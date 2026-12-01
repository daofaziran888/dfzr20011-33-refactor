import { chromium } from 'playwright'

const WEB = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, locale: 'zh-CN' })
const page = await context.newPage()
page.on('console', (m) => console.log('[console]', m.type(), m.text().slice(0, 300)))
page.on('pageerror', (e) => console.log('[pageerror]', e.message))

await page.goto(`${WEB}/photo`, { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-testid="open-create"]')
await page.evaluate(async () => {
  const regs = await navigator.serviceWorker?.getRegistrations?.() ?? []
  await Promise.all(regs.map((r) => r.unregister()))
})
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-testid="open-create"]')

await context.setOffline(true)
await page.waitForSelector('[data-testid="offline-indicator"]', { timeout: 10000 })
console.log('badge text:', await page.locator('[data-testid=offline-indicator]').innerText())

await page.click('[data-testid="open-create"]')
await page.waitForSelector('[data-testid="create-modal"]')
const inputInfo = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid^="create-"]')].map((el) => ({ testid: el.getAttribute('data-testid'), tag: el.tagName, type: el.type })))
console.log('create controls:', JSON.stringify(inputInfo, null, 1))

await page.fill('[data-testid="create-拍摄位置"]', '岸边A拍摄点')
await page.fill('[data-testid="create-拍摄时间"]', '2026-12-01')
await page.fill('[data-testid="create-图片描述"]', 'A 同一张岸边影像记录')
const vals = await page.evaluate(() => {
  const get = (t) => document.querySelector(`[data-testid="${t}"]`)?.value
  return { loc: get('create-拍摄位置'), time: get('create-拍摄时间'), desc: get('create-图片描述') }
})
console.log('filled values:', JSON.stringify(vals))

await page.click('[data-testid="submit-create"]')
await sleep(1500)
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

const state = await page.evaluate(() => ({
  ledgerRaw: localStorage.getItem('watershed_patrol_offline_queue'),
  statusRaw: localStorage.getItem('watershed_patrol_sync_status'),
  footer: document.querySelector('[data-testid=page-message]')?.textContent ?? null,
  modalOpen: !!document.querySelector('[data-testid=create-modal]'),
  panelExists: !!document.querySelector('[data-testid=offline-ledger]'),
  itemCount: document.querySelectorAll('[data-testid^="ledger-item-"]').length,
  titleTexts: [...document.querySelectorAll('[data-testid^="ledger-title-"]')].map((e) => e.textContent),
  bodyHasPrompt: document.body.innerText.includes('已暂存至离线队列'),
}))
console.log('STATE:', JSON.stringify(state, null, 2))
await page.screenshot({ path: '/workspace/verify-e2e/debug-create.png', fullPage: true })
await browser.close()
