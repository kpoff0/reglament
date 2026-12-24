import os
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

import httpx

from .process_diagrams import MAX_STEPS, Step, build_diagrams, infer_actor


class ProcessDiagramTests(TestCase):
    def test_participant_lanes_use_source_names(self):
        self.assertEqual(infer_actor("После закрытия заявки мастер смены подтверждает результат."), "Мастер смены")
        self.assertEqual(infer_actor("Диспетчер переносит номер в журнал.", "Робот"), "Диспетчер")
        self.assertEqual(infer_actor("Заявка проверяется автоматически."), "Участник не указан")
        self.assertEqual(infer_actor("Инженер ОТК проверяет заявку.", "Инженер ОТК"), "Инженер ОТК")

    def test_source_order_and_scenario_mapping(self):
        text = "Мастер составляет заявку на ремонт.\nДиспетчер вручную переносит номер в журнал.\nНачальник утверждает заявку."
        findings = [{"id": 7, "excerpt": "Диспетчер вручную переносит номер в журнал."}]
        draft = build_diagrams(text, findings)
        self.assertEqual(len(draft["nodes"]), 3)
        self.assertEqual([node["finding_ids"] for node in draft["nodes"]], [[], [7], []])
        self.assertEqual(draft["unmapped_finding_ids"], [])
        for node in draft["nodes"]:
            self.assertIn(node["excerpt"], text)

    def test_model_steps_are_sorted_and_duplicates_removed(self):
        first = Step(title="Подготовка", excerpt="Мастер составляет заявку.")
        second = Step(title="Проверка", excerpt="Диспетчер проверяет заявку.")
        text = first.excerpt + "\n" + second.excerpt
        with patch.dict(os.environ, {"OLLAMA_URL": "http://localhost:11434", "OLLAMA_MODEL": "test"}), \
                patch("backend.process_diagrams.model_steps", return_value=[second, first, first]):
            draft = build_diagrams(text, [], use_model=True)
        self.assertEqual(draft["mode"], "model")
        self.assertEqual([node["title"] for node in draft["nodes"]], ["Подготовка", "Проверка"])

    def test_invented_quote_rejects_entire_model_answer(self):
        with patch.dict(os.environ, {"OLLAMA_URL": "http://localhost:11434", "OLLAMA_MODEL": "test"}), \
                patch("backend.process_diagrams.model_steps", return_value=[Step(title="Оплата", excerpt="Банк отправляет платёж.")]):
            draft = build_diagrams("Мастер составляет заявку.", [], use_model=True)
        self.assertEqual(draft["mode"], "rules")
        self.assertIn("не подтверждён", draft["note"])
        self.assertNotIn("Банк", str(draft["nodes"]))

    def test_unavailable_model_keeps_rules_and_discloses_fallback(self):
        with patch.dict(os.environ, {"OLLAMA_URL": "http://localhost:11434", "OLLAMA_MODEL": "test"}), \
                patch("backend.process_diagrams.model_steps", side_effect=httpx.ConnectError("offline")):
            draft = build_diagrams("Мастер составляет заявку.", [], use_model=True)
        self.assertEqual(draft["mode"], "rules")
        self.assertTrue(draft["note"])

    def test_limit_and_unmapped_scenarios_are_visible(self):
        text = "\n".join(f"Диспетчер проверяет заявку номер {i}." for i in range(30))
        draft = build_diagrams(text, [{"id": 4, "excerpt": "Этой цитаты нет в документе."}])
        self.assertEqual(len(draft["nodes"]), MAX_STEPS)
        self.assertTrue(draft["truncated"])
        self.assertEqual(draft["unmapped_finding_ids"], [4])

    def test_model_coverage_limit_is_disclosed(self):
        quote = "Мастер составляет заявку."
        with patch.dict(os.environ, {"OLLAMA_URL": "http://localhost:11434", "OLLAMA_MODEL": "test"}), \
                patch("backend.process_diagrams.model_steps", return_value=[Step(title="Подготовка", excerpt=quote)]):
            draft = build_diagrams(quote + " " * 13000, [], use_model=True)
        self.assertEqual(draft["examined"], 12000)
        self.assertTrue(draft["truncated"])

    def test_no_actions_does_not_invent_steps(self):
        self.assertEqual(build_diagrams("Информация о компании. Общие положения.", [])["nodes"], [])

    def test_demo_preserves_checks_and_returns(self):
        text = Path(__file__).with_name("demo.txt").read_text(encoding="utf-8")
        draft = build_diagrams(text, [])
        quotes = " ".join(node["excerpt"] for node in draft["nodes"])
        self.assertIn("возвращает", quotes)
        self.assertIn("подтверждает работоспособность", quotes)
        self.assertIn("требуют проверки", draft["assumption"])
