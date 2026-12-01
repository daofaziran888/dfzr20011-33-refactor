import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const context = await browser.newContext()
const page = await context.newPage()
await page.goto('http://127.0.0.1:5173/photo', { waitUntil: 'domcontentloaded' })

await context.route('**/api/offline/sync**', async (route) => {
  const req = route.request
  console.log('ctor:', req.constructor?.name)
  console.log('proto methods:', Object.getOwnPropertyNames(Object.getPrototypeOf(req)).filter((n) => !n.startsWith('_')).join(','))
  console.log('typeof url:', typeof req.url, '| url value:', String(req.url).slice(0, 80))
  console.log('typeof postDataJSON:', typeof req.postDataJSON, '| postData typeof:', typeof req.postData)
  try {
    const pd = req.postData ? req.postData() : null
    console.log('postData:', (pd || '').slice(0, 150))
  } catch (e) { console.log('postData() threw:', e.message) }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
})

await page.evaluate(async () => {
  await fetch('/api/offline/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch: [{ _client_key: 'k1' }] }),
  })
})
await sleep(500)
await browser.close()
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
