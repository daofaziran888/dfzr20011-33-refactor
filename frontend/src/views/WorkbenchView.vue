<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <span v-if="!onlineStatus" class="offline-badge" data-testid="offline-indicator">离线模式</span>
        <button
          v-if="pendingCount > 0"
          class="btn"
          data-testid="sync-now"
          type="button"
          @click="triggerSync"
        >
          {{ syncBusy ? '回传办理中…' : `同步离线数据(${pendingCount})` }}
        </button>
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <!-- 移动端离线记录台账：重连自动回传与按钮手动回传共用同一套办理结果 -->
    <section v-if="panelRecords.length > 0" class="ledger-panel" data-testid="offline-ledger">
      <header class="ledger-head">
        <div class="ledger-heading">
          <h3>手机离线记录</h3>
          <p class="ledger-sub">
            待办 <strong data-testid="ledger-pending-count">{{ pendingCount }}</strong> 条
            · 已回传保留回条 <strong>{{ acceptedCount }}</strong> 条
            · 失败 <strong class="ledger-failed-count">{{ failedCount }}</strong> 条
            <span v-if="syncing" class="ledger-running" data-testid="ledger-running">回传办理中…</span>
            <span v-else-if="lastSyncText" class="ledger-last" data-testid="ledger-last-summary">{{ lastSyncText }}</span>
          </p>
        </div>
        <div class="page-actions">
          <button
            class="btn primary"
            data-testid="ledger-retry-all"
            type="button"
            :disabled="pendingCount === 0 || syncBusy"
            @click="triggerSync"
          >
            {{ syncBusy ? '回传办理中…' : '立即回传全部待办' }}
          </button>
        </div>
      </header>

      <ul class="ledger-list">
        <li
          v-for="rec in panelRecords"
          :key="rec.id"
          class="ledger-item"
          :data-testid="`ledger-item-${rec.id}`"
          :data-status="rec.status"
          :data-client-key="rec.clientKey"
        >
          <div class="ledger-main">
            <img
              v-if="rec.image"
              :src="rec.image"
              class="ledger-thumb"
              :data-testid="`ledger-image-${rec.id}`"
              alt="岸边现场影像"
            />
            <div class="ledger-info">
              <div class="ledger-title-row">
                <span class="ledger-module-tag">{{ moduleDisplayName(rec.module) }}</span>
                <span class="ledger-title" :data-testid="`ledger-title-${rec.id}`">{{ recordTitle(rec) }}</span>
                <span class="ledger-status" :class="`ledger-status-${rec.status}`" :data-testid="`ledger-status-${rec.id}`">
                  {{ statusText(rec.status) }}
                </span>
              </div>
              <p v-if="recordDetail(rec)" class="ledger-detail">{{ recordDetail(rec) }}</p>
              <p class="ledger-meta">登记于 {{ formatTime(rec.createdAt) }} · 本地编号 {{ rec.id.slice(0, 8) }}</p>

              <p
                v-if="rec.status === 'failed' && rec.lastError"
                class="ledger-error"
                :data-testid="`ledger-error-${rec.id}`"
                role="alert"
              >
                失败提示：{{ rec.lastError }}
              </p>

              <div
                v-if="rec.receipt"
                class="ledger-receipt"
                :data-testid="`receipt-${rec.id}`"
                :data-server-id="rec.receipt.serverId"
              >
                <span class="receipt-badge">成功回条</span>
                <span class="receipt-no">
                  回条编号：{{ rec.receipt.serverId > 0 ? `SRV-${rec.receipt.serverId}` : rec.receipt.clientKey.slice(0, 8) }}
                </span>
                <span class="receipt-message">{{ rec.receipt.message }}</span>
                <span v-if="rec.receipt.duplicate" class="receipt-duplicate">（重复送达，沿用原回条）</span>
              </div>

              <p
                v-if="rec.archived && rec.archiveMessage"
                class="ledger-archive-msg"
                :data-testid="`ledger-archive-msg-${rec.id}`"
              >
                {{ rec.archiveAction }}完成：{{ rec.archiveMessage }}
              </p>
            </div>
          </div>
          <div class="ledger-actions">
            <button
              v-if="rec.status === 'failed' || rec.status === 'queued'"
              class="btn"
              :data-testid="`ledger-retry-${rec.id}`"
              type="button"
              :disabled="syncBusy"
              @click="retryOneRecord(rec)"
            >
              重试
            </button>
            <button
              v-if="archiveActionFor(rec.module) && rec.status === 'accepted'"
              class="btn primary"
              :data-testid="archiveTestId(rec)"
              :data-action="archiveActionFor(rec.module)"
              type="button"
              :disabled="rec.archived || archivingId === rec.id"
              @click="archiveByReceipt(rec)"
            >
              {{ rec.archived ? `已${rec.archiveAction || archiveActionFor(rec.module)}` : archiveActionFor(rec.module) }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <label v-if="meta.key === 'photo'" class="create-field">
          <span>现场影像（可选；离线拍摄的画面随记录保存在本机，退出后仍可找回）</span>
          <input
            ref="photoFileInput"
            type="file"
            accept="image/*"
            capture="environment"
            data-testid="create-photo-file"
            @change="onPhotoFileChange"
          />
          <img v-if="photoImage" :src="photoImage" class="create-image-preview" data-testid="create-photo-preview" alt="现场影像预览" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="page-message">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/backend-service'
import type { EntryRow } from '@/data/types'
import { useOfflineLedger } from '@/composables/useOfflineLedger'
import {
  enqueueOffline,
  isOnline,
  type OfflineEntry,
} from '@/utils/offline-queue'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const onlineStatus = ref(isOnline())
const syncBusy = ref(false)
const photoFileInput = ref<HTMLInputElement | null>(null)
const photoImage = ref<string | null>(null)

const {
  records: ledgerRecordsAll,
  pendingCount,
  acceptedCount,
  failedCount,
  syncing,
  lastSummary,
  archivingId,
  retryOne,
  retryAll,
  archiveWithReceipt,
} = useOfflineLedger()

/** 当前入口要展示的手机台账：业务模块只看本模块，离线同步入口看全部待办 */
const panelRecords = computed<OfflineEntry[]>(() => {
  if (props.moduleKey === 'offline_sync') return ledgerRecordsAll.value
  return ledgerRecordsAll.value.filter((record) => record.module === props.moduleKey)
})

const lastSyncText = computed(() => {
  const summary = lastSummary.value
  if (!summary || summary.outcomes.length === 0) return ''
  return `最近回传：成功${summary.synced}条，失败${summary.failed}条`
})

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function moduleDisplayName(key: string): string {
  try {
    return moduleMeta(key).name
  } catch {
    return key
  }
}

function recordTitle(record: OfflineEntry): string {
  const values = record.values ?? {}
  return (
    values['拍摄位置']
    || values['采样点']
    || values['观测点位']
    || values['发现位置']
    || values['路线名称']
    || values['事件描述']
    || values['物种名称']
    || values['同步类型']
    || '未命名记录'
  )
}

function recordDetail(record: OfflineEntry): string {
  const values = record.values ?? {}
  return values['图片描述']
    || values['变化类型']
    || values['污染类型']
    || (values['pH值'] ? `pH ${values['pH值']}` : '')
    || values['备注说明']
    || ''
}

function statusText(status: OfflineEntry['status']): string {
  switch (status) {
    case 'queued': return '待回传'
    case 'sending': return '回传中'
    case 'accepted': return '已回传'
    case 'failed': return '回传失败'
    default: return status
  }
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 该模块「办理到已确认」的动作（现场影像即「归档影像」），用原回条上的服务端 id 办理 */
function archiveActionFor(moduleKey: string): string | null {
  try {
    const module = moduleMeta(moduleKey)
    return module.actions.find((action) => module.actionTargets[action] === '已确认') ?? null
  } catch {
    return null
  }
}

function archiveTestId(record: OfflineEntry): string {
  const action = archiveActionFor(record.module) ?? 'archive'
  return record.module === 'photo'
    ? `ledger-archive-${record.id}`
    : `ledger-action-${record.id}-${action}`
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  photoImage.value = null
  if (photoFileInput.value) photoFileInput.value.value = ''
  errorMessage.value = ''
  showCreate.value = true
}

function onPhotoFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) {
    photoImage.value = null
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    photoImage.value = typeof reader.result === 'string' ? reader.result : null
  }
  reader.onerror = () => {
    photoImage.value = null
    errorMessage.value = '现场影像读取失败，请重新选择'
  }
  reader.readAsDataURL(file)
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    // 离线模式：暂存到手机台账，由统一回传入口办理
    if (!onlineStatus.value) {
      enqueueOffline({
        module: meta.key,
        values: { ...createValues.value },
        image: meta.key === 'photo' ? photoImage.value : null,
      })
      showCreate.value = false
      errorMessage.value = '已暂存至离线队列，恢复网络后自动同步'
      creating.value = false
      return
    }
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

/**
 * 页面按钮入口：与重连自动回传共用 offline-queue 里的同一套管线和结果。
 * 并发触发时管线内部合并为同一次请求、同一份办理结果。
 */
async function triggerSync() {
  if (syncBusy.value) return
  syncBusy.value = true
  errorMessage.value = ''
  try {
    const summary = await retryAll()
    if (summary.synced > 0) {
      await reload()
    }
    // 保留原有提示文案：有失败时给出成功/失败计数，逐条原因在台账卡片中
    if (summary.failed > 0) {
      errorMessage.value = `同步完成：成功${summary.synced}条，失败${summary.failed}条`
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '同步失败'
  } finally {
    syncBusy.value = false
  }
}

/** 从当前入口对单条失败记录独立重试（如另一入口补传 B，不牵连已接受的 A） */
async function retryOneRecord(record: OfflineEntry) {
  if (syncBusy.value) return
  syncBusy.value = true
  errorMessage.value = ''
  try {
    const summary = await retryOne(record.id)
    if (summary.synced > 0) {
      await reload()
    }
    if (summary.failed > 0) {
      errorMessage.value = `同步完成：成功${summary.synced}条，失败${summary.failed}条`
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '重试失败'
  } finally {
    syncBusy.value = false
  }
}

/** 用该记录自己的原回条找到服务端刚登记的记录并办理归档影像 */
async function archiveByReceipt(record: OfflineEntry) {
  const action = archiveActionFor(record.module)
  if (!action || archivingId.value) return
  errorMessage.value = ''
  const result = await archiveWithReceipt(record, action)
  if (result.ok) {
    await reload()
  } else {
    errorMessage.value = result.message
  }
}

let checkInterval: ReturnType<typeof setInterval> | null = null

function handleConnectivityChange() {
  onlineStatus.value = isOnline()
}

onMounted(() => {
  reload()
  onlineStatus.value = isOnline()
  window.addEventListener('online', handleConnectivityChange)
  window.addEventListener('offline', handleConnectivityChange)
  // 定期兜底检查在线状态（台账数量由订阅即时更新）
  checkInterval = setInterval(() => {
    onlineStatus.value = isOnline()
  }, 3000)
})

onUnmounted(() => {
  if (checkInterval) {
    clearInterval(checkInterval)
    checkInterval = null
  }
  window.removeEventListener('online', handleConnectivityChange)
  window.removeEventListener('offline', handleConnectivityChange)
})
</script>

<style scoped>
.ledger-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  margin: 14px 0 18px;
  box-shadow: 0 1px 2px rgb(16 24 40 / 4%);
}
.ledger-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.ledger-heading h3 {
  margin: 0;
  font-size: 16px;
}
.ledger-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--muted);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.ledger-failed-count {
  color: #b42318;
}
.ledger-running {
  color: #b54708;
  font-weight: 600;
}
.ledger-last {
  color: var(--muted);
}
.ledger-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ledger-item {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  background: #fcfdfc;
}
.ledger-item[data-status='failed'] {
  border-color: #f3b4ad;
  background: #fff7f6;
}
.ledger-item[data-status='accepted'] {
  border-color: #b7dfc4;
  background: #f6fcf8;
}
.ledger-main {
  display: flex;
  gap: 12px;
  min-width: 0;
  flex: 1;
}
.ledger-thumb {
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid var(--border);
  flex: 0 0 auto;
  background: #eef2f0;
}
.ledger-info {
  min-width: 0;
  flex: 1;
}
.ledger-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ledger-module-tag {
  font-size: 11px;
  background: #e6ede7;
  color: #344e40;
  border-radius: 4px;
  padding: 2px 7px;
  white-space: nowrap;
}
.ledger-title {
  font-size: 14px;
  font-weight: 700;
  color: #192e27;
}
.ledger-status {
  font-size: 11px;
  border-radius: 999px;
  padding: 2px 9px;
  font-weight: 600;
  white-space: nowrap;
}
.ledger-status-queued { background: #eef2f0; color: #50665e; }
.ledger-status-sending { background: #fef3c7; color: #92400e; }
.ledger-status-accepted { background: #dcfce7; color: #166534; }
.ledger-status-failed { background: #fee2e2; color: #991b1b; }
.ledger-detail {
  margin: 4px 0 0;
  font-size: 12px;
  color: #3f554b;
}
.ledger-meta {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--muted);
}
.ledger-error {
  margin: 6px 0 0;
  font-size: 12px;
  color: #b42318;
  background: #fef3f2;
  border: 1px solid #fecdca;
  border-radius: 6px;
  padding: 6px 8px;
  word-break: break-all;
}
.ledger-receipt {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 12px;
  background: #ecfdf3;
  border: 1px solid #abefc6;
  color: #067647;
  border-radius: 8px;
  padding: 7px 10px;
}
.receipt-badge {
  background: #166534;
  color: #fff;
  border-radius: 4px;
  padding: 1px 8px;
  font-weight: 700;
  font-size: 11px;
}
.receipt-no {
  font-family: 'IBM Plex Mono', monospace;
  font-weight: 600;
}
.receipt-duplicate {
  color: #92400e;
}
.ledger-archive-msg {
  margin: 6px 0 0;
  font-size: 12px;
  color: #166534;
}
.ledger-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  flex: 0 0 auto;
}
.create-image-preview {
  margin-top: 8px;
  max-width: 160px;
  max-height: 120px;
  border-radius: 8px;
  border: 1px solid var(--border);
  display: block;
}
@media (max-width: 720px) {
  .ledger-item {
    flex-direction: column;
  }
  .ledger-actions {
    width: 100%;
  }
  .ledger-actions .btn {
    flex: 1;
  }
}
</style>
