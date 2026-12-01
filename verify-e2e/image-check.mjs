import { chromium } from 'playwright'
import { writeFileSync } from 'node:fs'

// 1x1 红色 PNG
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
writeFileSync('/workspace/verify-e2e/pixel.png', Buffer.from(pngB64, 'base64'))

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' })
const page = await context.newPage()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))

await page.goto('http://127.0.0.1:5173/photo', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-testid="open-create"]')
await context.setOffline(true)
await page.waitForSelector('[data-testid="offline-indicator"]')

await page.click('[data-testid="open-create"]')
await page.waitForSelector('[data-testid="create-modal"]')
await page.fill('[data-testid="create-拍摄位置"]', '岸边影像带图A')
await page.fill('[data-testid="create-拍摄时间"]', '2026-12-01')
await page.fill('[data-testid="create-图片描述"]', '带现场画面的影像')
await page.setInputFiles('[data-testid="create-photo-file"]', '/workspace/verify-e2e/pixel.png')
await page.waitForSelector('[data-testid="create-photo-preview"]')
const previewSrc = await page.getAttribute('[data-testid="create-photo-preview"]', 'src')
console.log('modal preview is dataURL:', String(previewSrc).startsWith('data:image/png'), 'len=', previewSrc.length)

await page.click('[data-testid="submit-create"]')
await page.waitForSelector('[data-testid^="ledger-image-"]', { timeout: 10000 })
const thumbSrc = await page.locator('[data-testid^="ledger-image-"]').getAttribute('src')
console.log('ledger thumbnail rendered from dataURL:', String(thumbSrc).startsWith('data:image/png'))

// 恢复在线后整页重载（模拟手机退出后重新进入），影像应仍从本地台账找回
await context.setOffline(false)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-testid="offline-ledger"]', { timeout: 15000 })
await page.waitForSelector('[data-testid^="ledger-image-"]', { timeout: 10000 })
const afterReload = await page.locator('[data-testid^="ledger-image-"]').getAttribute('src')
const ledger = await page.evaluate(() => JSON.parse(localStorage.getItem('watershed_patrol_offline_queue')))
const imgRec = ledger.find((r) => r.values['拍摄位置'] === '岸边影像带图A')
console.log('after reload thumbnail persists:', String(afterReload).startsWith('data:image/png'))
console.log('ledger image field persisted:', typeof imgRec?.image === 'string' && imgRec.image.startsWith('data:image/png'), 'status=', imgRec?.status)
await page.screenshot({ path: '/workspace/verify-e2e/visual-image.png' })
await browser.close()
console.log('IMAGE CHECK DONE')
