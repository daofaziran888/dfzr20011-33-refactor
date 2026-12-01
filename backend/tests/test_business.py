"""业务测试：覆盖巡护→采样→事件→整改全链路，以及离线同步逻辑。"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def fresh_store():
    """创建独立测试 Store 实例"""
    db_path = tempfile.mktemp(suffix=f"_{unittest.TestCase.id.__name__}.sqlite3")
    db_file = Path(db_path)
    db_file.unlink(missing_ok=True)
    os.environ["WORKBENCH_DB"] = db_path

    # 重载 store 单例
    import app.store as sm
    sm.store.path = Path(db_path)
    sm.store.__init__()
    return sm.store


def teardown_store():
    """清理测试数据库"""
    db_path = os.environ.get("WORKBENCH_DB", "")
    if db_path:
        Path(db_path).unlink(missing_ok=True)


from app.store import store
from app.services.patrol_route import PatrolRouteService
from app.services.water_sample import WaterSampleService
from app.services.species import SpeciesService
from app.services.pollution import PollutionService
from app.services.photo import PhotoService
from app.services.marker import MarkerService
from app.services.report import ReportService
from app.services.offline_sync import OfflineSyncService


class TestPatrolToDispatchChain(unittest.TestCase):
    """测试：巡护路线发布→自动生成任务单"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_patrol.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.patrol = PatrolRouteService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_01_patrol_route_has_5_seeds(self):
        """巡护路线应有5条种子数据"""
        rows = store.rows("patrol_route")
        self.assertEqual(len(rows), 5)

    def test_02_publish_route_generates_dispatch(self):
        """发布路线时自动生成任务派发单"""
        before = len(store.rows("dispatch"))
        with store.edit("patrol_route"):
            for r in store.rows("patrol_route"):
                if r["id"] == 3:
                    r["status"] = "待确认"
        entry, msg = self.patrol.run_action(3, "发布路线")
        self.assertIsNotNone(entry)
        self.assertIn("已自动生成任务派发单", msg)
        after = len(store.rows("dispatch"))
        self.assertGreater(after, before)

    def test_03_route_detail_includes_related_data(self):
        """路线详情包含关联的水样、物种和界桩途经点"""
        detail = self.patrol.get_route_detail(1)
        self.assertIsNotNone(detail)
        self.assertIn("route", detail)
        self.assertIn("samples", detail)
        self.assertIn("species", detail)
        self.assertIn("waypoints", detail)


class TestWaterSampleSpeciesChain(unittest.TestCase):
    """测试：水质采样关联巡护路线，物种观察关联同一路线"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_water.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.water = WaterSampleService()
        cls.species = SpeciesService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_04_create_sample_linked_to_route(self):
        """创建水质采样并关联巡护路线"""
        values = {
            "采样点": "测试采样点A", "pH值": "7.0", "溶解氧": "6.0mg/L",
            "浊度值": "10NTU", "登记编号": "WATE-T001",
            "负责人": "测试员", "生效版本": "v1.0", "备注说明": "测试关联",
        }
        entry, missing = self.water.create_with_route(values, route_id=1)
        self.assertIsNotNone(entry)
        self.assertEqual(missing, [])
        route_samples = store.get_route_samples(1)
        self.assertTrue(any(s["id"] == entry["id"] for s in route_samples))

    def test_05_create_species_linked_to_same_route(self):
        """同一巡护路线创建物种观察"""
        values = {
            "物种名称": "测试鱼类", "个体数量": 5, "观察生境": "浅水区",
            "行为描述": "游动", "登记编号": "SPEC-T001",
            "负责人": "测试员", "生效版本": "v1.0", "备注说明": "测试",
        }
        entry, missing = self.species.create_with_route(values, route_id=1)
        self.assertIsNotNone(entry)
        self.assertEqual(missing, [])
        route_species = store.get_route_species(1)
        self.assertGreaterEqual(len(route_species), 1)


class TestPollutionRectifyChain(unittest.TestCase):
    """测试：污染事件→整改督办→简报汇总"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_pollution.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.pollution = PollutionService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_06_report_pollution_creates_rectify(self):
        """上报污染事件时自动生成整改督办单"""
        with store.edit("pollution"):
            for r in store.rows("pollution"):
                if r["id"] == 3:
                    r["status"] = "待确认"
        before_rectify = len(store.rows("rectify"))
        entry, msg = self.pollution.run_action(3, "上报事件")
        self.assertIsNotNone(entry)
        self.assertIn("已自动生成整改督办单", msg)
        after_rectify = len(store.rows("rectify"))
        self.assertGreater(after_rectify, before_rectify)

    def test_07_pollution_has_rectifications(self):
        """确认污染事件关联的整改单"""
        rectifications = self.pollution.get_rectifications(1)
        self.assertIsInstance(rectifications, list)

    def test_08_generate_report_from_pollutions(self):
        """从污染事件和整改数据生成月度简报"""
        report_svc = ReportService()
        entry, missing = report_svc.generate_from_pollutions(
            "2026年10月", "淮河入河口", "王河长"
        )
        self.assertIsNotNone(entry)
        self.assertEqual(missing, [])
        self.assertIn("10月", entry["简报周期"])


class TestPhotoLinkage(unittest.TestCase):
    """测试：现场影像绑定到采样和岸线记录"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_photo.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.photo = PhotoService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_09_link_photo_to_sample(self):
        """影像绑定到水质采样记录"""
        result = self.photo.link_to_sample(1, 1)
        self.assertTrue(result)
        photos = store.get_sample_photos(1)
        self.assertTrue(any(p["id"] == 1 for p in photos))

    def test_10_link_photo_to_bankline(self):
        """影像绑定到岸线变化记录"""
        result = self.photo.link_to_bankline(2, 2)
        self.assertTrue(result)


class TestMarkerWaypoint(unittest.TestCase):
    """测试：界桩作为巡护路线途经点"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_marker.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.marker = MarkerService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_11_add_marker_as_waypoint(self):
        """界桩添加为巡护路线途经点"""
        result = self.marker.add_to_route(1, 1)
        self.assertTrue(result)
        waypoints = store.get_route_waypoints(1)
        self.assertTrue(any(w["id"] == 1 for w in waypoints))

    def test_12_add_marker_to_route_fails_for_nonexistent(self):
        """不存在的界桩添加失败"""
        result = self.marker.add_to_route(999, 1)
        self.assertFalse(result)


class TestOfflineSync(unittest.TestCase):
    """测试：离线同步批量回传"""

    @classmethod
    def setUpClass(cls):
        cls._db_path = tempfile.mktemp(suffix="_sync.sqlite3")
        Path(cls._db_path).unlink(missing_ok=True)
        os.environ["WORKBENCH_DB"] = cls._db_path
        import app.store as sm
        sm.store.path = Path(cls._db_path)
        sm.store.__init__()
        cls.sync = OfflineSyncService()

    @classmethod
    def tearDownClass(cls):
        Path(cls._db_path).unlink(missing_ok=True)

    def test_13_receive_offline_sample_batch(self):
        """接收离线批量水质采样数据"""
        before = len(store.rows("water_sample"))
        batch = [
            {
                "_module": "water_sample", "_route_id": 1,
                "采样点": "离线采样点1", "pH值": "7.1", "溶解氧": "5.8mg/L",
                "浊度值": "15NTU", "登记编号": "WATE-O1",
                "负责人": "离线端", "生效版本": "v1.0", "备注说明": "离线回传",
            },
            {
                "_module": "water_sample", "_route_id": 1,
                "采样点": "离线采样点2", "pH值": "6.9", "溶解氧": "4.5mg/L",
                "浊度值": "22NTU", "登记编号": "WATE-O2",
                "负责人": "离线端", "生效版本": "v1.0", "备注说明": "离线回传",
            },
        ]
        result = self.sync.receive_offline_batch(batch)
        self.assertEqual(result["received"], 2)
        self.assertEqual(result["synced"], 2)
        self.assertEqual(result["failed"], 0)
        after = len(store.rows("water_sample"))
        self.assertEqual(after, before + 2)

    def test_14_offline_sync_with_invalid_module(self):
        """离线同步未知模块应报错"""
        batch = [{"_module": "nonexistent_module", "field": "value"}]
        result = self.sync.receive_offline_batch(batch)
        self.assertEqual(result["synced"], 0)
        self.assertEqual(result["failed"], 1)

    def test_15_offline_sync_records_log(self):
        """离线同步后生成同步日志"""
        before = len(store.rows("offline_sync"))
        batch = [{
            "_module": "weather",
            "观测时间": "2026-11-28", "气温": "15°C",
            "风速": "3级", "降雨量": "0mm",
            "登记编号": "WEAT-O1", "负责人": "离线端",
            "生效版本": "v1.0", "备注说明": "离线回传",
        }]
        self.sync.receive_offline_batch(batch)
        after = len(store.rows("offline_sync"))
        self.assertGreater(after, before)

    def test_16_offline_sync_species_with_route(self):
        """离线同步物种观察并关联巡护路线"""
        batch = [{
            "_module": "species", "_route_id": 2,
            "物种名称": "测试候鸟", "个体数量": 12,
            "观察生境": "湿地", "行为描述": "迁徙停歇",
            "登记编号": "SPEC-O1", "负责人": "离线端",
            "生效版本": "v1.0", "备注说明": "离线回传",
        }]
        result = self.sync.receive_offline_batch(batch)
        self.assertEqual(result["synced"], 1)
        route_species = store.get_route_species(2)
        self.assertGreater(len(route_species), 0)

    def test_17_offline_batch_returns_per_item_outcomes(self):
        """逐条回条：outcomes 带 clientKey 与服务端 entry id，且与提交对齐"""
        before = len(store.rows("photo"))
        batch = [
            {
                "_module": "photo", "_client_key": "client-A-001",
                "拍摄位置": "岸边A拍摄点", "拍摄时间": "2026-12-01",
                "图片描述": "A 岸边影像", "分类标签": "岸线变化",
            },
            {
                "_module": "photo", "_client_key": "client-B-001",
                "拍摄位置": "岸边B拍摄点", "拍摄时间": "2026-12-01",
                "图片描述": "B 岸边影像", "分类标签": "岸线变化",
            },
        ]
        result = self.sync.receive_offline_batch(batch)
        self.assertEqual(result["synced"], 2)
        self.assertEqual(result["failed"], 0)
        outcomes = result["outcomes"]
        self.assertEqual([o["clientKey"] for o in outcomes[:2]], ["client-A-001", "client-B-001"])
        self.assertTrue(all(o["ok"] and isinstance(o["id"], int) for o in outcomes[:2]))
        ids = [o["id"] for o in outcomes[:2]]
        self.assertEqual(len(set(ids)), 2)
        # 回条提示与普通登记一致
        self.assertEqual(outcomes[0]["message"], "影像记录已登记")
        after = len(store.rows("photo"))
        self.assertEqual(after, before + 2)
        # 台账可按 clientKey 找回原回条
        receipt_a = store.get_client_receipt("client-A-001")
        self.assertIsNotNone(receipt_a)
        self.assertEqual(receipt_a["id"], ids[0])

    def test_18_same_client_key_redelivery_returns_original_receipt(self):
        """自动与手动并发/迟到回复导致同一键重复送达：只登记一次并回原回条"""
        before = len(store.rows("photo"))
        batch = [{
            "_module": "photo", "_client_key": "client-dup-001",
            "拍摄位置": "同一张岸边影像", "拍摄时间": "2026-12-01",
            "图片描述": "并发去重",
        }]
        first = self.sync.receive_offline_batch(batch)
        first_outcome = next(o for o in first["outcomes"] if o.get("clientKey") == "client-dup-001")
        self.assertTrue(first_outcome["ok"])
        self.assertFalse(first_outcome.get("duplicate"))
        first_id = first_outcome["id"]

        second = self.sync.receive_offline_batch(batch)
        second_outcome = next(o for o in second["outcomes"] if o.get("clientKey") == "client-dup-001")
        self.assertTrue(second_outcome["ok"])
        self.assertTrue(second_outcome["duplicate"])
        self.assertEqual(second_outcome["id"], first_id)
        self.assertEqual(second_outcome["message"], first_outcome["message"])
        # 没有产生第二条登记
        self.assertEqual(len(store.rows("photo")), before + 1)

    def test_19_partial_batch_isolates_failed_item(self):
        """一批中一条非法、一条合法：合法条落地，非法条在 outcomes 中失败且不影响另一条"""
        before_photo = len(store.rows("photo"))
        batch = [
            {"_module": "photo", "_client_key": "client-ok-009",
             "拍摄位置": "可落地的A点", "拍摄时间": "2026-12-01", "图片描述": "A"},
            {"_module": "missing_module", "_client_key": "client-bad-009", "x": 1},
        ]
        result = self.sync.receive_offline_batch(batch)
        self.assertEqual(result["synced"], 1)
        self.assertEqual(result["failed"], 1)
        by_key = {o.get("clientKey"): o for o in result["outcomes"]}
        self.assertTrue(by_key["client-ok-009"]["ok"])
        self.assertFalse(by_key["client-bad-009"]["ok"])
        self.assertIn("未知模块", by_key["client-bad-009"]["error"])
        self.assertEqual(len(store.rows("photo")), before_photo + 1)


if __name__ == "__main__":
    unittest.main()