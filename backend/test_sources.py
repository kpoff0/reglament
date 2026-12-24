import unittest
from unittest.mock import patch

from .sources import SourceError, SourceRequest, entries


class GoogleFolderLocationTests(unittest.TestCase):
    def test_import_passes_folder_id_to_google_api(self):
        for location in (
            "folder-Ab_12",
            "https://drive.google.com/drive/folders/folder-Ab_12?usp=sharing",
            "https://drive.google.com/drive/u/1/folders/folder-Ab_12/",
        ):
            with self.subTest(location=location), patch("backend.sources.google_page", return_value=[]) as page:
                request = SourceRequest(provider="google", location=location, token="test-token")
                self.assertEqual(list(entries(request)), [])
                self.assertEqual(page.call_args.args[2], "folder-Ab_12")

    def test_invalid_folders_fail_before_google_api_call(self):
        for location in (
            "https://example.com/drive/folders/folder-Ab_12",
            "https://drive.google.com/file/d/file-Ab_12/view",
            "https://drive.google.com:8443/drive/folders/folder-Ab_12",
        ):
            with self.subTest(location=location), patch("backend.sources.google_page") as page:
                request = SourceRequest(provider="google", location=location, token="test-token")
                with self.assertRaisesRegex(SourceError, "ссылку на папку Google Drive"):
                    list(entries(request))
                page.assert_not_called()
