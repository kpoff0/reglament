from decimal import Decimal
import json
from unittest import TestCase
from unittest.mock import patch
from xml.etree import ElementTree as ET

import httpx

from . import analysis, evals, implementation, llm, portfolio, process_graph
from .eval_cases import CASES
from .process_diagrams import Step
from .test_analysis import finding


class EvaluationTests(TestCase):
    def test_synthetic_dataset_has_unique_positive_and_negative_controls(self):
        self.assertTrue(30 <= len(CASES) <= 50)
        self.assertEqual(len({case.id for case in CASES}), len(CASES))
        self.assertGreater(sum(case.kind is None for case in CASES), 0)
        self.assertTrue(all(case.text.count(case.excerpt) == 1 for case in CASES))

    def test_real_pipeline_reports_cost_within_graph_execution(self):
        case = CASES[0]
        item = finding(case.excerpt).model_copy(update={"kind": case.kind})
        response = httpx.Response(200, json={
            "choices": [{"message": {"content": json.dumps({"findings": [item.model_dump()]})}}],
            "usage": {"cost": "0.002", "prompt_tokens": 30, "completion_tokens": 10},
        }, request=httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions"))
        account = {"id": "test", "name": "Test", "key_env": "REGLAMENT_TEST_KEY", "credits_key_env": "REGLAMENT_TEST_KEY"}
        with patch.object(llm, "accounts", return_value=[account]), patch.object(llm, "credential", return_value={}), \
                patch.object(llm, "record_usage"), patch.object(llm.httpx, "post", return_value=response):
            result = evals.evaluate(case, {"account_id": "test", "model": "model"}, False, Decimal("1"))
        self.assertEqual(result["matched_index"], 0)
        self.assertEqual(Decimal(result["analysis_cost"]), Decimal("0.002"))
        self.assertEqual(result["analysis_unknown_cost"], 0)
        runs = [{"model_index": 0, "result": result, "review": None}]
        self.assertEqual(evals.by_model([{}], runs)[0]["f1"], 1)
        runs[0]["review"] = {"finding_index": None, "brief_checks": None}
        score = evals.by_model([{}], runs)[0]
        self.assertEqual((score["fn"], score["fp"], score["f1"]), (1, 1, 0))

    def test_unknown_cost_or_completed_budget_stop_before_next_request(self):
        for meter in (llm.UsageMeter(limit=Decimal("1"), spent=Decimal("1")), llm.UsageMeter(limit=Decimal("1"), unknown=1)):
            with self.subTest(meter=meter), llm.track_usage(meter), patch.object(llm.httpx, "post") as post:
                with self.assertRaises(llm.BudgetError):
                    llm.complete("analysis", {"account_id": "local", "model": "test"}, analysis.ModelFindings, [])
                post.assert_not_called()

    def test_missing_connection_has_no_billable_attempt(self):
        meter = llm.UsageMeter(limit=Decimal("0.02"))
        with llm.track_usage(meter), patch.object(llm, "accounts", return_value=[]), \
                patch.object(llm, "record_usage") as record, patch.object(llm.httpx, "post") as post:
            with self.assertRaises(llm.LLMError):
                llm.complete("analysis", {"account_id": "missing", "model": "test"}, analysis.ModelFindings, [])
        self.assertEqual((meter.requests, meter.unknown), (0, 0))
        record.assert_not_called()
        post.assert_not_called()

    def test_pending_brief_keeps_analysis_and_is_not_counted_as_failure(self):
        case = CASES[0]
        model = {"account_id": "test", "model": "model"}
        analysis_result = {"findings": [], "mode": "llm", "rejected_findings": 0}
        with patch.object(evals, "analyze", return_value=analysis_result) as analyze, \
                patch.object(evals, "case_brief", side_effect=[llm.BudgetError("Порог прогона"), {"markdown": "Проверенное ТЗ"}]):
            first = evals.evaluate(case, model, True, Decimal("1"))
            resumed = evals.evaluate(case, model, True, Decimal("1"), previous=first)
        analyze.assert_called_once()
        self.assertEqual(first["brief_status"], "pending")
        self.assertEqual(evals.by_model([model], [{"model_index": 0, "result": first, "review": None}])[0]["brief_attempts"], 0)
        self.assertEqual(resumed["brief"], "Проверенное ТЗ")


class ProcessGraphTests(TestCase):
    def test_bpmn_has_conditions_parallel_gateways_loop_and_lane_references(self):
        nodes = [("start", "start"), ("fan", "parallel"), ("inspect", "task"), ("store", "task"),
                 ("join", "parallel"), ("check", "decision"), ("repair", "task"), ("end", "end")]
        edges = [("start", "fan", ""), ("fan", "inspect", ""), ("fan", "store", ""), ("inspect", "join", ""),
                 ("store", "join", ""), ("join", "check", ""), ("check", "end", "Да"),
                 ("check", "repair", "Нет"), ("repair", "check", "")]
        graph = process_graph.Graph(nodes=[{"id": key, "title": key, "actor": "Система" if key == "store" else "Специалист", "kind": kind}
                                           for key, kind in nodes],
                                    edges=[{"source": source, "target": target, "label": label} for source, target, label in edges])
        process_graph.validate(graph, set())
        ns = {"b": process_graph.BPMN, "d": process_graph.DI}
        exported = ET.fromstring(process_graph.export_bpmn(graph, "Пример < & >"))
        self.assertEqual(len(exported.findall(".//b:parallelGateway", ns)), 2)
        self.assertEqual(len(exported.findall(".//b:exclusiveGateway", ns)), 1)
        self.assertEqual(len(exported.findall(".//b:flowNodeRef", ns)), len(nodes))
        self.assertEqual(len(exported.findall(".//d:BPMNEdge", ns)), len(edges))
        graph.nodes[1].kind = "decision"
        graph.edges[1].label, graph.edges[2].label = "Первый исход", "Второй исход"
        with self.assertRaisesRegex(ValueError, "нельзя выполнить одновременно"):
            process_graph.validate(graph, set())
        graph.nodes[4].kind = "decision"
        process_graph.validate(graph, set())
        graph.edges[6].label = ""
        with self.assertRaisesRegex(ValueError, "Подпишите"):
            process_graph.validate(graph, set())

    def test_as_is_model_cannot_relabel_source_operations(self):
        node = {"id": "step-1", "title": "Проверить заявку", "actor": "Сотрудник", "finding_ids": []}
        draft = {"nodes": [node]}
        answer = process_graph.Graph.model_validate(process_graph.sequence([node]))
        answer.nodes[1].title, answer.nodes[1].actor = "Отправить выплату", "Сторонняя система"
        with patch.object(llm, "complete", return_value=answer):
            result = process_graph.model_flow(draft, [], {}, 1, "as-is")
        self.assertEqual((result["nodes"][1]["title"], result["nodes"][1]["actor"]), (node["title"], node["actor"]))

    def test_repairs_duplicate_outcome_and_exports_llm_review_with_return(self):
        nodes = [
            {"id": "step-1", "title": "Подготовить заявку", "actor": "Координатор", "finding_ids": []},
            {"id": "step-2", "title": "Взять заявку в работу", "actor": "Инженер", "finding_ids": []},
        ]
        draft = {"nodes": nodes}
        good = process_graph.sequence(nodes)
        good["nodes"][2:2] = [
            {"id": "review", "title": "Проверка LLM: обязательные поля", "actor": process_graph.LLM_REVIEW_ACTOR},
            {"id": "check", "title": "Все поля заполнены?", "actor": process_graph.LLM_REVIEW_ACTOR, "kind": "decision"},
        ]
        good["edges"][1:2] = [
            {"source": "step-1", "target": "review"},
            {"source": "review", "target": "check"},
            {"source": "check", "target": "step-1", "label": "Нужна доработка"},
            {"source": "check", "target": "step-2", "label": "Проверка пройдена"},
        ]
        valid = process_graph.Graph.model_validate(good)
        duplicate = valid.model_copy(deep=True)
        duplicate.edges[3].target = "step-2"
        with patch.object(llm, "complete", side_effect=[duplicate, valid]) as complete:
            result = process_graph.model_flow(draft, [], {}, 1, "to-be", "Заявка должна содержать номер и дату.")
        self.assertEqual(complete.call_count, 2)
        repair = json.loads(complete.call_args.args[3][-1]["content"])
        self.assertIn("check и step-2", repair["validation_error"])
        self.assertEqual(repair["previous_graph"], duplicate.model_dump())
        self.assertEqual(result, valid.model_dump())
        xml = ET.fromstring(process_graph.export_bpmn(valid, "Проверка заявки"))
        ns = {"b": process_graph.BPMN}
        self.assertEqual(xml.find(".//b:exclusiveGateway", ns).get("id"), "Node_check")
        self.assertEqual(
            {flow.attrib["name"]: flow.attrib["targetRef"] for flow in xml.findall(".//b:sequenceFlow", ns)
             if flow.attrib["sourceRef"] == "Node_check"},
            {"Нужна доработка": "Node_step-1", "Проверка пройдена": "Node_step-2"},
        )

    def test_as_is_repairs_single_exit_gateway_from_model(self):
        node = {"id": "step-1", "title": "Обработать заявку", "actor": "Сотрудник", "finding_ids": []}
        sequential = process_graph.Graph.model_validate(process_graph.sequence([node]))
        invalid = sequential.model_copy(deep=True)
        invalid.nodes[1].kind = "parallel"
        with patch.object(llm, "complete", side_effect=[invalid, sequential]) as complete:
            process_graph.model_flow({"nodes": [node]}, [], {}, 1, "as-is")
        repair = json.loads(complete.call_args.args[3][-1]["content"])
        self.assertIn("только один вход и один выход", repair["validation_error"])

    def test_missing_data_returns_to_a_separate_clarification_then_rechecks(self):
        source = {"id": "step-1", "title": "Подготовить обращение", "actor": "Дежурный"}
        graph = process_graph.Graph(nodes=[
            {"id": "start", "title": "Начало", "actor": "Дежурный", "kind": "start"},
            {**source, "base_id": source["id"]},
            {"id": "review", "title": "Проверка LLM", "actor": process_graph.LLM_REVIEW_ACTOR},
            {"id": "ready", "title": "Данных достаточно?", "actor": process_graph.LLM_REVIEW_ACTOR, "kind": "decision"},
            {"id": "clarify", "title": "Уточнить номер заказа и причину обращения", "actor": "Дежурный"},
            {"id": "end", "title": "Дальнейшая обработка", "actor": "Дежурный", "kind": "end"},
        ], edges=[
            {"source": "start", "target": "step-1"},
            {"source": "step-1", "target": "review"},
            {"source": "review", "target": "ready"},
            {"source": "ready", "target": "clarify", "label": "Не хватает данных"},
            {"source": "clarify", "target": "review"},
            {"source": "ready", "target": "end", "label": "Данных достаточно"},
        ])
        base = {source["id"]: source}
        self.assertEqual(process_graph.checked_flow(graph, base, "to-be"), graph.model_dump())
        graph.edges[3].target = "step-1"
        del graph.edges[4]
        del graph.nodes[4]
        with self.assertRaisesRegex(ValueError, "отдельную операцию уточнения"):
            process_graph.checked_flow(graph, base, "to-be")

    def test_diagram_repair_does_not_retry_budget_errors(self):
        with patch.object(llm, "complete", side_effect=llm.BudgetError("Лимит расходов")) as complete:
            with self.assertRaises(llm.BudgetError):
                process_graph.model_flow({"nodes": []}, [], {}, 1, "to-be")
        complete.assert_called_once()

    def test_xml_control_characters_are_rejected_on_save(self):
        graph = process_graph.Graph.model_validate(process_graph.sequence([]))
        graph.nodes[0].title = "Начало\x01"
        with self.assertRaisesRegex(ValueError, "управляющие символы"):
            process_graph.validate(graph, set())
        exported = ET.fromstring(process_graph.export_bpmn(graph, "Имя\x01 документа"))
        self.assertIn("\uFFFD", exported.find(f"{{{process_graph.BPMN}}}process").attrib["name"])

    def test_chunked_generation_reaches_steps_beyond_original_cutoff(self):
        first = CASES[0].excerpt
        last = CASES[1].excerpt
        text = first + "\n" + "Техническое приложение.\n" * 910 + last

        def fragment_results(fragment, *_):
            return [Step(title="Действие", excerpt=quote) for quote in (first, last) if quote in fragment]

        with patch.object(process_graph, "model_steps", side_effect=fragment_results):
            draft = process_graph.draft_nodes(text, [], {"account_id": "local", "model": "test"}, 1)
        self.assertEqual(draft["examined"], len(text))
        self.assertEqual([node["excerpt"] for node in draft["nodes"]], [first, last])


class StableIdentityTests(TestCase):
    def test_legacy_scenario_matches_rephrasing_and_ambiguous_evidence_stays_separate(self):
        old = finding(CASES[0].excerpt).model_dump()
        changed = {**old, "title": "Новая формулировка", "proposal": "Новая формулировка предложения"}
        implementation.reconcile_scenarios([old], [changed])
        self.assertEqual(implementation.scenario_key(old), implementation.scenario_key(changed))
        ambiguous = [{**old, "title": title} for title in ("Предложение A", "Предложение B")]
        implementation.reconcile_scenarios([old], ambiguous)
        self.assertEqual(len({implementation.scenario_key(old), *(implementation.scenario_key(item) for item in ambiguous)}), 3)


class RelationshipTests(TestCase):
    def test_relationship_rejects_ungrounded_or_wrong_document_evidence(self):
        docs = [{"id": 1, "text": CASES[0].text, "name": CASES[0].name}, {"id": 2, "text": CASES[1].text, "name": CASES[1].name}]
        link = {"kind": "dependency", "title": "Пример связи", "explanation": "Пример описания зависимости для проверки цитат.",
                "first": {"document_id": 1, "excerpt": CASES[0].excerpt}, "second": {"document_id": 2, "excerpt": CASES[1].excerpt}}
        invalid = {**link, "first": {"document_id": 1, "excerpt": CASES[1].excerpt}}
        answer = portfolio.Relationships(relations=[invalid, link, link])
        self.assertEqual(len(portfolio.ground_relationships(answer, docs)), 1)
