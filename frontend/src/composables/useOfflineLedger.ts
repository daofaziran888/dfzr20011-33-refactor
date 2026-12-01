/**
 * 离线台账的 Vue 响应式绑定：任何页面（现场影像 / 离线同步等入口）
 * 都读取同一份 localStorage 台账与同一套办理结果。
 */
import { computed, onUnmounted, ref } from 'vue'

import { runAction } from '@/api/backend-service'
import type { ActionResult } from '@/data/types'
import {
  getLastSyncSummary,
  getOfflineQueue,
  retryAllOffline,
  retryOfflineEntry,
  subscribeOfflineLedger,
  updateOfflineRecord,
  type OfflineEntry,
  type SyncSummary,
} from '@/utils/offline-queue'

export function useOfflineLedger() {
  // 引擎台账是框架无关的持久化数组（就地变更 + 事件通知）；
  // 这里每次都拍一份新快照交给 Vue ref，确保引用变化触发渲染。
  const snapshot = (): OfflineEntry[] => getOfflineQueue().map((record) => ({ ...record }))
  const records = ref<OfflineEntry[]>(snapshot())
  const lastSummary = ref<SyncSummary | null>(getLastSyncSummary())
  const archivingId = ref<string | null>(null)
  const archiveError = ref<string | null>(null)

  const unsubscribe = subscribeOfflineLedger((event) => {
    records.value = snapshot()
    if (event.type === 'sync') lastSummary.value = event.summary
  })
  onUnmounted(unsubscribe)

  const pendingRecords = computed(() => records.value.filter((item) =>
    item.status === 'queued' || item.status === 'sending' || item.status === 'failed',
  ))
  const pendingCount = computed(() => pendingRecords.value.length)
  const acceptedRecords = computed(() => records.value.filter((item) => item.status === 'accepted'))
  const acceptedCount = computed(() => acceptedRecords.value.length)
  const failedCount = computed(() => records.value.filter((item) => item.status === 'failed').length)
  const syncing = computed(() => records.value.some((item) => item.status === 'sending'))

  async function retryOne(id: string): Promise<SyncSummary> {
    return await retryOfflineEntry(id)
  }

  async function retryAll(): Promise<SyncSummary> {
    return await retryAllOffline()
  }

  /**
   * 用某条记录自己的原回条（receipt.serverId）办理后续动作（如影像「归档影像」）。
   * 严格按记录关联：B 的回条永远不会用来归档 A。
   */
  async function archiveWithReceipt(
    record: OfflineEntry,
    action: string,
  ): Promise<ActionResult> {
    archiveError.value = null
    if (!record.receipt || !record.receipt.serverId) {
      const message = '该记录还没有可用的服务端回条，无法按回条办理归档'
      archiveError.value = message
      return { ok: false, message }
    }
    archivingId.value = record.id
    try {
      const result = await runAction(record.module, record.receipt.serverId, action)
      if (result.ok) {
        updateOfflineRecord(record.id, {
          archived: true,
          archiveAction: action,
          archiveMessage: result.message || `已${action}`,
        })
      } else {
        archiveError.value = result.message
        updateOfflineRecord(record.id, { archiveMessage: null })
      }
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : '归档办理失败'
      archiveError.value = message
      return { ok: false, message }
    } finally {
      archivingId.value = null
    }
  }

  return {
    records,
    pendingRecords,
    pendingCount,
    acceptedRecords,
    acceptedCount,
    failedCount,
    syncing,
    lastSummary,
    archivingId,
    archiveError,
    retryOne,
    retryAll,
    archiveWithReceipt,
  }
}
