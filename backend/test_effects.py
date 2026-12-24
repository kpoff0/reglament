from datetime import date
from decimal import Decimal
from unittest import TestCase

from fastapi import HTTPException
from pydantic import ValidationError

from . import effects
from .economics import Estimate, calculate


def forecast():
    return calculate(Estimate(frequency=240, before=9, after=3, hourly_cost=900, monthly_cost=3600))


def actual(**changes):
    return {**dict(frequency='240', before='9', after='4', hourly_cost='900', monthly_cost='4500'), **changes}


class EffectTests(TestCase):
    def test_only_started_or_completed_statuses_are_accepted(self):
        self.assertEqual(effects.Setup(started_on=date(2026, 9, 1)).status, 'running')
        self.assertEqual(effects.Setup(started_on=date(2026, 9, 1), status='completed').status, 'completed')
        with self.assertRaises(ValidationError):
            effects.Setup(started_on=date(2026, 9, 1), status='planned')

    def test_comparison_uses_measured_values_and_decimal_differences(self):
        value = effects.compare(forecast(), actual())
        self.assertEqual(value['actual']['hours'], 20)
        self.assertEqual(value['actual']['net'], 13500)
        self.assertEqual(value['net_delta'], -4500)
        self.assertEqual(value['fulfillment_pct'], 75)

    def test_volume_adjustment_separates_higher_activity_from_efficiency(self):
        value = effects.compare(forecast(), actual(frequency='300'))
        self.assertEqual(value['actual']['net'], 18000)
        self.assertEqual(value['net_delta'], 0)
        self.assertEqual(value['forecast_at_actual_volume']['net'], 23400)
        self.assertEqual(value['adjusted_net_delta'], -5400)
        self.assertEqual(value['adjusted_hours_delta'], -5)

    def test_no_operations_and_negative_effects_are_valid(self):
        zero = effects.compare(forecast(), actual(frequency='0'))
        self.assertEqual(zero['actual']['hours'], 0)
        self.assertEqual(zero['actual']['net'], -4500)
        worse = effects.compare(forecast(), actual(after='12', monthly_cost='3600'))
        self.assertEqual(worse['actual']['hours'], -12)
        self.assertEqual(worse['actual']['net'], -14400)
        no_prior_work = effects.compare(forecast(), actual(before='0', after='1'))
        self.assertEqual(no_prior_work['actual']['hours'], -4)

    def test_no_percentage_for_zero_or_negative_plan(self):
        for cost in (21600, 30000):
            plan = calculate(Estimate(frequency=240, before=9, after=3, hourly_cost=900, monthly_cost=cost))
            self.assertIsNone(effects.compare(plan, actual())['fulfillment_pct'])

    def test_only_closed_full_months_are_accepted(self):
        self.assertEqual(effects.first_month(date(2026, 9, 1)), date(2026, 9, 1))
        self.assertEqual(effects.first_month(date(2026, 9, 2)), date(2026, 10, 1))
        self.assertEqual(effects.last_month(date(2027, 1, 1)), date(2026, 12, 1))
        self.assertEqual(effects.period('2026-10', date(2026, 9, 2), date(2026, 12, 24)), date(2026, 10, 1))
        for invalid in ('2026-09', '2026-12', '2027-01', '2026-13', '0-01', '0000-01'):
            with self.assertRaises(HTTPException):
                effects.period(invalid, date(2026, 9, 2), date(2026, 12, 24))

    def test_cumulative_effect_and_payback_require_contiguous_history(self):
        monitor = {'started_on': date(2026, 9, 1), 'actual_implementation_cost': Decimal(20000)}
        rows = [{'month': date(2026, month, 1), 'inputs': actual(), 'deleted_at': None} for month in (9, 10)]
        summary = effects.summarize(monitor, rows)
        self.assertEqual(summary['net'], 27000)
        self.assertEqual(summary['after_investment'], 7000)
        self.assertTrue(summary['investment_covered'])
        self.assertEqual(summary['payback_month'], '2026-10')
        rows[0]['deleted_at'] = 'removed'
        summary = effects.summarize(monitor, rows)
        self.assertEqual(summary['net'], 13500)
        self.assertEqual(summary['missing_months'], ['2026-09'])
        self.assertFalse(summary['investment_covered'])
        self.assertIsNone(summary['payback_month'])

    def test_unknown_investment_does_not_invent_zero_cost_or_payback(self):
        monitor = {'started_on': date(2026, 9, 1), 'actual_implementation_cost': None}
        summary = effects.summarize(monitor, [{'month': date(2026, 9, 1), 'inputs': actual()}])
        self.assertIsNone(summary['after_investment'])
        self.assertFalse(summary['investment_covered'])

    def test_later_losses_can_remove_current_investment_coverage(self):
        monitor = {'started_on': date(2026, 9, 1), 'actual_implementation_cost': Decimal(10000)}
        rows = [{'month': date(2026, 9, 1), 'inputs': actual()},
                {'month': date(2026, 10, 1), 'inputs': actual(after='12')}]
        self.assertFalse(effects.summarize(monitor, rows)['investment_covered'])

    def test_required_actual_cost_zero_frequency_and_frozen_float_cost(self):
        with self.assertRaises(ValidationError):
            effects.ActualInputs(frequency=0, before=9, after=3, hourly_cost=900)
        self.assertEqual(effects.ActualInputs(**actual(frequency='0', monthly_cost='0')).frequency, 0)
        saved = {**forecast(), 'implementation_cost': 72000.0}
        frozen = effects.frozen_forecast({'estimate': {'1': saved}}, {'id': 1})
        self.assertEqual(frozen['payback'], 4)
        saved['clarification_outdated'] = True
        self.assertIsNone(effects.frozen_forecast({'estimate': {'1': saved}}, {'id': 1}))

    def test_analysis_changes_do_not_stop_measurement_but_explicit_rejection_does(self):
        current = {'report': {'findings': []}, 'feedback_history': []}
        self.assertTrue(effects.editable(current, 'a'*64, existing=True))
        self.assertFalse(effects.editable(current, 'a'*64))
        current['feedback_history'] = [{'scenario_key': 'a'*64, 'decision': 'rejected'}]
        self.assertFalse(effects.editable(current, 'a'*64, existing=True))
