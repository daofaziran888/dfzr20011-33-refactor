/**
 * 端到端验收脚本：按任务叙述复现
 * A（岸边A拍摄点）/ B（岸边B拍摄点）两条岸边影像离线记录，
 * 自动回传先收到部分回复（A 真实落地、B 模拟失败），
 * 自动与手动并发只发一次、迟到回复在切页后落账，
 * 关页后从 /offline_sync 另一入口单独重试 B，并用 A 的原回条归档 A，
 * 以及网络失败提示/待办/切页重试。
 */
import { chromium } from 'playwright'

const WEB = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8000'

const checks = []
function check(name, cond, extra = '') {
  checks.push({ name, pass: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ` :: ${extra}` : ''}`)
  if (!cond) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function readLedger(page) {
  return await page.evaluate(() => {
    const raw = localStorage.getItem('watershed_patrol_offline_queue')
    return raw ? JSON.parse(raw) : []
  })
}

async function backendPhotos() {
  const r = await fetch(`${API}/api/photo?size=200`)
  return (await r.json()).items
}

async function createPhotoOffline(page, location, desc) {
  await page.click('[data-testid="open-create"]')
  await page.waitForSelector('[data-testid="create-modal"]', { state: 'visible' })
  await page.fill('[data-testid="create-拍摄位置"]', location)
  await page.fill('[data-testid="create-拍摄时间"]', '2026-12-01')
  await page.fill('[data-testid="create-图片描述"]', desc)
  await page.click('[data-testid="submit-create"]')
  await page.waitForFunction(
    (loc) => document.body.innerText.includes('已暂存至离线队列') &&
      !!document.querySelector(`[data-testid^="ledger-item-"]`) &&
      [...document.querySelectorAll('[data-testid^="ledger-title-"]')].some((el) => el.textContent.includes(loc)),
    location,
    { timeout: 10000 },
  )
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN',
})
const page = await context.newPage()
let page2 = null
page.on('console', (msg) => { if (msg.type() === 'error') console.log('  [browser-console-error]', msg.text().slice(0, 200)) })

// ── 回传路由控制：partial / real / abort 三种模式 ──
const sim = { mode: 'partial', aKey: null, bKey: null, requests: [] }
await context.route('**/api/offline/sync**', async (route) => {
  const req = route.request()
  let body = null
  try { body = req.postDataJSON() } catch { /* ignore */ }
  const batch = Array.isArray(body?.batch) ? body.batch : []
  sim.requests.push({
    ts: Date.now(),
    keys: batch.map((i) => i._client_key),
    batch,
  })

  if (sim.mode === 'abort') return route.abort('failed')
  if (sim.mode === 'real') return route.continue()

  // partial：延迟回复，模拟「自动回传先收到一部分回复」
  await sleep(1200)
  const aItem = batch.find((i) => String(i['拍摄位置'] || '').includes('A拍摄点'))
  const bItem = batch.find((i) => String(i['拍摄位置'] || '').includes('B拍摄点'))
  if (!aItem) return route.continue()

  // A 真正转发到后端登记（拿到真实回条 id）；B 不送达，构造失败结果
  const upstream = await route.fetch({
    url: req.url(),
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    postData: JSON.stringify({ batch: [aItem] }),
  })
  const real = await upstream.json()
  const aOut = real.outcomes?.[0] ?? {}
  const crafted = {
    received: 2,
    synced: 1,
    failed: 1,
    errors: ['模拟部分回复：B 记录的回传结果未送达'],
    outcomes: [
      { clientKey: aItem._client_key, ok: true, duplicate: false, module: 'photo', id: aOut.id, message: aOut.message || '影像记录已登记' },
      { clientKey: bItem?._client_key, ok: false, module: 'photo', id: null, message: null, error: '模拟部分回复：B 回传失败，等待补传' },
    ],
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(crafted) })
})

try {
  // ── 0. 打开现场影像页，清掉旧 Service Worker 干扰 ──
  await page.goto(`${WEB}/photo`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="open-create"]', { timeout: 15000 })
  await page.evaluate(async () => {
    const regs = await navigator.serviceWorker?.getRegistrations?.() ?? []
    await Promise.all(regs.map((r) => r.unregister()))
    const keys = await caches.keys()
    await Promise.all(keys.map((k) => caches.delete(k)))
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="open-create"]', { timeout: 15000 })

  // ── 1. 断网登记 A、B 两条岸边影像 ──
  await context.setOffline(true)
  await page.waitForSelector('[data-testid="offline-indicator"]', { timeout: 10000 })
  await createPhotoOffline(page, '岸边A拍摄点', 'A 同一张岸边影像记录')
  await createPhotoOffline(page, '岸边B拍摄点', 'B 另一地点岸边影像')

  let ledger = await readLedger(page)
  const aRec = ledger.find((r) => r.values['拍摄位置'] === '岸边A拍摄点')
  const bRec = ledger.find((r) => r.values['拍摄位置'] === '岸边B拍摄点')
  check('两条记录都进入手机队列', !!aRec && !!bRec, `ids=${ledger.map((r) => r.id.slice(0, 8)).join(',')}`)
  check('队列记录初始为待回传', aRec.status === 'queued' && bRec.status === 'queued')
  sim.aKey = aRec.clientKey
  sim.bKey = bRec.clientKey

  // ── 2. 恢复在线 → 自动回传（部分回复）；同时点手机按钮 → 必须合并为一次请求 ──
  const requestsBeforeAuto = sim.requests.length
  await context.setOffline(false)
  // 等自动请求进入路由（handler 入口会记录）
  for (let i = 0; i < 50 && sim.requests.length < requestsBeforeAuto + 1; i++) await sleep(100)
  check('自动回传已发出请求', sim.requests.length >= requestsBeforeAuto + 1, `requests=${sim.requests.length}`)
  const autoReq = sim.requests[sim.requests.length - 1]
  check('自动批次同时包含 A 与 B（各自单独一条）',
    autoReq.keys.includes(sim.aKey) && autoReq.keys.includes(sim.bKey) && autoReq.batch.length === 2,
    JSON.stringify(autoReq.keys))

  // 自动请求在途时点击手动同步按钮（重连与按钮同时触发）
  await page.click('[data-testid="sync-now"]')
  await sleep(250)
  check('自动与手动并发只产生一次回传请求（共用同一套办理结果）', sim.requests.length === requestsBeforeAuto + 1,
    `total requests=${sim.requests.length}`)

  // ── 3. 迟到的回传回复在页面切换之后送达：点击后立刻离开现场影像页 ──
  // 路由延迟 1200ms，此刻回复尚未返回；切页后办理结果仍由模块级管线落账
  await page.click('a.nav-item[href="/offline_sync"]')
  await page.waitForURL('**/offline_sync', { timeout: 10000 })
  await page.waitForSelector(`[data-testid="receipt-${aRec.id}"]`, { timeout: 15000 })
  await page.waitForSelector(`[data-testid="ledger-error-${bRec.id}"]`, { timeout: 15000 })
  check('页面切换没有引发额外回传请求', sim.requests.length === requestsBeforeAuto + 1,
    `total requests=${sim.requests.length}`)

  const aReceipt = page.locator(`[data-testid="receipt-${aRec.id}"]`)
  const aServerId = await aReceipt.getAttribute('data-server-id')
  const aReceiptText = (await aReceipt.innerText()).replace(/\s+/g, ' ')
  check('切到离线同步入口后 A 保留原成功回条（真实服务端 id）',
    aReceiptText.includes('成功回条') && /SRV-\d+/.test(aReceiptText) && Number(aServerId) > 0, aReceiptText)
  const bErrorText = await page.locator(`[data-testid="ledger-error-${bRec.id}"]`).innerText()
  check('切页后 B 仍显示原失败提示', bErrorText.includes('B 回传失败'), bErrorText.replace(/\s+/g, ' '))
  check('B 卡片提供独立重试按钮', await page.locator(`[data-testid="ledger-retry-${bRec.id}"]`).count() === 1)
  check('A 卡片提供按回条归档按钮（photo）', await page.locator(`[data-testid="ledger-archive-${aRec.id}"]`).count() === 1)

  // ── 4. 回到现场影像页，分别查看先落地的 A 和失败的 B ──
  await page.click('a.nav-item[href="/photo"]')
  await page.waitForURL('**/photo', { timeout: 10000 })
  await page.waitForSelector(`[data-testid="receipt-${aRec.id}"]`, { timeout: 10000 })
  await page.waitForSelector(`[data-testid="ledger-error-${bRec.id}"]`, { timeout: 10000 })
  const photoPanelText = await page.locator('[data-testid="offline-ledger"]').innerText()
  check('现场影像页同时可见 A 已回传与 B 回传失败',
    photoPanelText.includes('岸边A拍摄点') && photoPanelText.includes('岸边B拍摄点') &&
    photoPanelText.includes('已回传') && photoPanelText.includes('回传失败'))

  const photosAfterPartial = await backendPhotos()
  const aRows = photosAfterPartial.filter((p) => p['拍摄位置'] === '岸边A拍摄点')
  const bRows = photosAfterPartial.filter((p) => p['拍摄位置'] === '岸边B拍摄点')
  check('部分回复后后端只有 A 一条登记、B 尚未登记', aRows.length === 1 && bRows.length === 0,
    `A=${aRows.length} B=${bRows.length} A_id=${aRows[0]?.id}`)
  check('A 回条 id 与后端刚交记录一致', String(aRows[0]?.id) === String(aServerId), `receipt=${aServerId} backend=${aRows[0]?.id}`)

  // ── 5. 关闭原页面，新页面从另一入口（离线同步）重试 B ──
  sim.mode = 'real'
  await page.close()
  page2 = await context.newPage()
  page2.on('console', (msg) => { if (msg.type() === 'error') console.log('  [browser2-console-error]', msg.text().slice(0, 200)) })
  await page2.goto(`${WEB}/offline_sync`, { waitUntil: 'domcontentloaded' })
  await page2.waitForSelector('[data-testid="offline-ledger"]', { timeout: 15000 })
  // 关页重开后台账仍在（手机退出后记录可找回）
  const ledger2 = await readLedger(page2)
  check('关闭原页面重开后手机台账仍在', ledger2.some((r) => r.id === aRec.id) && ledger2.some((r) => r.id === bRec.id))

  const reqCountBeforeRetry = sim.requests.length
  await page2.waitForSelector(`[data-testid="ledger-retry-${bRec.id}"]`, { timeout: 10000 })
  await page2.click(`[data-testid="ledger-retry-${bRec.id}"]`)
  await page2.waitForSelector(`[data-testid="receipt-${bRec.id}"]`, { timeout: 15000 })
  await sleep(300)
  const retryReq = sim.requests[reqCountBeforeRetry]
  check('B 的独立重试请求只含 B 的 clientKey，不连同 A 再次登记',
    retryReq && retryReq.batch.length === 1 && retryReq.keys[0] === sim.bKey && !retryReq.keys.includes(sim.aKey),
    JSON.stringify(retryReq?.keys))
  const bReceiptId = await page2.locator(`[data-testid="receipt-${bRec.id}"]`).getAttribute('data-server-id')
  check('B 重试后拿到自己的回条', Number(bReceiptId) > 0, `bServerId=${bReceiptId}`)

  const photosAfterBRerty = await backendPhotos()
  const aRows2 = photosAfterBRerty.filter((p) => p['拍摄位置'] === '岸边A拍摄点')
  const bRows2 = photosAfterBRerty.filter((p) => p['拍摄位置'] === '岸边B拍摄点')
  check('后端 A 仍只有一条（未因 B 重试重复登记）', aRows2.length === 1 && String(aRows2[0].id) === String(aServerId))
  check('后端 B 补传成功且只有一条', bRows2.length === 1 && String(bRows2[0].id) === String(bReceiptId))

  // ── 6. 用 A 的原回条归档 A（不能用 B 的回条） ──
  const archiveResponsePromise = page2.waitForResponse(
    (r) => r.url().includes(`/api/photo/${aServerId}/actions`) && r.request().method() === 'POST',
    { timeout: 15000 },
  )
  await page2.click(`[data-testid="ledger-archive-${aRec.id}"]`)
  const archiveResp = await archiveResponsePromise
  const archiveJson = await archiveResp.json()
  check('归档动作请求打到 A 回条对应的服务端 id', archiveResp.url().includes(`/api/photo/${aServerId}/actions`), archiveResp.url())
  check('A 归档接口返回成功', archiveJson.ok === true && String(archiveJson.message).includes('归档影像'), JSON.stringify(archiveJson))
  const aAfterArchive = await (await fetch(`${API}/api/photo/${aServerId}`)).json()
  const bAfterRetry = await (await fetch(`${API}/api/photo/${bReceiptId}`)).json()
  check('A 在后端变为已确认（画面落在正确办件上）', aAfterArchive.status === '已确认', `A status=${aAfterArchive.status}`)
  check('B 未被 A 的归档操作影响（仍是草稿）', bAfterRetry.status === '草稿', `B status=${bAfterRetry.status}`)
  const archiveBtnText = (await page2.locator(`[data-testid="ledger-archive-${aRec.id}"]`).innerText()).trim()
  check('A 归档按钮变为已归档状态且原回条仍展示', archiveBtnText.includes('已归档'), archiveBtnText)
  const aReceiptStill = await page2.locator(`[data-testid="receipt-${aRec.id}"]`).innerText()
  check('A 的原成功回条在归档后仍保留', aReceiptStill.includes('成功回条') && aReceiptStill.includes('影像记录已登记'))

  // ── 7. 网络失败：待办与原失败提示可见，切页后仍可重试 ──
  await page2.goto(`${WEB}/photo`, { waitUntil: 'domcontentloaded' })
  await page2.waitForSelector('[data-testid="open-create"]', { timeout: 15000 })
  await context.setOffline(true)
  await page2.waitForSelector('[data-testid="offline-indicator"]', { timeout: 10000 })
  await createPhotoOffline(page2, '岸边C补传点', 'C 网络失败重试记录')
  const ledger3 = await readLedger(page2)
  const cRec = ledger3.find((r) => r.values['拍摄位置'] === '岸边C补传点')
  check('C 已进入待办队列', !!cRec)

  sim.mode = 'abort'
  await context.setOffline(false) // 触发自动回传 → 网络失败
  await page2.waitForSelector(`[data-testid="ledger-error-${cRec.id}"]`, { timeout: 15000 })
  const cError = await page2.locator(`[data-testid="ledger-error-${cRec.id}"]`).innerText()
  check('网络失败时卡片保留原始错误提示', cError.includes('接口请求失败') || cError.includes('Failed to fetch'), cError.replace(/\s+/g, ' ').slice(0, 160))

  await page2.click('[data-testid="sync-now"]')
  await page2.waitForSelector('[data-testid="page-message"]', { timeout: 10000 })
  const footerMsg = (await page2.locator('[data-testid="page-message"]').innerText()).trim()
  check('按钮回传失败保留原有计数提示文案', footerMsg.includes('同步完成：成功0条，失败1条'), footerMsg)
  check('失败记录仍有待办重试按钮', await page2.locator(`[data-testid="ledger-retry-${cRec.id}"]`).count() === 1)

  // 切换页面再回来，待办与失败提示不丢、可再次重试
  await page2.click('a.nav-item[href="/"]')
  await page2.waitForURL((url) => url.pathname === '/', { timeout: 10000 })
  await page2.waitForSelector('h2', { timeout: 10000 })
  await page2.click('a.nav-item[href="/photo"]')
  await page2.waitForURL('**/photo', { timeout: 10000 })
  await page2.waitForSelector(`[data-testid="ledger-error-${cRec.id}"]`, { timeout: 10000 })
  check('切换页面后失败待办与错误提示仍在', await page2.locator(`[data-testid="ledger-retry-${cRec.id}"]`).count() === 1)

  sim.mode = 'real'
  await page2.click(`[data-testid="ledger-retry-${cRec.id}"]`)
  await page2.waitForSelector(`[data-testid="receipt-${cRec.id}"]`, { timeout: 15000 })
  const cReceiptId = await page2.locator(`[data-testid="receipt-${cRec.id}"]`).getAttribute('data-server-id')
  const photosFinal = await backendPhotos()
  const cRows = photosFinal.filter((p) => p['拍摄位置'] === '岸边C补传点')
  check('切页后重试 C 成功且后端仅一条', cRows.length === 1 && String(cRows[0].id) === String(cReceiptId),
    `cRows=${cRows.length} receipt=${cReceiptId}`)

  // ── 8. 后端整体防重断言 ──
  const allA = photosFinal.filter((p) => String(p['拍摄位置']).includes('A拍摄点'))
  const allB = photosFinal.filter((p) => String(p['拍摄位置']).includes('B拍摄点'))
  const allC = photosFinal.filter((p) => String(p['拍摄位置']).includes('C补传点'))
  check('最终 A/B/C 各恰好一条登记（无重复登记）', allA.length === 1 && allB.length === 1 && allC.length === 1,
    `A=${allA.length} B=${allB.length} C=${allC.length}`)
} catch (error) {
  console.error('SCENARIO ERROR:', error)
  process.exitCode = 1
  await page.screenshot({ path: '/workspace/verify-e2e/failure-page1.png', fullPage: true }).catch(() => {})
  await page2?.screenshot({ path: '/workspace/verify-e2e/failure-page2.png', fullPage: true }).catch(() => {})
} finally {
  await browser.close()
}

const failed = checks.filter((c) => !c.pass)
console.log(`\n=== ${checks.length - failed.length}/${checks.length} checks passed ===`)
process.exit(failed.length > 0 || process.exitCode === 1 ? 1 : 0)
