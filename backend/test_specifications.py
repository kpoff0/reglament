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
        technology_choice={"tool": "n8n", "rationale": "Простой перенос между двумя источниками подходит для workflow.",
                           "complexity": "medium", "complexity_reason": "Нужна обработка исключений и повторов.",
                           "support_effort": {"hours_low": "1.5", "hours_high": 3}, "support_notes": "Проверять сбои и обновлять доступы.",
                           "alternatives": [{"tool": "Python", "advantages": "Гибкость проверок.", "disadvantages": "Нужно поддерживать сервис."}]},
        suggested_stack=[{"component": "Сервис", "recommendation": "Существующий Python-проект", "reason": "Использовать текущий стек после изучения репозитория."}],
        integrations=[{"system": "Учётная система", "purpose": "Создание заявки", "contract_to_verify": "Уточнить документацию, права и тестовый доступ.", "api_status": "unknown", "evidence": ""}],
        data_flow=[{"stage": "intake", "description": "Получить письмо и разобрать поля."},
                   {"stage": "validation", "description": "Проверить поля и определить ветку."},
                   {"stage": "valid", "description": "Записать валидные данные по согласованному контракту."},
                   {"stage": "exception", "description": "Передать неоднозначные данные человеку без записи до подтверждения и повторной проверки."}],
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

    def test_technology_section_uses_the_confirmed_support_cost_including_zero(self):
        context = sample_context()
        context["confirmed_estimate"]["inputs"]["monthly_cost"] = "0"
        brief = sample_brief()
        brief.technology_choice.tool = "Python и CLIP"
        request = specs.GenerateRequest(signature="a" * 64)
        with patch("backend.specifications.llm.complete", side_effect=[brief, specs.QualityReview(issues=[])]):
            artifact = specs.generate(context, request, {"model": "test"}, 1)
        self.assertEqual(artifact["support_monthly_cost"], "0")
        self.assertIn("Python и CLIP", artifact["markdown"])
        self.assertIn("0 ₽/мес из подтверждённого расчёта", artifact["markdown"])
        self.assertIn("1.5–3 ч/мес", artifact["markdown"])

    def test_technology_repair_can_resend_decimal_effort_without_inventing_a_price(self):
        duplicate, fixed = sample_brief(), sample_brief()
        duplicate.technology_choice.alternatives[0].tool = duplicate.technology_choice.tool
        request = specs.GenerateRequest(signature="a" * 64)
        clear_review = specs.QualityReview(issues=[])
        with patch("backend.specifications.llm.complete", side_effect=[duplicate, clear_review, fixed, clear_review]):
            artifact = specs.generate(sample_context(), request, {"model": "test"}, 1)
        self.assertEqual(artifact["quality_review"]["repairs"], 1)
        self.assertIsNone(artifact["support_monthly_cost"])
        self.assertIn("Денежный ориентир по поддержке требует подтверждённого расчёта", artifact["markdown"])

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
        with patch("backend.specifications.llm.complete", side_effect=[sample_brief(), specs.QualityReview(issues=[])]) as complete:
            artifact = specs.generate(context, request, {"account_id": "main", "model": "test-model"}, 1)
        self.assertEqual(complete.call_args.args[0], "specification")
        self.assertIn("Claude Code", artifact["markdown"])
        self.assertIn("Только локальный запуск.", artifact["markdown"])
        self.assertIn("18000", artifact["markdown"])
        self.assertIn("R1.", artifact["markdown"])
        self.assertIn("Приёмка:", artifact["markdown"])
        self.assertIn("Открытые вопросы", artifact["markdown"])
        self.assertIn("не являются гарантиями производительности", artifact["markdown"])
        self.assertEqual(complete.call_count, 2)
        system = complete.call_args_list[0].args[3][0]["content"]
        self.assertIn("НЕ SLA", system)
        self.assertIn("Если репозитория ещё нет", system)

    def test_numeric_limits_need_explicit_owner_evidence_and_separate_field(self):
        brief, context = sample_brief(), sample_context()
        request = specs.GenerateRequest(signature="a" * 64, notes="SLA не задан.")
        brief.requirements[0].acceptance = "Точность не ниже 95%."
        self.assertTrue(specs.check_structure(brief, context, request))
        brief = sample_brief()
        brief.acceptance_metrics = [specs.AcceptanceMetric(criterion="Точность", value="95%", owner_quote="Точность 95%.")]
        self.assertTrue(specs.check_structure(brief, context, request))
        request.notes = "Согласовано: Точность 95%."
        self.assertEqual(specs.check_structure(brief, context, request), [])
        self.assertIn("Точность: 95%", specs.render({"brief": brief.model_dump(), "target": "codex", "model": "test", "generated_at": "now", "notes": request.notes}, context))

    def test_economic_answer_is_not_a_source_of_acceptance_limits(self):
        brief, context = sample_brief(), sample_context()
        context['answers']['context'] = "После автоматизации 3 минуты на операцию."
        brief.acceptance_metrics = [specs.AcceptanceMetric(criterion="Время", value="3 минуты", owner_quote=context['answers']['context'])]
        self.assertTrue(specs.check_structure(brief, context, specs.GenerateRequest(signature="a" * 64)))

    def test_write_before_validation_is_rejected_and_manual_branch_is_explicit(self):
        brief, context = sample_brief(), sample_context()
        request = specs.GenerateRequest(signature="a" * 64)
        brief.data_flow[1], brief.data_flow[2] = brief.data_flow[2], brief.data_flow[1]
        self.assertTrue(specs.check_structure(brief, context, request))
        brief = sample_brief()
        markdown = specs.render({"brief": brief.model_dump(), "target": "codex", "model": "test", "generated_at": "now", "notes": ""}, context)
        self.assertLess(markdown.index("### Валидация"), markdown.index("### Валидная ветка"))
        self.assertIn("Альтернативная ручная ветка — без записи до подтверждения", markdown)

    def test_api_confirmation_requires_a_grounded_quote(self):
        brief, context = sample_brief(), sample_context()
        brief.integrations[0].api_status = 'confirmed'
        brief.integrations[0].evidence = "Для системы доступен API."
        request = specs.GenerateRequest(signature="a" * 64)
        self.assertTrue(specs.check_structure(brief, context, request))
        request.notes = "Для системы доступен API."
        self.assertEqual(specs.check_structure(brief, context, request), [])

    def test_semantic_review_repairs_unknown_input_wrongly_excluded_from_scope(self):
        original, fixed = sample_brief(), sample_brief()
        original.out_of_scope = ["Получение писем: транспорт неизвестен."]
        issue = specs.QualityReview(issues=[{"code": "input_scope", "description": "Неизвестный вход не является согласованным исключением.", 'path': '/out_of_scope/0', 'quote': original.out_of_scope[0]}])
        with patch('backend.specifications.llm.complete', side_effect=[original, issue, fixed, specs.QualityReview(issues=[])]) as complete:
            artifact = specs.generate(sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)
        self.assertEqual(complete.call_count, 4)
        self.assertEqual(artifact['quality_review'], {'passed': True, 'repairs': 1})
        self.assertEqual(artifact['brief']['out_of_scope'], fixed.out_of_scope)
        repair = complete.call_args_list[2].args[3][-1]['content']
        self.assertIn('отдельную запись integrations', repair)
        self.assertIn('до парсинга и блокирующий вопрос', repair)

    def test_explicit_intake_exclusion_in_assumptions_cannot_pass_even_if_reviewer_misses_it(self):
        bad = sample_brief()
        bad.assumptions = ["Транспорт для получения писем (например, почтовый сервер или API) не входит в рамки задачи."]
        bad.open_questions = ["Какой транспорт используется для получения писем: почта, API или файл?"]
        clear_review = specs.QualityReview(issues=[])
        with patch('backend.specifications.llm.complete', side_effect=[bad, clear_review, bad, clear_review]):
            with self.assertRaisesRegex(specs.QualityError, "исключает необходимый вход"):
                specs.generate(sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)

    def test_semantic_review_accepts_citations_to_hidden_exclusions_and_missing_input_contracts(self):
        brief = sample_brief()
        brief.assumptions = ["Обработчик получает письма сам, подключение к источнику оставим другим исполнителям."]
        comments = specs.QualityReview(issues=[
            {'code': 'input_scope', 'description': 'Не согласована передача писем от других исполнителей.',
             'path': '/assumptions/0', 'quote': brief.assumptions[0]},
            {'code': 'input_scope', 'description': 'Для заявленного приёма нет контракта передачи.',
             'path': '/data_flow/0/description', 'quote': brief.data_flow[0].description},
        ])
        with patch('backend.specifications.llm.complete', return_value=comments):
            issues = specs.review(brief, sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)
        self.assertEqual(len(issues), 2)
        self.assertTrue(all(item.startswith('input_scope') for item in issues))

    def test_agreed_upstream_delivery_does_not_require_replacing_the_mail_transport(self):
        brief = sample_brief()
        brief.in_scope.append("Принять .eml от действующего шлюза и передать его парсеру.")
        brief.out_of_scope.append("Настройка транспорта для получения писем не входит в рамки задачи: письма передаёт действующий шлюз.")
        brief.integrations.append(specs.Integration(system="Действующий шлюз", purpose="Передача .eml обработчику",
                                                    contract_to_verify="Согласовать формат .eml, идентификатор и повторную доставку.",
                                                    api_status="unknown", evidence=""))
        request = specs.GenerateRequest(signature='a'*64, notes="Действующий шлюз передаёт .eml. Почтовый транспорт не меняем.")
        self.assertEqual(specs.check_structure(brief, sample_context(), request), [])

    def test_unrepaired_unsupported_api_fact_cannot_be_saved_as_valid(self):
        bad = sample_brief()
        bad.integrations[0].system = 'Система с публичным API'
        issue = specs.QualityReview(issues=[{"code": "unconfirmed_api", "description": "Доступность API не доказывает публичность.", 'path': '/brief/integrations/0/system', 'quote': 'публичным API'}])
        with patch('backend.specifications.llm.complete', side_effect=[bad, issue, bad, issue]):
            with self.assertRaises(llm.LLMError):
                specs.generate(sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)

    def test_generator_upgrade_marks_previous_draft_outdated(self):
        context = sample_context()
        previous = {**context, 'generator_version': 2}
        row = {'revision': uuid4(), 'input_digest': specs.digest(previous), 'artifact': {'markdown': 'старое ТЗ'}}
        self.assertTrue(specs.public(row, context)['outdated'])

    def test_one_repair_receives_both_structural_and_semantic_defects(self):
        bad, fixed = sample_brief(), sample_brief()
        bad.requirements[0].acceptance = 'Не ниже 95%.'
        bad.data_flow[1], bad.data_flow[2] = bad.data_flow[2], bad.data_flow[1]
        bad.out_of_scope = ['Получение писем: способ неизвестен.']
        bad.integrations[0].api_status = 'confirmed'
        bad.integrations[0].evidence = 'Выдуманная цитата о публичном API.'
        issues = specs.QualityReview(issues=[{'code': 'input_scope', 'description': 'Неизвестный вход надо уточнить, а не исключать.', 'path': '/out_of_scope/0', 'quote': bad.out_of_scope[0]},
                                            {'code': 'unconfirmed_api', 'description': 'Публичность API не подтверждена.', 'path': '/integrations/0/evidence', 'quote': bad.integrations[0].evidence}])
        with patch('backend.specifications.llm.complete', side_effect=[bad, issues, fixed, specs.QualityReview(issues=[])]) as complete:
            artifact = specs.generate(sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)
        self.assertEqual(artifact['quality_review']['repairs'], 1)
        repair = complete.call_args_list[2].args[3][-1]['content']
        for defect in ('Числовой норматив', 'валидации', 'input_scope', 'unconfirmed_api'):
            self.assertIn(defect, repair)

    def test_test_fixture_count_and_http_code_are_not_acceptance_limits(self):
        brief = sample_brief()
        brief.requirements[0].acceptance = 'Повторная обработка 1 письма не создаёт дубликат; ответ HTTP 409 обработан.'
        brief.tests = ['Отправить 2 заявки с одинаковым идентификатором, проверить отсутствие дублей.']
        self.assertEqual(specs.check_structure(brief, sample_context(), specs.GenerateRequest(signature='a'*64, notes='SLA не задан.')), [])

    def test_quality_rejection_reports_concrete_fixable_defects(self):
        error = specs.QualityError(['unconfirmed_api: Публичность API таблицы не подтверждена.'])
        self.assertIn('Публичность API таблицы', str(error))

    def test_reviewer_cannot_reject_unknown_reference_data_or_invent_draft_quotes(self):
        brief = sample_brief()
        comments = specs.QualityReview(issues=[
            {'code': 'unconfirmed_metric', 'description': 'В экономике 3 минуты.', 'path': '/context/confirmed_estimate', 'quote': '3 минуты'},
            {'code': 'input_scope', 'description': 'API ещё не согласован.', 'path': '/open_questions/0', 'quote': brief.open_questions[0]},
            {'code': 'unconfirmed_api', 'description': 'Контракт неизвестен.', 'path': '/integrations/0/contract_to_verify', 'quote': brief.integrations[0].contract_to_verify},
            {'code': 'unconfirmed_api', 'description': 'API unknown.', 'path': '/integrations/0/api_status', 'quote': 'unknown'},
            {'code': 'unconfirmed_api', 'description': 'Придуманное утверждение.', 'path': '/requirements/0/description', 'quote': 'публичный API'},
        ])
        with patch('backend.specifications.llm.complete', return_value=comments):
            self.assertEqual(specs.review(brief, sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1), [])

    def test_malformed_review_is_retried_once_without_relaxing_the_schema(self):
        with patch('backend.specifications.llm.complete', side_effect=[llm.ResponseFormatError('quote: missing'), specs.QualityReview(issues=[])]) as complete:
            self.assertEqual(specs.review(sample_brief(), sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1), [])
        self.assertEqual(complete.call_count, 2)
        with patch('backend.specifications.llm.complete', side_effect=llm.ResponseFormatError('quote: missing')) as complete:
            with self.assertRaises(llm.ResponseFormatError):
                specs.review(sample_brief(), sample_context(), specs.GenerateRequest(signature='a'*64), {'model': 'test'}, 1)
        self.assertEqual(complete.call_count, 2)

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
