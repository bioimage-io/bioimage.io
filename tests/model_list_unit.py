"""The list of models of the nightly test run. Nothing is asked of a real server.

    python3 tests/model_list_unit.py
"""
import asyncio
import contextlib
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import httpx

# The client of the server is not used here, and need not be installed for this.
sys.modules["hypha_rpc"] = mock.MagicMock()
sys.modules["hypha_rpc.utils"] = mock.MagicMock()
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import bioengine_model_test as runner  # noqa: E402


def fetch(models, reports, status=200):
    """Run ``fetch_model_ids`` against made-up answers. Returns the ids, the output, and the summary."""

    def answer(request):
        if "/test-reports/" in request.url.path:
            if reports is None:
                return httpx.Response(503, text="busy")
            return httpx.Response(200, json={"items": [], "total": reports})
        items = [{"id": f"bioimage-io/m{i}", "type": "model"} for i in range(models)]
        items.append({"id": "bioimage-io/a-dataset", "type": "dataset"})
        return httpx.Response(status, json=items)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
            return await runner.fetch_model_ids(client)

    with tempfile.TemporaryDirectory() as folder:
        summary = Path(folder) / "summary.md"
        summary.touch()
        with mock.patch.dict(os.environ, GITHUB_STEP_SUMMARY=str(summary)):
            with contextlib.redirect_stdout(io.StringIO()) as printed:
                ids = asyncio.run(run())
        return ids, printed.getvalue(), summary.read_text(encoding="utf-8")


class ModelList(unittest.TestCase):
    def assert_named(self, title, printed, summary):
        self.assertIn(f"::warning title={title}::", printed)
        self.assertIn(f"## \u26a0\ufe0f {title}", summary)

    def test_lists_the_models_only_and_says_nothing(self):
        ids, printed, summary = fetch(models=192, reports=199)
        self.assertEqual(len(ids), 192)
        self.assertNotIn("a-dataset", ids)
        self.assertEqual((printed, summary), ("", ""))

    def test_an_empty_list_is_an_error(self):
        with self.assertRaisesRegex(RuntimeError, "empty"):
            fetch(models=0, reports=199)

    def test_a_refused_list_is_an_error(self):
        with self.assertRaisesRegex(RuntimeError, "503"):
            fetch(models=3, reports=3, status=503)

    def test_a_short_list_is_tested_and_named(self):
        ids, printed, summary = fetch(models=179, reports=199)
        self.assertEqual(len(ids), 179)
        self.assert_named("The list of models is short", printed, summary)
        self.assertIn("179 models were listed, but there are 199 test reports", summary)

    def test_a_list_just_long_enough_is_not_named(self):
        self.assertEqual(fetch(models=180, reports=199)[1:], ("", ""))

    def test_a_list_that_could_not_be_checked_is_tested_and_named(self):
        for reports in (None, 0):
            with self.subTest(reports=reports):
                ids, printed, summary = fetch(models=5, reports=reports)
                self.assertEqual(len(ids), 5)
                self.assert_named("The list of models could not be checked", printed, summary)
                self.assertIn("5 models were listed", summary)

    def test_the_run_uses_this_list(self):
        async def no_models(_client):
            raise RuntimeError("asked for the list")

        runner.connect_to_server = mock.AsyncMock()
        # With a made-up token the run does not ask for a login.
        token = mock.patch.dict(os.environ, HYPHA_TOKEN="made-up")
        with token, mock.patch.object(runner, "fetch_model_ids", no_models):
            with contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(RuntimeError, "asked for the list"):
                    asyncio.run(runner.test_bmz_models(service_id="made-up"))


if __name__ == "__main__":
    unittest.main()
