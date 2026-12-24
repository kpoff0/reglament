from copy import deepcopy
from unittest import TestCase
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from .analysis import ModelFindings
from .llm import LLMError
from .main import app
from .test_analysis import CONFIG, finding


QUOTE = 'Диспетчер переносит номер заявки из письма в журнал.'
INVENTED = 'Диспетчер повторно оформляет платёжное поручение.'


class ReanalysisTests(TestCase):
    def setUp(self):
        self.saved = {'report': {'mode': 'pending', 'findings': []}, 'estimate': {}}
        self.db = MagicMock()
        self.db.execute.side_effect = self.execute
        connection = MagicMock()
        connection.__enter__.return_value = self.db
        self.addCleanup(self.start_patch('backend.main.connect', return_value=connection).stop)
        self.addCleanup(self.start_patch('backend.main.document', side_effect=lambda *args, **kwargs: deepcopy(self.saved)).stop)
        self.addCleanup(self.start_patch('backend.main.feedback.examples', return_value=[]).stop)
        self.addCleanup(self.start_patch('backend.main.llm.selection', return_value=CONFIG).stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    @staticmethod
    def start_patch(target, **kwargs):
        patcher = patch(target, **kwargs)
        patcher.start()
        return patcher

    def execute(self, query, params):
        result = MagicMock()
        if query.startswith('SELECT content, visuals'):
            result.fetchone.return_value = {'content': QUOTE, 'visuals': []}
        elif query.startswith('UPDATE documents SET report'):
            self.saved = {'report': params[0].obj, 'estimate': params[1].obj}
        else:
            self.fail(f'Unexpected database operation: {query}')
        return result

    def post(self, **model_response):
        with patch('backend.analysis.complete', **model_response) as complete:
            response = self.client.post('/api/documents/1/reanalyze', headers={'X-Reglament': '1'})
        complete.assert_called_once()
        return response

    def test_partial_model_answer_saves_grounded_scenarios_for_pending_document(self):
        response = self.post(return_value=ModelFindings(findings=[finding(QUOTE), finding(INVENTED)]))
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json()['report']
        self.assertEqual(report['mode'], 'partial')
        self.assertEqual(report['rejected_findings'], 1)
        self.assertEqual([item['excerpt'] for item in report['findings']], [QUOTE])
        self.assertEqual(self.saved['report'], report)

    def test_partial_result_does_not_replace_saved_report_or_estimate(self):
        self.saved = {'report': {'mode': 'llm', 'findings': [{'id': 1, **finding(QUOTE).model_dump()}]},
                      'estimate': {'1': {'net': 1000}}}
        previous = deepcopy(self.saved)
        response = self.post(return_value=ModelFindings(findings=[finding(INVENTED)]))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn('предыдущий', response.json()['reanalyze_notice'].lower())
        self.assertEqual(self.saved, previous)

    def test_all_rejected_citations_leave_partial_report_without_scenarios(self):
        response = self.post(return_value=ModelFindings(findings=[finding(INVENTED)]))
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json()['report']
        self.assertEqual((report['mode'], report['rejected_findings'], report['findings']), ('partial', 1, []))
        self.assertEqual(self.saved['report'], report)

    def test_provider_failure_still_returns_error_and_preserves_previous_report(self):
        previous = deepcopy(self.saved)
        response = self.post(side_effect=LLMError('offline'))
        self.assertEqual(response.status_code, 502)
        self.assertEqual(self.saved, previous)
