from decimal import Decimal
from unittest import TestCase

from .economics import Estimate, calculate
from .implementation import scenario_key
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

    def test_push_is_restricted_to_browser_providers(self):
        self.assertTrue(allowed_endpoint("https://fcm.googleapis.com/fcm/send/subscription"))
        self.assertFalse(allowed_endpoint("https://fcm.googleapis.com.example.org/fcm/send/subscription"))
        self.assertFalse(allowed_endpoint("https://fcm.googleapis.com@127.0.0.1/push"))
        self.assertFalse(allowed_endpoint("http://updates.push.services.mozilla.com/push"))
