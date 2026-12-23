from datetime import datetime, timezone
from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch

from .economics import Estimate, calculate
from .implementation import board_reviews, reviews_for_document, scenario_key
from .review_notifications import allowed_endpoint


class ImplementationTests(TestCase):
    def test_payback_is_calculated_when_specialist_provides_cost(self):
        estimate = Estimate(frequency=240, before=9, after=3, hourly_cost=900, monthly_cost=3600)
        pending = calculate(estimate)
        self.assertEqual(pending["net"], 18_000)
        self.assertIsNone(pending["payback"])
        self.assertIsNone(pending["year_one"])
        assessed = calculate(estimate, Decimal("72000"))
        self.assertEqual(assessed["payback"], 4)
        self.assertEqual(assessed["year_one"], 144_000)

    def test_review_matches_the_same_scenario_after_renumbering(self):
        original = {"id": 1, "kind": "routine", "title": "Перенос", "excerpt": "Цитата", "proposal": "Импорт"}
        self.assertEqual(scenario_key(original), scenario_key({**original, "id": 2}))
        self.assertNotEqual(scenario_key(original), scenario_key({**original, "proposal": "Интеграция"}))

    def test_board_waits_for_a_new_handoff_without_discarding_an_existing_cost(self):
        finding = {"id": 2, "kind": "routine", "title": "Перенос", "excerpt": "Цитата", "proposal": "Импорт"}
        assessed_at = datetime(2026, 1, 2, tzinfo=timezone.utc)
        document = {"id": 1, "review_findings": [finding], "review_estimates": {"2": {"net": 18_000, "payback": 4}}}
        row = {
            "document_id": 1, "scenario_key": scenario_key({**finding, "id": 1}),
            "amount": Decimal("72000"), "note": "", "submitted_at": assessed_at, "responsible": "Анна",
            "latest_created_at": datetime(2026, 1, 3, tzinfo=timezone.utc),
            "latest_submitted_at": None, "latest_responsible": "Ирина",
        }
        with patch("backend.implementation.review_rows", return_value=[row]):
            board = board_reviews(None, [document])[1]
            self.assertEqual((board["status"], board["responsible"], board["effect"]), ("pending", "Ирина", None))
            self.assertEqual(reviews_for_document(None, {"id": 1, "report": {"findings": [finding]}})["2"]["amount"],
                             Decimal("72000"))
            row["latest_submitted_at"] = assessed_at
            board = board_reviews(None, [document])[1]
            self.assertEqual((board["status"], board["finding_id"], board["effect"]),
                             ("assessed", 2, {"net": 18_000, "payback": 4}))
            document["review_findings"] = [{**finding, "proposal": "Новая рекомендация"}]
            self.assertEqual(board_reviews(None, [document]), {})

    def test_push_is_restricted_to_browser_providers(self):
        self.assertTrue(allowed_endpoint("https://fcm.googleapis.com/fcm/send/subscription"))
        self.assertFalse(allowed_endpoint("https://fcm.googleapis.com.example.org/fcm/send/subscription"))
        self.assertFalse(allowed_endpoint("https://fcm.googleapis.com@127.0.0.1/push"))
        self.assertFalse(allowed_endpoint("http://updates.push.services.mozilla.com/push"))
