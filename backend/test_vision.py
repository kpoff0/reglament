from io import BytesIO
from unittest import TestCase
from unittest.mock import patch
import zipfile

from PIL import Image, ImageDraw

from .analysis import analyze, ModelFindings
from .analysis_jobs import Paused
from .vision import extract_document, read_visuals, augmented_text, VisualReading


def screenshot():
    image = Image.new("RGB", (700, 300), "white")
    draw = ImageDraw.Draw(image)
    draw.text((30, 40), "Requests -> Copy ID -> Register", fill="black")
    stream = BytesIO()
    image.save(stream, format="PNG")
    return stream.getvalue()


class VisionTests(TestCase):
    def test_docx_preserves_illustrations_with_text(self):
        stream = BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Регламент обработки заявок.</w:t></w:r></w:p></w:body></w:document>')
            archive.writestr("word/media/image1.png", screenshot())
        text, visuals = extract_document("reglament.docx", stream.getvalue())
        self.assertIn("заявок", text)
        self.assertEqual(len(visuals), 1)
        self.assertTrue(visuals[0]["data_url"].startswith("data:image/jpeg;base64,"))

    def test_scanned_pdf_without_text_is_supported(self):
        stream = BytesIO()
        Image.open(BytesIO(screenshot())).convert("RGB").save(stream, format="PDF")
        text, visuals = extract_document("scan.pdf", stream.getvalue())
        self.assertEqual(text, "")
        self.assertEqual(visuals[0]["page"], 1)

    def test_text_only_model_does_not_claim_to_read_an_image(self):
        with patch("backend.vision.supports_images", return_value=False), patch("backend.vision.complete") as call:
            result = read_visuals([{"id": "image-1", "label": "Image", "data_url": "data:image/jpeg;base64,x"}], {"model": "text"})
        self.assertEqual(result[0]["status"], "unread")
        call.assert_not_called()
        self.assertNotIn("data_url", result[0])

    def test_unread_illustrations_make_analysis_partial(self):
        reading = {"id": "image-1", "label": "Image", "status": "unread", "error": "Unavailable"}
        with patch("backend.analysis.read_visuals", return_value=[reading]), patch("backend.analysis.complete", return_value=ModelFindings(findings=[])):
            report = analyze("Описание процесса.", True, {"model": "test"}, visuals=[{}])
        self.assertEqual(report["mode"], "partial")
        self.assertEqual(report["visuals_reviewed"], 0)

    def test_pause_between_images_preserves_first_reading(self):
        visuals = [{"id": f"image-{index}", "label": f"Страница {index}", "data_url": "data:image/jpeg;base64,x"} for index in range(3)]
        checkpoint = []

        def check():
            if checkpoint:
                raise Paused()

        reading = VisualReading(transcription="Заявка на ремонт", description="Показана форма подачи заявки", limitations=[])
        with patch("backend.vision.supports_images", return_value=True), patch("backend.vision.complete", return_value=reading) as complete:
            with self.assertRaises(Paused):
                read_visuals(visuals, {"model": "test"}, before_image=check, after_image=checkpoint.append)
            complete.assert_called_once()
            resumed = read_visuals(visuals, {"model": "test"}, saved=checkpoint)
        self.assertEqual(complete.call_count, 3)
        self.assertEqual([item["id"] for item in resumed], [visual["id"] for visual in visuals])

    def test_recognized_text_has_explicit_visual_ranges(self):
        text, ranges = augmented_text("Регламент.", [{"id": "page-2", "label": "Страница 2", "status": "read", "transcription": "Скопировать заявку в журнал.", "description": "Окна двух систем.", "limitations": []}])
        self.assertIn("Распознано LLM", text)
        self.assertEqual(ranges[0][2], "page-2")
