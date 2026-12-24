from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from pydantic import ValidationError

from .priorities import Assessment, Effort, Suggestion, assessment_status, confirmed_effect, rank, source_stamp, suggest


def candidate(finding_id, net, *, cost=30_000, complexity='low', risk='low', payback=2):
    return {'document_id': 1, 'finding_id': finding_id, 'effect': {'net': net, 'payback': payback} if net is not None else None,
            'budget': cost, 'assessment': {'complexity': complexity, 'risk': risk}}


class PrioritiesTest(TestCase):
    def test_fast_low_risk_automation_can_outrank_higher_savings(self):
        high_impact = candidate(1, 20000, complexity='high', risk='medium', payback=10)
        quick_win = candidate(2, 10000, cost=0, payback=0)
        ordered = rank([high_impact, quick_win])
        self.assertEqual([(row['finding_id'], row['rank'], row['score']) for row in ordered],
                         [(2, 1, Decimal('80')), (1, 2, Decimal('55'))])

    def test_incomplete_cost_high_risk_and_no_savings_do_not_skew_scores(self):
        ready = candidate(1, 100, cost=0, payback=0)
        unknown = candidate(2, 90000, cost=None, payback=None)
        risky = candidate(3, 100000, risk='high')
        negative = candidate(4, -5, payback=None)
        absent = candidate(5, None, risk=None)
        rank([unknown, risky, negative, ready, absent])
        self.assertEqual(ready['score'], 100)
        self.assertEqual([row['status'] for row in (ready, unknown, risky, negative, absent)],
                         ['ready', 'incomplete', 'high_risk', 'no_savings', 'incomplete'])
        self.assertEqual(unknown['missing'], ['budget'])
        self.assertTrue(all(row['rank'] is None for row in (unknown, risky, negative, absent)))

    def test_clarification_revision_controls_economics(self):
        revision = uuid4()
        inputs = dict(frequency=240, before=9, after=3, hourly_cost=900, monthly_cost=3600)
        saved = {'inputs': inputs, 'clarification_revision': str(revision)}
        self.assertEqual(confirmed_effect(saved, uuid4(), Decimal(18000)), ('outdated', None))
        status, effect = confirmed_effect(saved, revision, Decimal(36000))
        self.assertEqual((status, effect['net'], effect['payback']), ('confirmed', 18000, 2))
        self.assertEqual(confirmed_effect(None, None, None), ('missing', None))

    def test_budget_distinguishes_zero_from_unknown(self):
        self.assertIsNone(Assessment().budget)
        self.assertEqual(Assessment(budget=0).budget, 0)
        for invalid in ({'budget': -1}, {'risk': 'unknown'}, {'complexity': 'critical'}):
            with self.assertRaises(ValidationError):
                Assessment(**invalid)

    def test_suggestion_uses_specification_and_calculates_range_and_midpoint(self):
        context = {'specification_status': 'current', 'specialist_budget': None,
                   'brief': {'integrations': [{'system': 'Реестр заявок', 'api_status': 'unknown'}]}}
        result = Suggestion(complexity='medium', risk='medium',
                            complexity_reason='Нужно проверить API реестра.', risk_reason='Нужна обработка исключений.',
                            budget_unknown_reason='', effort=Effort(hours_low=12, hours_high=24, hourly_rate=2000,
                                                                   other_cost=1000, basis='Ставка взята как допущение.'))
        config = {'model': 'qa-model'}
        with patch('backend.priorities.llm.complete', return_value=result) as complete:
            proposal = suggest(context, config, 1)
            self.assertEqual(complete.call_args.args[0], 'priority')
            self.assertIn('Реестр заявок', complete.call_args.args[3][1]['content'])
            self.assertEqual((proposal['budget']['low'], proposal['budget']['high'], proposal['budget']['midpoint']),
                             (25000, 49000, 37000))
            self.assertEqual(proposal['source'], 'current')
            self.assertIsNone(suggest({**context, 'specialist_budget': Decimal(0)}, config, 1)['budget'])

    def test_invalid_budget_range_and_missing_budget(self):
        with self.assertRaises(ValidationError):
            Effort(hours_low=20, hours_high=10, hourly_rate=2000, other_cost=0, basis='Проверяем обратный диапазон.')
        result = Suggestion(complexity=None, risk=None, effort=None, complexity_reason='Нет сведений об интеграции.',
                            risk_reason='Не определён допустимый простой.', budget_unknown_reason='Нужно уточнить объём работ.')
        with patch('backend.priorities.llm.complete', return_value=result):
            proposal = suggest({'specification_status': 'missing', 'specialist_budget': None}, {'model': 'test'}, 1)
        self.assertIsNone(proposal['budget'])
        self.assertIsNone(proposal['risk'])

    def test_long_explanations_do_not_discard_budget_and_rate_quote_is_checked(self):
        proposal = Suggestion.model_validate({
            'complexity': 'medium', 'risk': 'medium', 'complexity_reason': 'Интеграция. ' * 60,
            'risk_reason': 'Требуется проверка. ' * 40, 'budget_unknown_reason': '',
            'effort': {'hours_low': 20, 'hours_high': 40, 'hourly_rate': 1800, 'other_cost': 0,
                       'basis': 'Обоснование объёма работ. ' * 120, 'rate_quote': 'Ставка внедрения 1 800 ₽/ч.'},
        })
        context = {'specification_status': 'current', 'specialist_budget': None,
                   'brief': {'requirements': [{'description': 'Ставка внедрения 1 800 ₽/ч.'}]}}
        with patch('backend.priorities.llm.complete', return_value=proposal):
            budget = suggest(context, {'model': 'qa'}, 1)['budget']
            self.assertEqual((budget['low'], budget['high']), (36000, 72000))
            self.assertEqual(budget['rate_source'], 'brief')
            self.assertEqual(len(budget['basis']), 2400)
            budget = suggest({**context, 'brief': {}}, {'model': 'qa'}, 1)['budget']
            self.assertEqual(budget['rate_source'], 'assumption')
            self.assertIsNone(budget['rate_quote'])
            proposal.effort.rate_quote = 'Настройка стоит 1 800 ₽.'
            budget = suggest({**context, 'brief': {'goal': proposal.effort.rate_quote}}, {'model': 'qa'}, 1)['budget']
            self.assertEqual(budget['rate_source'], 'assumption')
            for rate, quote in ((50, 'Ставка внедрения 1800.50 ₽/ч'), (900, 'Стоимость часа оператора 900 ₽/ч')):
                proposal.effort.rate_quote = quote
                proposal.effort.hourly_rate = rate
                budget = suggest({**context, 'answers': {'context': quote}}, {'model': 'qa'}, 1)['budget']
                self.assertEqual(budget['rate_source'], 'assumption')

    def test_new_source_revision_marks_saved_ai_assessment_outdated(self):
        first = source_stamp(uuid4(), None, Decimal('100.00'))
        changed = source_stamp(uuid4(), None, Decimal('100'))
        assessment = {'ai_details': {'input_version': first}, 'budget_is_estimate': True}
        row = {**candidate(1, 20000), 'assessment_status': assessment_status(assessment, changed)}
        self.assertEqual(assessment_status(assessment, first), 'current')
        self.assertEqual(rank([row])[0]['status'], 'outdated')
        self.assertIsNone(row['rank'])
        self.assertEqual(assessment_status({'ai_details': None, 'budget_is_estimate': True}, first), 'legacy')
