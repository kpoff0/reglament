import base64
from io import BytesIO
from struct import pack
from unittest import TestCase
from unittest.mock import patch
import zipfile

import pypdfium2 as pdfium
import pyvips

from .analysis import analyze, ModelFindings
from .analysis_jobs import Paused
from .extract import ImportError
from .vision import extract_document, preview, read_visuals, augmented_text, VisualReading


def screenshot():
    image = pyvips.Image.black(700, 300, bands=3).copy(interpretation="srgb")
    return image.new_from_image([255, 255, 255]).draw_rect([220, 30, 45], 25, 25, 200, 30, fill=True)


class VisionTests(TestCase):
    def test_docx_preserves_illustrations_with_text(self):
        stream = BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Регламент обработки заявок.</w:t></w:r></w:p></w:body></w:document>')
            archive.writestr("word/media/image1.png", screenshot().pngsave_buffer())
        text, visuals = extract_document("reglament.docx", stream.getvalue())
        self.assertIn("заявок", text)
        self.assertEqual(len(visuals), 1)
        self.assertTrue(visuals[0]["data_url"].startswith("data:image/jpeg;base64,"))

    def test_scanned_pdf_without_text_is_supported(self):
        stream = BytesIO()
        with pdfium.PdfDocument.new() as pdf:
            page = pdf.new_page(700, 300)
            image = pdfium.PdfImage.new(pdf)
            image.load_jpeg(BytesIO(screenshot().jpegsave_buffer()))
            image.set_matrix(pdfium.PdfMatrix().scale(700, 300))
            page.insert_obj(image)
            page.gen_content()
            pdf.save(stream)
        text, visuals = extract_document("scan.pdf", stream.getvalue())
        self.assertEqual(text, "")
        self.assertEqual(len(visuals), 1)
        visual = visuals[0]
        self.assertEqual(visual["page"], 1)
        self.assertEqual((visual["width"], visual["height"]), (1190, 510))
        image = pyvips.Image.new_from_buffer(base64.b64decode(visual["data_url"].split(",", 1)[1]), "")
        red, green, blue = image.getpoint(100, 60)
        self.assertGreater(red, 180)
        self.assertLess(max(green, blue), 80)

    def test_preview_rotates_jpeg_using_exif(self):
        image = screenshot()
        image.set_type(pyvips.GValue.gint_type, "orientation", 6)
        visual = preview(image.jpegsave_buffer())
        self.assertEqual((visual["width"], visual["height"]), (300, 700))

    def test_preview_rejects_images_above_pixel_limit(self):
        with self.assertRaisesRegex(ImportError, "20 млн пикселей"):
            preview(pyvips.Image.black(4500, 4500).pngsave_buffer())

    def test_preview_preserves_bmp_colors_and_row_order(self):
        # A 31-pixel row has three padding bytes. BMP stores the blue half first.
        blue_row = bytes([230, 25, 30]) * 31 + bytes(3)
        red_row = bytes([30, 25, 230]) * 31 + bytes(3)
        pixels = blue_row * 16 + red_row * 16
        bmp = (pack("<2sIHHI", b"BM", 54 + len(pixels), 0, 0, 54)
               + pack("<IiiHHIIiiII", 40, 31, 32, 1, 24, 0, len(pixels), 0, 0, 0, 0)
               + pixels)
        visual = preview(bmp)
        self.assertEqual((visual["width"], visual["height"]), (31, 32))
        image = pyvips.Image.new_from_buffer(base64.b64decode(visual["data_url"].split(",", 1)[1]), "")
        self.assertGreater(image.getpoint(10, 4)[0], 200)
        self.assertGreater(image.getpoint(10, 28)[2], 200)
        with self.assertRaisesRegex(ImportError, "BMP повреждено"):
            preview(bmp[:-1])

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
