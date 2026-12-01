import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const context = await browser.newContext()
const page = await context.newPage()
await page.goto('http://127.0.0.1:5173/photo', { waitUntil: 'domcontentloaded' })

await context.route('**/api/offline/sync**', async (route) => {
  const req = route.request
  console.log('HANDLER called:', req.method, req.url())
  console.log('postData() type:', typeof req.postData(), 'len:', req.postData()?.length)
  console.log('postData raw:', (req.postData() || '').slice(0, 200))
  try {
    const j = req.postDataJSON()
    console.log('postDataJSON keys:', Object.keys(j || {}), 'batch len:', j?.batch?.length)
  } catch (e) {
    console.log('postDataJSON threw:', e.message)
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
})

const result = await page.evaluate(async () => {
  const r = await fetch('/api/offline/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch: [{ _client_key: 'k1', '拍摄位置': '岸边A拍摄点' }] }),
  })
  return await r.json()
})
console.log('page fetch result:', result)
await browser.close()
