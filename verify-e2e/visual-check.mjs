import { chromium } from 'playwright'

const WEB = 'http://127.0.0.1:5173'
const ledger = [
  {
    id: 'aaaaaaaa-1111-2222-3333-444444444444', clientKey: 'aaaaaaaa-1111-2222-3333-444444444444',
    module: 'photo',
    values: { 拍摄位置: '岸边A拍摄点', 拍摄时间: '2026-12-01', 图片描述: 'A 同一张岸边影像记录', 分类标签: '岸线变化' },
    createdAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    status: 'accepted', attempts: 1, lastError: null,
    receipt: { clientKey: 'aaaaaaaa-1111-2222-3333-444444444444', module: 'photo', serverId: 6, message: '影像记录已登记', registeredAt: new Date(Date.now() - 1000 * 60 * 10).toISOString() },
    image: null, archived: true, archiveAction: '归档影像', archiveMessage: '影像记录已归档影像',
    updatedAt: new Date(Date.now() - 1000 * 60 * 9).toISOString(),
  },
  {
    id: 'bbbbbbbb-1111-2222-3333-444444444444', clientKey: 'bbbbbbbb-1111-2222-3333-444444444444',
    module: 'photo',
    values: { 拍摄位置: '岸边B拍摄点', 拍摄时间: '2026-12-01', 图片描述: 'B 另一地点岸边影像', 分类标签: '岸线变化' },
    createdAt: new Date(Date.now() - 1000 * 60 * 11).toISOString(),
    status: 'failed', attempts: 2, lastError: '模拟部分回复：B 回传失败，等待补传',
    receipt: null, image: null, archived: false, archiveAction: null, archiveMessage: null,
    updatedAt: new Date(Date.now() - 1000 * 60 * 8).toISOString(),
  },
  {
    id: 'cccccccc-1111-2222-3333-444444444444', clientKey: 'cccccccc-1111-2222-3333-444444444444',
    module: 'offline_sync',
    values: { 同步类型: '批量回传', 数据条数: '2', 创建时间: '2026-12-01 20:40:00' },
    createdAt: new Date(Date.now() - 1000 * 60 * 2).toISOString(),
    status: 'queued', attempts: 0, lastError: null, receipt: null, image: null,
    archived: false, archiveAction: null, archiveMessage: null, updatedAt: new Date().toISOString(),
  },
]

async function shoot(viewport, path, route) {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport, locale: 'zh-CN' })
  await context.addInitScript((data) => {
    localStorage.setItem('watershed_patrol_offline_queue', JSON.stringify(data))
    localStorage.setItem('watershed_patrol_sync_status', JSON.stringify({ pendingCount: 2, totalSynced: 1, totalFailed: 1, lastError: null, isOnline: true }))
  }, ledger)
  const page = await context.newPage()
  await page.goto(`${WEB}${route}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="offline-ledger"]', { timeout: 15000 })
  await page.waitForTimeout(800)
  await page.screenshot({ path, fullPage: true })
  await browser.close()
  console.log('saved', path)
}

await shoot({ width: 390, height: 844 }, '/workspace/verify-e2e/visual-photo-mobile.png', '/photo')
await shoot({ width: 1280, height: 900 }, '/workspace/verify-e2e/visual-offline-desktop.png', '/offline_sync')
