from unittest import TestCase
from unittest.mock import patch

from .analysis import CHUNK_SIZE, Finding, ModelFindings, analyze, chunks, coverage, grounded_excerpt
from .llm import LLMError
from .feedback import select_examples

CONFIG = {"account_id": "test", "model": "model"}


def finding(quote, title="Перенос заявки", **overrides):
    return Finding(kind="routine", title=title, excerpt=quote,
                   risk="Повторный ввод отнимает рабочее время.",
                   proposal="Передавать данные из письма в журнал через интеграцию.",
                   value_status="needs_data", economic_reason="Снижение повторного ввода может высвободить время на обработку заявок.",
                   time_assumption="Оценить минуты нельзя без наблюдения за операцией.",
                   questions=["Как часто повторяется операция?"], **overrides)


class SemanticAnalysisTests(TestCase):
    def test_ocr_line_breaks_keep_the_exact_source_excerpt(self):
        source = "Operator types data.\n\nThen copies the same data."
        offset, quote = grounded_excerpt(source, "Operator types data. Then copies the same data.")
        self.assertEqual(offset, 0)
        self.assertEqual(quote, source)
        self.assertEqual(grounded_excerpt(source, "Operator deletes all the data.")[0], -1)

    def test_keywords_never_create_findings_without_a_model(self):
        report = analyze("Диспетчер вручную переносит данные и ожидает согласования.")
        self.assertEqual(report["mode"], "pending")
        self.assertEqual(report["findings"], [])
        self.assertEqual(report["model_examined"], 0)

    def test_model_can_find_an_operation_without_trigger_words(self):
        quote = "В конце смены Анна набирает те же сведения ещё раз в другом окне."
        with patch("backend.analysis.complete", return_value=ModelFindings(findings=[finding(quote)])):
            report = analyze(quote, True, CONFIG)
        self.assertEqual(report["mode"], "llm")
        self.assertEqual(len(report["findings"]), 1)
        self.assertEqual(report["findings"][0]["value_status"], "needs_data")

    def test_zero_findings_is_valid_and_does_not_restore_keyword_candidates(self):
        with patch("backend.analysis.complete", return_value=ModelFindings(findings=[])):
            report = analyze("Начальник согласовывает заявку вручную раз в год.", True, CONFIG)
        self.assertEqual(report["mode"], "llm")
        self.assertEqual(report["findings"], [])

    def test_full_document_is_examined_including_tail_after_12000(self):
        tail = "В конце смены Анна набирает те же сведения ещё раз в другом окне."
        text = "Введение.\n" + "Описание процесса. " * 1300 + tail
        def complete(task, config, schema, messages, document_id):
            import json
            fragment = json.loads(messages[-1]["content"])["fragment"]
            return ModelFindings(findings=[finding(tail)] if tail in fragment else [])
        with patch("backend.analysis.complete", side_effect=complete):
            report = analyze(text, True, CONFIG)
        self.assertEqual(report["model_examined"], len(text))
        self.assertGreater(report["chunks_completed"], 1)
        self.assertEqual(report["findings"][0]["excerpt"], tail)

    def test_overlap_does_not_duplicate_a_finding(self):
        quote = "Диспетчер набирает сведения повторно в другом окне."
        text = "А" * (CHUNK_SIZE - 300) + quote + "Б" * 1000
        with patch("backend.analysis.complete", return_value=ModelFindings(findings=[finding(quote)])):
            report = analyze(text, True, CONFIG)
        self.assertEqual(len(report["findings"]), 1)
        self.assertEqual(report["model_examined"], len(text))

    def test_invented_citation_is_rejected_and_marked_incomplete(self):
        with patch("backend.analysis.complete", return_value=ModelFindings(findings=[finding("Эта операция отсутствует в тексте.")])):
            report = analyze("Мастер осматривает оборудование.", True, CONFIG)
        self.assertEqual(report["findings"], [])
        self.assertEqual(report["mode"], "partial")

    def test_model_failure_never_falls_back_to_rules(self):
        with patch("backend.analysis.complete", side_effect=LLMError("offline")):
            report = analyze("Диспетчер вручную переносит данные в таблицу.", True, CONFIG)
        self.assertEqual(report["mode"], "failed")
        self.assertEqual(report["findings"], [])

    def test_relevant_corrections_are_passed_as_bounded_examples(self):
        row = {"document_id": 4, "snapshot": {"title": "Перенос заявок", "excerpt": "Перенос заявки в журнал диспетчером.",
                                                    "proposal": "Передача заявки в систему."}, "reason": "Операция раз в год."}
        examples = select_examples("Диспетчер переносит заявки в журнал.", [row] * 30)
        self.assertEqual(len(examples), 6)
        self.assertIn("reviewer_reason", examples[0])
        self.assertEqual(select_examples("Осмотр физического оборудования мастером.", [row]), [])
        with patch("backend.analysis.complete", return_value=ModelFindings(findings=[])) as call:
            report = analyze("Перенос заявки в журнал.", True, CONFIG, feedback_examples=examples)
        self.assertEqual(report["feedback_examples_used"], 6)
        self.assertIn("Операция раз в год.", call.call_args.args[3][-1]["content"])

    def test_chunk_ranges_cover_the_source_without_double_counting(self):
        text = "Строка текста\n" * 4000
        ranges = [(start, end) for start, end, _ in chunks(text)]
        self.assertEqual(coverage(ranges), len(text))
