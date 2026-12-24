from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch, MagicMock
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError

from .clarifications import Answers, EstimateRequest, Proposal, propose, save
from .economics import Estimate, calculate
from .feedback import useful_reason


class ClarificationTests(TestCase):
    def test_explicit_support_cost_is_required_but_zero_is_allowed(self):
        values = {"frequency": 240, "before": 9, "after": 3, "hourly_cost": 900}
        with self.assertRaises(ValidationError):
            Estimate(**values)
        self.assertEqual(Estimate(**values, monthly_cost=0).monthly_cost, 0)

    def test_estimate_cannot_omit_or_forge_existing_answer_revision(self):
        from .main import estimate
        revision = uuid4()
        db = MagicMock()
        current = {"implementation_reviews": {}, "estimate": {}}
        values = {"frequency": 240, "before": 9, "after": 3, "hourly_cost": 900, "monthly_cost": 3600}
        with patch("backend.main.connect") as connect, patch("backend.main.document", return_value=current), \
                patch("backend.main.scenario", return_value={"kind": "routine", "title": "test", "excerpt": "test", "proposal": "test"}), \
                patch("backend.main.clarifications.load", return_value={"revision": revision}):
            connect.return_value.__enter__.return_value = db
            for supplied in (None, uuid4()):
                with self.assertRaises(HTTPException) as error:
                    estimate(1, 1, EstimateRequest(**values, clarification_revision=supplied))
                self.assertEqual(error.exception.status_code, 409)
            db.execute.assert_not_called()
            result = estimate(1, 1, EstimateRequest(**values, clarification_revision=revision))
            self.assertEqual(result["clarification_revision"], str(revision))
            self.assertEqual(result["net"], 18000)

    def test_empty_follow_up_question_does_not_change_answer_revision(self):
        previous = {"revision": "existing", "answers": [{"question": "Как часто?", "answer": "240 в месяц"}], "context": ""}
        answers = Answers(signature="a" * 64, answers=[{"question": "Как часто?", "answer": "240 в месяц"},
                                                      {"question": "Дополнительный вопрос?", "answer": ""}])
        db = MagicMock()
        with patch("backend.clarifications.load", return_value=previous):
            self.assertEqual(save(db, 1, answers)["revision"], "existing")
        db.execute.assert_not_called()

    def proposal(self):
        return Proposal.model_validate({"values": {
            key: {"value": value, "evidence": evidence, "basis": "Из ответа владельца процесса.", "status": "provided"}
            for key, value, evidence in [("frequency", 4, "4 отчёта в месяц"), ("before", 90, "до 90 минут"),
                ("after", 10, "после 10 минут"), ("hourly_cost", 900, "час 900 рублей"), ("monthly_cost", 500, "поддержка 500 рублей")]
        }, "missing_information": [], "summary": "Данные взяты из ответов, проверьте перед расчётом."})

    def test_answers_produce_traceable_inputs_and_exact_formula(self):
        answer = Answers(signature="a" * 64, answers=[], context="4 отчёта в месяц; до 90 минут; после 10 минут; час 900 рублей; поддержка 500 рублей.")
        with patch("backend.clarifications.complete", return_value=self.proposal()):
            result = propose({"excerpt": "Составление отчёта."}, answer, {"model": "test"}, 1)
        self.assertEqual(result["missing_information"], [])
        estimate = calculate(Estimate.model_validate(result["inputs"]))
        self.assertEqual(estimate["net"], 4300)
        self.assertEqual(estimate["hours"], 5.33)

    def test_unsupported_numbers_remain_missing_not_zero(self):
        answer = Answers(signature="a" * 64, answers=[], context="4 отчёта в месяц")
        with patch("backend.clarifications.complete", return_value=self.proposal()):
            result = propose({"excerpt": "Составление отчёта."}, answer, {"model": "test"}, 1)
        self.assertEqual(result["inputs"], {"frequency": "4.00"})
        self.assertIsNone(result["values"]["after"]["value"])
        self.assertIsNone(result["values"]["monthly_cost"]["value"])

    def test_fractional_monthly_frequency_is_supported(self):
        estimate = Estimate(frequency="4.33", before=90, after=10, hourly_cost=900, monthly_cost=0)
        self.assertEqual(estimate.frequency, Decimal("4.33"))
        self.assertEqual(calculate(estimate)["gross"], 5196)

    def test_vague_refusals_do_not_become_context_examples(self):
        for reason in ["", "не нужно", "Это нам не надо", "просто не нужно нам"]:
            self.assertFalse(useful_reason(reason))
        self.assertTrue(useful_reason("Операция выполняется раз в год."))

