import os
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
import httpx

from . import handoff


def request(**recipients):
    return handoff.HandoffRequest(
        request_id=uuid4(), preview={"title": "Сценарий", "body": "Описание"},
        **recipients,
    )


class HandoffTests(TestCase):
    def test_telegram_person_requires_known_chat_id(self):
        config = {"telegram": "configured"}
        aliases = '[{"name":"Ирина","telegram":"1234","telegram_username":"@irina_example"}]'
        with patch.dict(os.environ, {"HANDOFF_CONTACTS": aliases}):
            self.assertEqual(handoff.resolve(request(telegram="@Irina_Example"), config), {"telegram": "1234"})
            with self.assertRaises(HTTPException) as error:
                handoff.resolve(request(telegram="@unknown"), config)
            self.assertEqual(error.exception.status_code, 422)

    def test_bitrix_assigns_task_to_selected_employee(self):
        response = httpx.Response(200, json={"result": {"task": {"id": 41}}},
                                  request=httpx.Request("POST", "https://portal.bitrix24.ru"))
        with patch("backend.handoff.httpx.post", return_value=response) as post:
            result = handoff.attempt("bitrix", "https://portal.bitrix24.ru/rest/123/example",
                                     "77", "Задача", "[URL]Текст")
        self.assertEqual(result, {"status": "sent", "reference": "41"})
        fields = post.call_args.kwargs["json"]["fields"]
        self.assertEqual(fields["RESPONSIBLE_ID"], 77)
        self.assertEqual(fields["DESCRIPTION"], "［URL］Текст")

    def test_transport_timeout_is_not_reported_as_rejected(self):
        with patch("backend.handoff.httpx.post", side_effect=httpx.ReadTimeout("internal details")):
            result = handoff.attempt("telegram", "123:token", "77", "Задача", "Описание")
        self.assertEqual(result["status"], "unknown")
        self.assertNotIn("internal details", result["message"])

    def test_email_uses_tls_and_single_recipient(self):
        with patch("backend.handoff.smtplib.SMTP") as smtp:
            result = handoff.attempt("email", ("smtp.example.com", 587, "starttls", "app@example.com", "", ""),
                                     "engineer@example.com", "Задача", "Описание")
        self.assertIsNotNone(smtp.return_value.starttls.call_args)
        self.assertEqual(smtp.return_value.send_message.call_args.args[0]["To"], "engineer@example.com")
        self.assertEqual(result["status"], "sent")
        with self.assertRaises(ValueError):
            handoff.address("engineer@example.com,other@example.com")
