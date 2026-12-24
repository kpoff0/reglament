from copy import deepcopy
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from pydantic import ValidationError

from . import llm, specifications as specs


def sample_brief():
    return specs.Brief(
        title="Перенос заявок", goal="Устранить повторный ввод, сохранив контроль исключений.",
        in_scope=["Перенос номера, артикула и количества."], out_of_scope=["Физический осмотр."],
        requirements=[{"description": "Одна заявка не создаётся повторно.", "acceptance": "Повторная обработка письма не создаёт дубликат."}],
        suggested_stack=[{"component": "Сервис", "recommendation": "Существующий Python-проект", "reason": "Использовать текущий стек после изучения репозитория."}],
        integrations=[{"system": "Учётная система", "purpose": "Создание заявки", "contract_to_verify": "Уточнить документацию, права и тестовый доступ."}],
        data_flow=["Письмо → проверка → учётная система или очередь исключений."],
        implementation_steps=["Изучить существующий проект и уточнить API."], tests=["Проверить повтор и ошибку интеграции."],
        risks=["API недоступен."], assumptions=[], open_questions=["Какой API доступен?"])


def sample_context():
    finding = {"id": 1, "kind": "routine", "title": "Перенос заявок", "excerpt": "Диспетчер переносит заявку вручную.",
               "proposal": "Интеграция с учётной системой.", "source_offset": 0}
    document = {"id": 1, "name": "Тестовый регламент", "report": {"mode": "llm"}, "clarifications": {
        "1": {"revision": uuid4(), "answers": [], "context": "240 операций в месяц"}},
        "estimate": {"1": {"inputs": {"frequency": "240"}, "hours": 24, "net": 18000, "clarification_outdated": False}}}
    return specs.snapshot(document, finding, finding["excerpt"])


class SpecificationTests(TestCase):
    def test_only_selected_scenario_and_current_estimate_are_input_facts(self):
        context = sample_context()
        self.assertEqual(context["confirmed_estimate"]["net"], 18000)
        self.assertEqual(context["scenario"]["id"], 1)
        self.assertEqual(context["warnings"], [])

    def test_outdated_economics_are_not_passed_to_model(self):
        finding = {"id": 1, "title": "Операция", "excerpt": "Ручной ввод"}
        doc = {"id": 1, "name": "doc", "report": {"mode": "partial"},
               "estimate": {"1": {"net": 999999, "clarification_outdated": True}}}
        context = specs.snapshot(doc, finding, "Ручной ввод")
        self.assertIsNone(context["confirmed_estimate"])
        self.assertEqual(len(context["warnings"]), 4)

    def test_digest_tracks_answers_economics_and_process_changes(self):
        context = sample_context()
        for field in ("answers", "confirmed_estimate", "process_steps"):
            changed = deepcopy(context)
            changed[field] = None
            self.assertNotEqual(specs.digest(context), specs.digest(changed))
        row = {"revision": uuid4(), "input_digest": specs.digest(context), "artifact": {"markdown": "Сохранённое ТЗ"}}
        self.assertFalse(specs.public(row, context)["outdated"])
        context["scenario"]["proposal"] += " Изменение."
        self.assertTrue(specs.public(row, context)["outdated"])

    def test_source_window_is_bounded_and_includes_selected_operation(self):
        text = "начало " * 5000 + "ИСКОМАЯ ОПЕРАЦИЯ" + " конец" * 5000
        finding = {"id": 1, "title": "Операция", "excerpt": "ИСКОМАЯ ОПЕРАЦИЯ", "source_offset": text.index("ИСКОМАЯ")}
        context = specs.snapshot({"id": 1, "name": "doc", "report": {"mode": "llm"}}, finding, text)
        self.assertEqual(len(context["source"]["text"]), specs.SOURCE_LIMIT)
        self.assertIn("ИСКОМАЯ ОПЕРАЦИЯ", context["source"]["text"])
        self.assertTrue(any("фрагмент" in item for item in context["warnings"]))

    def test_generation_is_recorded_as_separate_task_and_renders_agent_handoff(self):
        context = sample_context()
        request = specs.GenerateRequest(signature="a" * 64, target="claude", notes="Только локальный запуск.")
        with patch("backend.specifications.llm.complete", return_value=sample_brief()) as complete:
            artifact = specs.generate(context, request, {"account_id": "main", "model": "test-model"}, 1)
        self.assertEqual(complete.call_args.args[0], "specification")
        self.assertIn("Claude Code", artifact["markdown"])
        self.assertIn("Только локальный запуск.", artifact["markdown"])
        self.assertIn("18000", artifact["markdown"])
        self.assertIn("R1.", artifact["markdown"])
        self.assertIn("Приёмка:", artifact["markdown"])
        self.assertIn("Открытые вопросы", artifact["markdown"])
        self.assertIn("не являются гарантиями производительности", artifact["markdown"])
        system = complete.call_args.args[3][0]["content"]
        self.assertIn("НЕ SLA", system)
        self.assertIn("Если репозитория ещё нет", system)

    def test_data_fences_cannot_be_closed_by_embedded_markdown(self):
        text = "```\nисходные данные\n````"
        block = specs.fenced(text)
        self.assertTrue(block.startswith("`````text\n"))
        self.assertTrue(block.endswith("\n`````"))

    def test_unsupported_target_and_excess_notes_are_rejected(self):
        for values in ({"target": "unknown"}, {"notes": "a" * 4001}):
            with self.assertRaises(ValidationError):
                specs.GenerateRequest(signature="a" * 64, **values)

    def test_new_task_inherits_analysis_but_respects_explicit_disable(self):
        selected = {"account_id": "main", "model": "test"}
        with patch("backend.llm.selections", return_value={"analysis": selected}):
            self.assertEqual(llm.selection("specification"), selected)
        with patch("backend.llm.selections", return_value={"analysis": selected, "specification": None}):
            self.assertIsNone(llm.selection("specification"))
