from decimal import Decimal
import json
import os
from unittest import TestCase
from unittest.mock import patch

import httpx

from . import llm
from .process_diagrams import ModelProcess


class LLMTests(TestCase):
    def account(self):
        return {"id": "main", "name": "Main", "key_env": "TEST_LLM_KEY", "credits_key_env": "TEST_CREDIT_KEY"}

    def response(self, data, status=200):
        return httpx.Response(status, json=data, request=httpx.Request("GET", "https://openrouter.ai/api/v1/test"))

    def test_multiple_connections_only_reference_environment_keys(self):
        raw = [{"id": "one", "key_env": "TEST_LLM_KEY"}, {"id": "two", "key_env": "TEST_OTHER_KEY"}]
        with patch.dict(os.environ, {"OPENROUTER_ACCOUNTS": json.dumps(raw), "TEST_LLM_KEY": "secret-value"}):
            result = llm.accounts()
        self.assertEqual([item["id"] for item in result], ["one", "two"])
        self.assertNotIn("secret-value", json.dumps(result))

    def test_duplicate_and_reserved_connection_ids_are_rejected(self):
        for raw in [[{"id": "local", "key_env": "KEY"}], [{"id": "x", "key_env": "KEY"}] * 2]:
            with self.subTest(raw=raw), patch.dict(os.environ, {"OPENROUTER_ACCOUNTS": json.dumps(raw)}):
                with self.assertRaises(llm.LLMError):
                    llm.accounts()

    def test_balance_is_not_confused_with_key_limit(self):
        with patch.dict(os.environ, {"TEST_LLM_KEY": "inference-secret", "TEST_CREDIT_KEY": "credit-secret"}), \
                patch("backend.llm.fetch_models", return_value=[]), \
                patch("backend.llm.httpx.get", side_effect=[
                    self.response({"data": {"usage": 3, "limit_remaining": 7}}),
                    self.response({"data": {"total_credits": 100, "total_usage": 23}}),
                ]) as get:
            result = llm.inspect_account(self.account())
        self.assertEqual(result["balance"], Decimal(77))
        self.assertEqual(result["limit_remaining"], Decimal(7))
        self.assertEqual(result["key_usage"], Decimal(3))
        self.assertEqual(get.call_args_list[0].kwargs["headers"]["Authorization"], "Bearer inference-secret")
        self.assertEqual(get.call_args_list[1].kwargs["headers"]["Authorization"], "Bearer credit-secret")
        self.assertNotIn("secret", str(result))

    def test_denied_balance_preserves_key_metadata(self):
        with patch.dict(os.environ, {"TEST_LLM_KEY": "secret", "TEST_CREDIT_KEY": "secret"}), \
                patch("backend.llm.fetch_models", return_value=[]), \
                patch("backend.llm.httpx.get", side_effect=[
                    self.response({"data": {"usage": 0, "limit_remaining": None}}),
                    self.response({"error": "denied"}, 403),
                ]):
            result = llm.inspect_account(self.account())
        self.assertIsNone(result["balance"])
        self.assertEqual(result["key_usage"], 0)
        self.assertTrue(result["errors"])

    def test_catalog_filters_non_text_models(self):
        with patch.dict(os.environ, {"TEST_LLM_KEY": "secret"}), patch("backend.llm.httpx.get", return_value=self.response({"data": [
            {"id": "text-model", "created": 1692901234, "architecture": {"output_modalities": ["text"]}},
            {"id": "image-model", "architecture": {"output_modalities": ["image"]}},
        ]})):
            catalog = llm.fetch_models(self.account())
            self.assertEqual([item["id"] for item in catalog], ["text-model"])
            self.assertEqual(catalog[0]['created'], 1692901234)

    def complete(self, content, usage, finish="stop"):
        response = self.response({"choices": [{"message": {"content": content}, "finish_reason": finish}], "usage": usage})
        return patch("backend.llm.httpx.post", return_value=response)

    def test_actual_cost_and_tokens_are_recorded(self):
        content = '```json\n{"steps":[{"title":"Заявка","excerpt":"Мастер составляет заявку."}]}\n```'
        usage = {"prompt_tokens": 100, "completion_tokens": 40, "cost": 0.00123}
        config = {"account_id": "main", "model": "model-a"}
        with patch.dict(os.environ, {"TEST_LLM_KEY": "secret"}), patch("backend.llm.accounts", return_value=[self.account()]), \
                self.complete(content, usage), patch("backend.llm.record_usage") as record:
            result = llm.complete("diagrams", config, ModelProcess, [])
        self.assertEqual(len(result.steps), 1)
        self.assertEqual(record.call_args.args[3:5], (usage, "ok"))

    def test_invalid_or_truncated_answer_still_records_billed_usage(self):
        usage = {"cost": 0.02}
        for content, finish, code in [("invalid JSON", "stop", "invalid_format"), ('{"steps": []}', "length", "truncated")]:
            with self.subTest(finish=finish), patch.dict(os.environ, {"TEST_LLM_KEY": "secret"}), \
                    patch("backend.llm.accounts", return_value=[self.account()]), \
                    self.complete(content, usage, finish), patch("backend.llm.record_usage") as record:
                with self.assertRaises(llm.LLMError):
                    llm.complete("analysis", {"account_id": "main", "model": "model-a"}, ModelProcess, [])
                self.assertEqual(record.call_args.args[3:5], (usage, "error"))
                self.assertEqual(record.call_args.kwargs, {"error_code": code, "provider_status": None})

    def test_provider_http_failure_records_status_without_retaining_the_body(self):
        response = self.response({"error": "private provider details"}, 429)
        with patch.dict(os.environ, {"TEST_LLM_KEY": "secret"}), patch("backend.llm.accounts", return_value=[self.account()]), \
                patch("backend.llm.httpx.post", return_value=response), patch("backend.llm.record_usage") as record:
            with self.assertRaises(llm.LLMError):
                llm.complete("analysis", {"account_id": "main", "model": "test"}, ModelProcess, [])
        self.assertEqual(record.call_args.kwargs, {"error_code": "http_error", "provider_status": 429})
        self.assertNotIn("private provider details", str(record.call_args))

    def test_missing_cost_is_unknown_but_zero_cost_is_known(self):
        self.assertIsNone(llm.number(None))
        self.assertIsNone(llm.number("NaN"))
        self.assertIsNone(llm.number(True))
        self.assertEqual(llm.number("0"), Decimal(0))

    def test_format_diagnostics_do_not_expose_raw_model_output(self):
        secret_input = 'sensitive-private-text'
        content = json.dumps({'steps': [{'title': secret_input}]})
        with patch('backend.llm.accounts', return_value=[self.account()]), patch.dict(os.environ, {'TEST_LLM_KEY': 'secret'}), \
                self.complete(content, {}), patch('backend.llm.record_usage'):
            with self.assertRaises(llm.ResponseFormatError) as error:
                llm.complete('specification', {'account_id': 'main', 'model': 'test'}, ModelProcess, [])
        self.assertIn('missing', str(error.exception))
        self.assertNotIn(secret_input, str(error.exception))
