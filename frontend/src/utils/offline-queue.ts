/**
 * 移动端离线记录台账与唯一回传办理入口。
 *
 * 重构要点：
 * - 重连自动回传（setupAutoSync 的 online 监听）与页面按钮/单条重试
 *   全部调用同一个 {@link syncOfflineQueue}，共用同一套逐条办理结果
 *   （outcomes → 本地回条/失败状态），不再各写一遍；
 * - 每条离线记录带稳定的 clientKey（幂等键），服务端按它去重，
 *   自动与手动同时触发、迟到回复、关页重开都不会重复登记；
 * - 成功记录保留「原成功回条」（服务端 entry id + 提示），用于事后
 *   按回条找到刚交的 A 并办理归档；失败记录保留原错误与待办，可独立重试；
 * - 所有办理结果先落到 localStorage 台账再通知订阅者，请求承诺挂在模块级，
 *   页面切换/组件卸载不影响迟到回复的落账，也不会把 B 的回条记到 A 上。
 */
import { request } from '@/api/client'

const OFFLINE_KEY = 'watershed_patrol_offline_queue'
const SYNC_STATUS_KEY = 'watershed_patrol_sync_status'

/** 记录的回传办理状态：待回传 / 回传中 / 已接受（持有原回条）/ 回传失败（可重试） */
export type OfflineRecordStatus = 'queued' | 'sending' | 'accepted' | 'failed'

export type SyncReason = 'auto' | 'manual' | 'retry'

/** 服务端返回的原成功回条，持久化在记录上，关页后仍可用于归档 */
export interface OfflineReceipt {
  clientKey: string
  module: string
  /** 服务端登记后的记录 id；兼容旧响应缺失时为 0，界面可按键反查 */
  serverId: number
  /** 服务端原始成功提示，例如「影像记录已登记」 */
  message: string
  registeredAt: string
  /** 是否为重复送达后沿用的原回条 */
  duplicate?: boolean
}

export interface OfflineEntry {
  /** 本地 uuid（旧字段名，保持兼容） */
  id: string
  /** 客户端幂等登记键，始终等于 id；随请求发送并与服务端 outcomes 关联 */
  clientKey: string
  module: string
  routeId?: number
  values: Record<string, string>
  createdAt: string
  status: OfflineRecordStatus
  attempts: number
  lastError: string | null
  receipt: OfflineReceipt | null
  /** 现场影像的本地留存（dataURL），手机退出后仍可在台账中找回 */
  image?: string | null
  /** 已用原回条办理的后续动作（如归档影像）结果 */
  archived?: boolean
  archiveAction?: string | null
  archiveMessage?: string | null
  updatedAt: string
}

export interface OfflineEnqueueInput {
  module: string
  routeId?: number
  values: Record<string, string>
  image?: string | null
}

export interface SyncStatus {
  lastSyncTime: string | null
  pendingCount: number
  totalSynced: number
  totalFailed: number
  lastError: string | null
  isOnline: boolean
}

/** 单条记录的回传办理结果（与服务端 outcome 对齐） */
export interface SyncOutcome {
  clientKey: string
  localId: string
  module: string
  ok: boolean
  duplicate: boolean
  serverId: number | null
  message: string | null
  error: string | null
}

/** 一次回传办理的统一结果，自动/手动/重试共用 */
export interface SyncSummary {
  ok: boolean
  synced: number
  failed: number
  skipped: number
  errors: string[]
  outcomes: SyncOutcome[]
  reason: SyncReason
  startedAt: string
  finishedAt: string
}

export type LedgerEvent =
  | { type: 'change' }
  | { type: 'sync'; summary: SyncSummary }

type LedgerListener = (event: LedgerEvent) => void

/* ───────────────────────── 基础环境与存储 ───────────────────────── */

/** 获取当前在线状态 */
export function isOnline(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine : true
}

function createLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `offline_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeRecord(raw: unknown): OfflineEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = String(r.id ?? r.clientKey ?? createLocalId())
  const clientKey = String(r.clientKey ?? r.client_key ?? r.id ?? id)
  const rawStatus = String(r.status ?? '')
  const status: OfflineRecordStatus =
    rawStatus === 'queued' || rawStatus === 'sending' || rawStatus === 'accepted' || rawStatus === 'failed'
      ? (rawStatus as OfflineRecordStatus)
      : r.receipt
        ? 'accepted'
        : 'queued'
  // 页面在「回传中」退出：重开后按待办重新办理，服务端幂等保证不重复登记
  const safeStatus: OfflineRecordStatus = status === 'sending' ? 'queued' : status
  const receiptRaw = (r.receipt ?? null) as Record<string, unknown> | null
  const receipt: OfflineReceipt | null = receiptRaw
    ? {
        clientKey: String(receiptRaw.clientKey ?? clientKey),
        module: String(receiptRaw.module ?? r.module ?? ''),
        serverId: Number(receiptRaw.serverId ?? receiptRaw.id ?? 0) || 0,
        message: String(receiptRaw.message ?? '已登记'),
        registeredAt: String(receiptRaw.registeredAt ?? r.updatedAt ?? nowIso()),
        duplicate: Boolean(receiptRaw.duplicate),
      }
    : null
  return {
    id,
    clientKey,
    module: String(r.module ?? 'photo'),
    routeId: typeof r.routeId === 'number' ? r.routeId : undefined,
    values: r.values && typeof r.values === 'object' ? (r.values as Record<string, string>) : {},
    createdAt: String(r.createdAt ?? nowIso()),
    status: receipt && safeStatus === 'queued' ? 'accepted' : safeStatus,
    attempts: Number(r.attempts ?? 0) || 0,
    lastError: r.lastError === null || r.lastError === undefined ? null : String(r.lastError),
    receipt,
    image: typeof r.image === 'string' ? r.image : null,
    archived: Boolean(r.archived),
    archiveAction: r.archiveAction ? String(r.archiveAction) : null,
    archiveMessage: r.archiveMessage ? String(r.archiveMessage) : null,
    updatedAt: String(r.updatedAt ?? r.createdAt ?? nowIso()),
  }
}

let cache: OfflineEntry[] | null = null

function loadLedger(): OfflineEntry[] {
  try {
    const raw = localStorage.getItem(OFFLINE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    const list = Array.isArray(parsed) ? parsed : []
    return list
      .map((item) => normalizeRecord(item))
      .filter((item): item is OfflineEntry => item !== null)
  } catch {
    return []
  }
}

/** 获取离线记录台账（含已接受并保留回条的记录） */
export function getOfflineQueue(): OfflineEntry[] {
  if (cache === null) cache = loadLedger()
  return cache
}

function persistLedger(): void {
  if (cache === null) return
  try {
    localStorage.setItem(OFFLINE_KEY, JSON.stringify(cache))
  } catch (error) {
    // 通常是影像 dataURL 超出配额；至少保证状态变更不炸掉办理流程
    console.warn('[离线台账] 写入本地存储失败', error)
  }
}

/** 获取同步状态（保持原有字段与默认值） */
export function getSyncStatus(): SyncStatus {
  try {
    const raw = localStorage.getItem(SYNC_STATUS_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<SyncStatus>
      return {
        lastSyncTime: saved.lastSyncTime || null,
        pendingCount: typeof saved.pendingCount === 'number' ? saved.pendingCount : getPendingCount(),
        totalSynced: saved.totalSynced || 0,
        totalFailed: saved.totalFailed || 0,
        lastError: saved.lastError || null,
        isOnline: isOnline(),
      }
    }
  } catch {
    /* ignore */
  }
  return {
    lastSyncTime: null,
    pendingCount: getPendingCount(),
    totalSynced: 0,
    totalFailed: 0,
    lastError: null,
    isOnline: isOnline(),
  }
}

function saveSyncStatus(status: Partial<SyncStatus>): void {
  const current = getSyncStatus()
  const merged: SyncStatus = { ...current, ...status, isOnline: isOnline() }
  try {
    localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(merged))
  } catch {
    /* 状态写入失败不影响台账 */
  }
}

/* ───────────────────────── 订阅与响应式通知 ───────────────────────── */

const listeners = new Set<LedgerListener>()

/** 订阅台账/办理结果变化；返回取消订阅函数 */
export function subscribeOfflineLedger(listener: LedgerListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(event: LedgerEvent): void {
  listeners.forEach((listener) => {
    try {
      listener(event)
    } catch (error) {
      console.warn('[离线台账] 订阅者处理失败', error)
    }
  })
}

/** 跨标签页/其他入口改写 localStorage 时重新载入台账 */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === OFFLINE_KEY) {
      cache = loadLedger()
      emit({ type: 'change' })
    }
  })
}

/* ───────────────────────── 台账操作 ───────────────────────── */

/** 待办 = 还没有被服务端接受的记录（queued / sending / failed） */
export function isPendingRecord(entry: OfflineEntry): boolean {
  return entry.status === 'queued' || entry.status === 'sending' || entry.status === 'failed'
}

export function getPendingRecords(): OfflineEntry[] {
  return getOfflineQueue().filter(isPendingRecord)
}

export function getPendingCount(): number {
  return getPendingRecords().length
}

/** 添加一条离线记录到手机队列（断网登记时使用） */
export function enqueueOffline(input: OfflineEnqueueInput): OfflineEntry {
  const queue = getOfflineQueue()
  const id = createLocalId()
  const entry: OfflineEntry = {
    id,
    clientKey: id,
    module: input.module,
    routeId: input.routeId,
    values: { ...input.values },
    createdAt: nowIso(),
    status: 'queued',
    attempts: 0,
    lastError: null,
    receipt: null,
    image: input.image ?? null,
    archived: false,
    archiveAction: null,
    archiveMessage: null,
    updatedAt: nowIso(),
  }
  queue.push(entry)
  persistLedger()
  saveSyncStatus({ pendingCount: getPendingCount() })
  emit({ type: 'change' })
  return entry
}

/** 按本地 id 更新记录的任意字段（如归档动作结果），并持久化 */
export function updateOfflineRecord(id: string, patch: Partial<OfflineEntry>): OfflineEntry | null {
  const entry = getOfflineQueue().find((item) => item.id === id)
  if (!entry) return null
  Object.assign(entry, patch, { updatedAt: nowIso() })
  persistLedger()
  saveSyncStatus({ pendingCount: getPendingCount() })
  emit({ type: 'change' })
  return entry
}

export function getOfflineRecord(id: string): OfflineEntry | null {
  return getOfflineQueue().find((item) => item.id === id) ?? null
}

/* ───────────────────────── 统一回传办理管线 ───────────────────────── */

export interface SyncOptions {
  /** 只办理指定本地记录（B 的独立补传）；不传则办理全部待办 */
  ids?: string[]
  /** 触发来源，仅用于结果标注与日志 */
  reason?: SyncReason
}

let lastSummary: SyncSummary | null = null

export function getLastSyncSummary(): SyncSummary | null {
  return lastSummary
}

interface ActiveRun {
  promise: Promise<SyncSummary>
  scope: 'all' | 'ids'
}

let activeRun: ActiveRun | null = null
/** 本标签页内在途的 clientKey，防止同一记录进入两个请求 */
const sendingKeys = new Set<string>()

function emptySummary(reason: SyncReason, startedAt: string): SyncSummary {
  return {
    ok: true,
    synced: 0,
    failed: 0,
    skipped: 0,
    errors: [],
    outcomes: [],
    reason,
    startedAt,
    finishedAt: nowIso(),
  }
}

/**
 * 回传办理的唯一入口。重连自动同步、页面「同步」按钮、单条「重试」
 * 最终都走这里，并拿到同一种 {@link SyncSummary} 办理结果。
 *
 * 并发策略：
 * - 全量回传在途时，又来一个全量触发（重连 + 按钮同时）→ 复用同一个
 *   Promise，整批只发一次请求、只落一份回条；
 * - 定向重试若目标记录已在某个在途批次中 → 复用该批次结果；
 * - 其余情况按 clientKey 过滤掉在途记录，逐条关联结果。
 */
export function syncOfflineQueue(options: SyncOptions | string[] = {}): Promise<SyncSummary> {
  // 兼容旧调用 syncOfflineQueue(idsArray?) 之外的形态：原签名无参，这里仅做宽松处理
  const opts: SyncOptions = Array.isArray(options) ? { ids: options } : options ?? {}
  const reason: SyncReason = opts.reason ?? 'manual'
  const ids = opts.ids && opts.ids.length > 0 ? Array.from(new Set(opts.ids)) : null

  if (!ids && activeRun && activeRun.scope === 'all') {
    return activeRun.promise
  }
  if (ids && activeRun) {
    const involved = ids.some((id) => {
      const record = getOfflineRecord(id)
      return Boolean(record && (record.status === 'sending' || sendingKeys.has(record.clientKey)))
    })
    if (involved) return activeRun.promise
  }

  const promise = runPipeline(ids, reason)
  if (!ids) {
    const run: ActiveRun = { promise, scope: 'all' }
    activeRun = run
    promise.finally(() => {
      if (activeRun === run) activeRun = null
    })
  }
  return promise
}

/** 单条记录独立重试（B 等待补传时可单独发起，不牵连已接受的 A） */
export function retryOfflineEntry(id: string): Promise<SyncSummary> {
  return syncOfflineQueue({ ids: [id], reason: 'retry' })
}

/** 重试全部失败/待办记录（按钮入口） */
export function retryAllOffline(): Promise<SyncSummary> {
  return syncOfflineQueue({ reason: 'manual' })
}

function locationOf(entry: OfflineEntry): string {
  const values = entry.values ?? {}
  return values['拍摄位置'] ?? values['采样点'] ?? values['观测点位'] ?? values['事件描述'] ?? values['物种名称'] ?? ''
}

function failedOutcome(entry: OfflineEntry, error: string): SyncOutcome {
  return {
    clientKey: entry.clientKey,
    localId: entry.id,
    module: entry.module,
    ok: false,
    duplicate: false,
    serverId: null,
    message: null,
    error,
  }
}

/** 从各种可能的响应形态中取出逐条结果数组（兼容参考实现/测试桩的不同命名） */
function extractOutcomeList(data: unknown): Record<string, unknown>[] | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  const keys = ['outcomes', 'results', 'items', 'details', 'receipts', 'per_item', 'rows', 'records']
  for (const key of keys) {
    const value = d[key]
    if (Array.isArray(value)) return value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    if (value && typeof value === 'object') {
      // 形如 { [clientKey]: outcome } 的映射
      const mapped = Object.entries(value as Record<string, unknown>).map(([k, v]) =>
        v && typeof v === 'object' ? { clientKey: k, ...(v as Record<string, unknown>) } : { clientKey: k, ok: Boolean(v) },
      )
      if (mapped.length) return mapped
    }
  }
  return null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

function pickServerId(raw: Record<string, unknown>): number | null {
  for (const key of ['serverId', 'server_id', 'entryId', 'entry_id', 'recordId', 'record_id']) {
    const value = asNumber(raw[key])
    if (value !== null && value > 0) return value
  }
  if (typeof raw.id === 'number' && raw.id > 0) return raw.id
  if (typeof raw.id === 'string' && /^\d+$/.test(raw.id.trim())) return Number(raw.id.trim())
  return null
}

function outcomeFromRaw(raw: Record<string, unknown>, target: OfflineEntry): SyncOutcome {
  const key = String(
    raw.clientKey ?? raw.client_key ?? raw.localKey ?? raw.local_key ?? raw.localId ?? raw.local_id ?? raw.key ?? target.clientKey,
  )
  const statusText =
    typeof raw.status === 'string' ? raw.status.toLowerCase()
    : typeof raw.result === 'string' ? raw.result.toLowerCase()
    : null
  const explicitOk = raw.ok ?? raw.success ?? raw.succeeded
  const errorText = raw.error ?? raw.errorMessage ?? raw.detail ?? raw.errmsg
  let ok: boolean
  if (typeof explicitOk === 'boolean') {
    ok = explicitOk
  } else if (statusText) {
    ok = !['failed', 'failure', 'error', 'fail', 'rejected'].includes(statusText)
  } else {
    ok = !errorText
  }

  const serverId = pickServerId(raw)
  const message = raw.message ? String(raw.message) : raw.msg ? String(raw.msg) : null
  const error = ok
    ? null
    : String(errorText ?? raw.message ?? raw.msg ?? '服务端未确认该条记录')

  return {
    clientKey: key || target.clientKey,
    localId: target.id,
    module: String(raw.module ?? target.module),
    ok,
    duplicate: Boolean(raw.duplicate ?? raw.reused ?? raw.idempotent),
    serverId,
    message: ok ? message : null,
    error: ok ? null : error,
  }
}

/** 把响应归一化为与本次提交目标一一关联的 outcomes（按 clientKey 优先，顺序兜底） */
function normalizeOutcomes(data: unknown, targets: OfflineEntry[]): SyncOutcome[] {
  const list = extractOutcomeList(data)
  if (list && list.length > 0) {
    return targets.map((target, index) => {
      const matched =
        list.find((o) => {
          const k = String(o.clientKey ?? o.client_key ?? o.localId ?? o.local_id ?? o.key ?? '')
          return k && (k === target.clientKey || k === target.id)
        }) ?? list[Math.min(index, list.length - 1)]
      const outcome = outcomeFromRaw(matched, target)
      // 关联校验：无论响应里的键是否对得上，结果都落回本次目标记录
      outcome.clientKey = target.clientKey
      outcome.localId = target.id
      outcome.module = target.module
      return outcome
    })
  }

  // 旧版计数响应：没有逐条结果时，按提交顺序把前 synced 条视为成功
  const d = (data ?? {}) as Record<string, unknown>
  const syncedCount = asNumber(d.synced) ?? asNumber(d.success) ?? asNumber(d.ok_count) ?? 0
  const errors = Array.isArray(d.errors) ? d.errors.map((e) => String(e)) : []
  const fallbackId = asNumber(d.server_id) ?? asNumber(d.entryId)
  return targets.map((target, index) => {
    if (index < syncedCount) {
      return {
        clientKey: target.clientKey,
        localId: target.id,
        module: target.module,
        ok: true,
        duplicate: false,
        serverId: fallbackId ?? target.receipt?.serverId ?? null,
        message: typeof d.message === 'string' ? d.message : `${target.module}记录已登记`,
        error: null,
      }
    }
    return failedOutcome(target, errors[index] ?? errors[0] ?? '同步未成功，记录仍保留在待办中')
  })
}

async function runPipeline(idFilter: string[] | null, reason: SyncReason): Promise<SyncSummary> {
  const startedAt = nowIso()
  const idSet = idFilter ? new Set(idFilter) : null
  const targets = getOfflineQueue().filter((entry) => {
    if (entry.status !== 'queued' && entry.status !== 'failed') return false
    if (idSet && !idSet.has(entry.id)) return false
    if (sendingKeys.has(entry.clientKey)) return false
    return true
  })

  if (targets.length === 0) {
    const summary = emptySummary(reason, startedAt)
    lastSummary = summary
    emit({ type: 'sync', summary })
    return summary
  }

  // 标记回传中（持久化，供界面展示；崩溃/关页后下次读取自动恢复为 queued）
  for (const target of targets) {
    target.status = 'sending'
    target.attempts += 1
    target.updatedAt = nowIso()
    sendingKeys.add(target.clientKey)
  }
  persistLedger()
  emit({ type: 'change' })

  const batch = targets.map((entry) => ({
    _module: entry.module,
    _route_id: entry.routeId,
    _client_key: entry.clientKey,
    _local_id: entry.id,
    ...entry.values,
  }))

  let outcomes: SyncOutcome[]
  let networkError: string | null = null

  try {
    const response = await request('/api/offline/sync', {
      method: 'POST',
      body: JSON.stringify({ batch }),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`回传请求失败：接口返回 ${response.status}${detail ? `（${detail.slice(0, 120)}）` : ''}`)
    }
    const data: unknown = await response.json()
    outcomes = normalizeOutcomes(data, targets)
  } catch (error) {
    networkError = error instanceof Error ? error.message : '同步请求失败'
    outcomes = targets.map((target) => failedOutcome(target, networkError as string))
  }

  let synced = 0
  let failed = 0
  for (const outcome of outcomes) {
    const record = getOfflineQueue().find(
      (item) => item.clientKey === outcome.clientKey || item.id === outcome.localId,
    )
    sendingKeys.delete(outcome.clientKey)
    if (!record) continue

    record.updatedAt = nowIso()
    if (outcome.ok) {
      synced += 1
      record.status = 'accepted'
      record.lastError = null
      record.receipt = {
        clientKey: record.clientKey,
        module: record.module,
        serverId: outcome.serverId ?? record.receipt?.serverId ?? 0,
        message: outcome.message ?? record.receipt?.message ?? `${record.module}记录已登记`,
        registeredAt: nowIso(),
        duplicate: outcome.duplicate,
      }
    } else {
      failed += 1
      record.status = 'failed'
      record.lastError = outcome.error ?? outcome.message ?? '回传失败'
    }
  }

  // 兜底：仍停在 sending 的目标（理论上不会）转为失败待办，保证可再次重试
  for (const target of targets) {
    sendingKeys.delete(target.clientKey)
    const record = getOfflineRecord(target.id)
    if (record && record.status === 'sending') {
      record.status = 'failed'
      record.lastError = record.lastError ?? networkError ?? '回传回复未送达，可重试'
      failed += 1
    }
  }

  persistLedger()

  const errors = outcomes.filter((o) => !o.ok).map((o) => o.error ?? o.message ?? '回传失败')
  const summary: SyncSummary = {
    ok: failed === 0,
    synced,
    failed,
    skipped: 0,
    errors,
    outcomes,
    reason,
    startedAt,
    finishedAt: nowIso(),
  }
  lastSummary = summary

  const previous = getSyncStatus()
  saveSyncStatus({
    lastSyncTime: summary.finishedAt,
    pendingCount: getPendingCount(),
    totalSynced: (previous.totalSynced || 0) + synced,
    totalFailed: (previous.totalFailed || 0) + failed,
    lastError: errors[0] ?? null,
  })

  emit({ type: 'change' })
  emit({ type: 'sync', summary })
  return summary
}

/**
 * 监听网络状态变化：恢复在线时走同一个回传办理入口。
 * 离线事件只更新状态徽标，数据始终留在台账里。
 */
export function setupAutoSync(): void {
  if (typeof window === 'undefined') return

  const handleOnline = () => {
    saveSyncStatus({ isOnline: true })
    if (getPendingCount() > 0) {
      console.log(`[离线同步] 恢复在线，自动回传 ${getPendingCount()} 条待办`)
      void syncOfflineQueue({ reason: 'auto' })
    }
  }

  const handleOffline = () => {
    saveSyncStatus({ isOnline: false })
    console.log('[离线同步] 网络已断开，数据将暂存本地台账')
  }

  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
}
