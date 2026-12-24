from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch, MagicMock

from .clarifications import Answers, Proposal, propose, save
from .economics import Estimate, calculate
from .feedback import useful_reason


class ClarificationTests(TestCase):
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

