"""离线同步领域服务：真实实现离线队列，处理断网回传数据。

回传办理采用「逐条办理、逐条回条」：
- 每条数据带客户端登记键 ``_client_key``，服务端用 offline_receipts 台账保证幂等；
- 同一登记键重复送达（自动重连与手动按钮并发、迟到回复后重试等）只登记一次，
  并原样返回首次办理的成功回条（相同 entry id 与提示）；
- 响应里的 ``outcomes`` 与提交顺序一一对应、可按 clientKey 关联，
  前端据此把 A 的回条归档给 A、B 的失败留给 B 独立补传。
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.services.base import BaseModuleService
from app.store import store


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _client_key_of(item: dict[str, Any]) -> str:
    return str(
        item.get("_client_key")
        or item.get("_clientKey")
        or item.get("client_key")
        or item.get("clientKey")
        or ""
    ).strip()


class OfflineSyncService(BaseModuleService):
    MODULE = "offline_sync"
    ENTITY = "同步队列"
    OPERATION_TERM = "触发同步"
    ACTION_HOLD = None
    LIST_FIELDS = ["同步类型", "数据条数", "创建时间", "完成时间", "登记编号", "负责人", "生效版本", "备注说明"]
    REQUIRED_FIELDS = ["同步类型", "数据条数", "创建时间"]
    STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
    ACTION_RULES = {"触发同步": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}
    NEGATIVE_ACTIONS = ["撤回记录"]

    def receive_offline_batch(self, batch_data: list[dict[str, Any]]) -> dict[str, Any]:
        """接收离线批量数据：逐条校验、独立事务写入目标模块并返回每条办理结果。"""
        now = _now()
        results: dict[str, Any] = {
            "received": len(batch_data),
            "synced": 0,
            "failed": 0,
            "errors": [],
            "outcomes": [],
        }

        cross_links: list[tuple[str, int, Any]] = []  # [(module_name, entry_id, route_id)]

        from app.services import service_for

        for index, item in enumerate(batch_data):
            if not isinstance(item, dict):
                msg = f"第{index + 1}条数据格式错误：应为对象"
                results["failed"] += 1
                results["errors"].append(msg)
                results["outcomes"].append({
                    "clientKey": None, "ok": False, "module": None,
                    "id": None, "message": None, "error": msg,
                    "index": index,
                })
                continue

            module_name = str(item.get("_module", "") or "").strip()
            client_key = _client_key_of(item)
            route_id = item.get("_route_id")

            if not module_name:
                msg = "缺少 _module 字段"
                results["failed"] += 1
                results["errors"].append(msg)
                results["outcomes"].append({
                    "clientKey": client_key or None, "ok": False, "module": None,
                    "id": None, "message": None, "error": msg, "index": index,
                })
                continue

            if module_name not in store.module_names():
                msg = f"未知模块 {module_name}"
                results["failed"] += 1
                results["errors"].append(msg)
                results["outcomes"].append({
                    "clientKey": client_key or None, "ok": False, "module": module_name,
                    "id": None, "message": None, "error": msg, "index": index,
                })
                continue

            service = service_for(module_name)  # 延迟导入：避免与 services 包注册表循环导入
            entity = service.ENTITY if service is not None else module_name
            success_message = f"{entity}已登记"

            # 幂等快路径：该客户端登记键已经办理过，直接回原回条，不再登记。
            if client_key:
                prior = store.get_client_receipt(client_key)
                if prior is not None:
                    results["synced"] += 1
                    results["outcomes"].append({
                        "clientKey": client_key,
                        "ok": True,
                        "duplicate": True,
                        "module": module_name,
                        "id": prior["id"],
                        "message": prior["message"],
                        "createdAt": prior["createdAt"],
                        "index": index,
                    })
                    if route_id:
                        cross_links.append((module_name, prior["id"], route_id))
                    continue

            try:
                outcome = self._receive_one_item(
                    item=item,
                    module_name=module_name,
                    client_key=client_key,
                    success_message=success_message,
                    now=now,
                )
                results["synced"] += 1
                results["outcomes"].append(outcome)
                if route_id and outcome.get("id") is not None:
                    cross_links.append((module_name, int(outcome["id"]), route_id))
            except Exception as e:  # 单条失败不影响同批其他记录
                msg = f"写入 {module_name} 失败：{str(e)}"
                results["failed"] += 1
                results["errors"].append(msg)
                results["outcomes"].append({
                    "clientKey": client_key or None,
                    "ok": False,
                    "duplicate": False,
                    "module": module_name,
                    "id": None,
                    "message": None,
                    "error": msg,
                    "index": index,
                })

        # 跨模块关联（在条目事务外进行，失败只记录、不回滚已登记数据）
        for module_name, entry_id, route_id in cross_links:
            try:
                if module_name == "water_sample":
                    store.link_sample_to_route(entry_id, route_id)
                elif module_name == "species":
                    store.link_species_to_route(entry_id, route_id)
            except Exception as e:
                results["errors"].append(f"关联失败 {module_name}:{entry_id}->{route_id}: {str(e)}")

        # 记录同步日志（每批一条，保留原有离线同步模块行为）
        with store.edit(self.MODULE):
            sync_rows = store.rows(self.MODULE)
            sync_id = max((int(r.get("id", 0)) for r in sync_rows), default=0) + 1
            sync_record = {
                "id": sync_id,
                "status": "已确认",
                "pending": False,
                "abnormal": results["failed"] > 0,
                "同步类型": "批量回传",
                "数据条数": str(len(batch_data)),
                "创建时间": now,
                "完成时间": now,
                "登记编号": f"OFFL-{sync_id:04d}",
                "负责人": "离线客户端",
                "生效版本": "v1.0",
                "备注说明": f"同步成功{results['synced']}条，失败{results['failed']}条",
            }
            sync_rows.append(sync_record)
            results["sync_id"] = sync_id

        return results

    def _receive_one_item(
        self,
        *,
        item: dict[str, Any],
        module_name: str,
        client_key: str,
        success_message: str,
        now: str,
    ) -> dict[str, Any]:
        """在模块写事务内登记单条记录并写入幂等回条台账。"""
        with store.edit(module_name) as db:
            # 事务内复核：并发的另一个请求可能刚用同一 client_key 登记成功。
            if client_key:
                row = db.execute(
                    "SELECT entry_id, message, created_at FROM offline_receipts "
                    "WHERE client_key=?",
                    (client_key,),
                ).fetchone()
                if row is not None:
                    return {
                        "clientKey": client_key,
                        "ok": True,
                        "duplicate": True,
                        "module": module_name,
                        "id": int(row[0]),
                        "message": row[1],
                        "createdAt": row[2],
                    }

            rows = store.rows(module_name)
            new_id = max((int(r.get("id", 0)) for r in rows), default=0) + 1

            values = {k: v for k, v in item.items() if not k.startswith("_")}
            entry: dict[str, Any] = {
                "id": new_id,
                "status": "草稿",
                "pending": True,
                "abnormal": False,
            }
            entry.update(values)
            if client_key:
                # 保留客户端登记键，便于回条丢失时仍能按键找回刚交的记录。
                entry["_client_key"] = client_key
            for field in ["登记编号", "负责人", "生效版本", "备注说明"]:
                if field not in entry:
                    entry[field] = f"离线同步-{new_id}"
            rows.append(entry)

            if client_key:
                db.execute(
                    "INSERT OR IGNORE INTO offline_receipts "
                    "(client_key, module, entry_id, message, created_at) VALUES (?,?,?,?,?)",
                    (client_key, module_name, new_id, success_message, now),
                )

        return {
            "clientKey": client_key or None,
            "ok": True,
            "duplicate": False,
            "module": module_name,
            "id": new_id,
            "message": success_message,
            "createdAt": now,
            "entry": entry,
        }

    def get_pending_syncs(self) -> list[dict[str, Any]]:
        """获取等待同步的队列。"""
        rows = store.rows(self.MODULE)
        return [r for r in rows if r.get("status") in ("草稿", "待确认")]

    def get_latest_syncs(self, limit: int = 10) -> list[dict[str, Any]]:
        """获取最近的同步记录。"""
        rows = store.rows(self.MODULE)
        confirmed = [r for r in rows if r.get("status") == "已确认"]
        return sorted(confirmed, key=lambda r: r.get("创建时间", ""), reverse=True)[:limit]
