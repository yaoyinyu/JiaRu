"""仅用内存合成图片和假引擎验证 HTTP 入站；不加载权重、不使用 GPU。"""
from __future__ import annotations

import base64
import io
import json
import queue
import sys
import tempfile
import threading
import unittest
import warnings
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "model" / "VlM_Model"))
import matting  # noqa: E402
import server  # noqa: E402


def image_data(fmt: str = "PNG", size: tuple[int, int] = (32, 16)) -> str:
    with Image.new("RGB", size, (20, 80, 140)) as image:
        buffer = io.BytesIO()
        image.save(buffer, format=fmt, **({"compress_level": 0} if fmt == "PNG" else {}))
    return "data:image/" + fmt.lower() + ";base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class FakeConnection:
    def __init__(self):
        self.timeout = None

    def gettimeout(self):
        return self.timeout

    def settimeout(self, value):
        self.timeout = value


class ImageDecodeTests(unittest.TestCase):
    def test_valid_formats_and_first_frame_geometry_are_retained(self):
        for fmt in ("PNG", "JPEG", "WEBP"):
            with self.subTest(fmt=fmt):
                with matting.decode_image(image_data(fmt), max_side=4096, max_pixels=4096**2, allowed_formats=("PNG", "JPEG", "WEBP")) as result:
                    self.assertEqual(result.size, (32, 16))
                    self.assertEqual(result.mode, "RGB")

    def test_raw_base64_still_works(self):
        source = image_data().split(",", 1)[1]
        self.assertGreater(len(source), 512)
        with matting.decode_image(source, max_side=4096) as result:
            self.assertEqual(result.size, (32, 16))

    def test_oversized_header_is_rejected_before_rgb_conversion(self):
        image = mock.MagicMock(size=(100000, 100000), width=100000, height=100000, format="PNG")
        image.__enter__.return_value = image
        with mock.patch.object(Image, "open", return_value=image):
            with self.assertRaises(ValueError):
                matting.decode_image("synthetic.png", max_side=4096, max_pixels=4096**2)
        image.convert.assert_not_called()

    def test_compressed_png_is_rejected_before_conversion_through_real_decoder(self):
        buffer = io.BytesIO()
        with Image.new("RGB", (5000, 1), (20, 80, 140)) as image:
            image.save(buffer, format="PNG", compress_level=9)
        self.assertLess(len(buffer.getvalue()), 1024)
        source = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
        with mock.patch.object(Image.Image, "convert", side_effect=AssertionError("应在 RGB 转换前拒绝")) as convert:
            with self.assertRaises(ValueError):
                matting.decode_image(source, max_side=4096, max_pixels=4096**2)
        convert.assert_not_called()

    def test_pixel_limit_is_independent_and_checked_before_conversion(self):
        image = mock.MagicMock(size=(500, 500), width=500, height=500, format="PNG")
        image.__enter__.return_value = image
        with mock.patch.object(Image, "open", return_value=image):
            with self.assertRaises(ValueError):
                matting.decode_image("synthetic.png", max_side=4096, max_pixels=10000)
        image.convert.assert_not_called()

    def test_existing_4096_boundary_is_accepted(self):
        with matting.decode_image(image_data(size=(4096, 1)), max_side=4096, max_pixels=4096**2) as result:
            self.assertEqual(result.size, (4096, 1))

    def test_decompression_warning_is_an_ingress_error(self):
        def warning(*_args, **_kwargs):
            warnings.warn("synthetic bomb", Image.DecompressionBombWarning)
        with mock.patch.object(Image, "open", side_effect=warning):
            with self.assertRaises(Image.DecompressionBombWarning):
                matting.decode_image("synthetic.png", max_side=4096)

    def test_http_formats_restricted_while_cli_path_keeps_existing_formats(self):
        with tempfile.TemporaryDirectory(prefix="wevis-synthetic-") as directory:
            source = Path(directory) / "control.bmp"
            with Image.new("RGB", (12, 8)) as image:
                image.save(source)
            with matting.decode_image(str(source)) as result:
                self.assertEqual(result.size, (12, 8))
            with self.assertRaises(ValueError):
                matting.decode_image(str(source), max_side=4096, allowed_formats=("PNG", "JPEG", "WEBP"))

    def test_exif_orientation_does_not_change_coordinate_contract(self):
        buffer = io.BytesIO()
        exif = Image.Exif()
        exif[274] = 6
        with Image.new("RGB", (32, 16)) as image:
            image.save(buffer, format="JPEG", exif=exif)
        source = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
        with matting.decode_image(source, max_side=4096) as result:
            self.assertEqual(result.size, (32, 16))


class HttpIngressTests(unittest.TestCase):
    def setUp(self):
        self.slots = threading.BoundedSemaphore(2)
        self.jobs = queue.Queue(maxsize=1)
        self.engine = SimpleNamespace(model_dir=Path("synthetic"), quant="int4", failures=0)
        server.STATE.clear()
        server.STATE.update(token="", ingress=self.slots, jobs=self.jobs, engine=self.engine)

    def tearDown(self):
        server.STATE.clear()

    def handler(self, payload=None, *, raw=None, length=None):
        body = raw if raw is not None else json.dumps(payload if payload is not None else {"image": image_data()}).encode()
        handler = object.__new__(server.Handler)
        handler.path = "/matte"
        handler.headers = Message()
        handler.headers["Content-Length"] = str(len(body)) if length is None else length
        handler.rfile = io.BytesIO(body)
        handler.connection = FakeConnection()
        handler.responses = []
        handler.reply = lambda status, result: handler.responses.append((status, result))
        return handler

    def assert_all_slots_free(self):
        self.assertTrue(self.slots.acquire(blocking=False))
        self.assertTrue(self.slots.acquire(blocking=False))
        self.assertFalse(self.slots.acquire(blocking=False))
        self.slots.release()
        self.slots.release()

    def test_busy_rejects_before_body_read_or_decode(self):
        self.slots.acquire()
        self.slots.acquire()
        handler = self.handler()
        with mock.patch.object(server, "read_request_body") as read, mock.patch.object(server, "decode_image") as decode:
            handler.do_POST()
        self.assertEqual(handler.responses[0][0], 503)
        read.assert_not_called()
        decode.assert_not_called()
        self.slots.release()
        self.slots.release()

    def test_bad_lengths_and_huge_numeric_headers_fail_cleanly(self):
        for value, expected in (("-1", 400), ("abc", 400), ("9" * 5000, 413), (str(server.MAX_BODY_BYTES + 1), 413)):
            with self.subTest(value=value[:20]):
                handler = self.handler(length=value)
                handler.do_POST()
                self.assertEqual(handler.responses[0][0], expected)
                self.assert_all_slots_free()
        handler = self.handler()
        handler.headers["Content-Length"] = "2"
        handler.do_POST()
        self.assertEqual(handler.responses[0][0], 400)

    def test_invalid_json_objects_and_decode_failure_release_slots(self):
        for raw in (b"[]", b"null", b"{", b'{"image":123}'):
            with self.subTest(raw=raw):
                handler = self.handler(raw=raw)
                handler.do_POST()
                self.assertEqual(handler.responses[0][0], 400)
                self.assert_all_slots_free()
        handler = self.handler()
        with mock.patch.object(server, "decode_image", side_effect=ValueError("synthetic")):
            handler.do_POST()
        self.assertEqual(handler.responses[0][0], 400)
        self.assert_all_slots_free()

    def test_upload_timeout_releases_slots(self):
        handler = self.handler()
        with mock.patch.object(server, "read_request_body", side_effect=TimeoutError()):
            handler.do_POST()
        self.assertEqual(handler.responses[0][0], 408)
        self.assert_all_slots_free()

    def test_full_queue_closes_decoded_image_and_releases_slot(self):
        self.jobs.put_nowait(object())
        image = mock.Mock()
        handler = self.handler()
        with mock.patch.object(server, "decode_image", return_value=image) as decode:
            handler.do_POST()
        self.assertEqual(handler.responses[0][0], 503)
        self.assertEqual(decode.call_args.kwargs["max_side"], 4096)
        self.assertEqual(decode.call_args.kwargs["max_pixels"], 4096**2)
        image.close.assert_called_once()
        self.assert_all_slots_free()

    def test_http_job_timeout_retains_capacity_until_actual_worker_completion(self):
        image = mock.Mock()
        handler = self.handler()
        with mock.patch.object(server, "decode_image", return_value=image), mock.patch.object(server, "JOB_TIMEOUT_S", 0):
            handler.do_POST()
        self.assertEqual(handler.responses[0][0], 504)
        self.assertTrue(self.slots.acquire(blocking=False))
        self.assertFalse(self.slots.acquire(blocking=False))
        self.slots.release()
        job = self.jobs.get_nowait()
        image.close.assert_not_called()
        worker_jobs = queue.Queue()
        worker_jobs.put(job)
        worker_jobs.put(None)
        self.engine.matte = lambda *_args, **_kwargs: {"width": 32, "height": 16, "instances": []}
        server.worker_loop(worker_jobs, self.engine)
        self.assertTrue(job.done.is_set())
        self.assertIsNone(job.error)
        image.close.assert_called_once()
        self.assert_all_slots_free()

    def test_worker_error_releases_slot_and_closes_image(self):
        self.slots.acquire()
        image = mock.Mock()
        job = server.Job(image, "matting", "nails", None, self.slots.release)
        jobs = queue.Queue()
        jobs.put(job)
        jobs.put(None)
        self.engine.matte = mock.Mock(side_effect=RuntimeError("synthetic"))
        server.worker_loop(jobs, self.engine)
        self.assertIsInstance(job.error, RuntimeError)
        self.assertTrue(job.done.is_set())
        image.close.assert_called_once()
        self.assertEqual(self.engine.failures, 1)
        self.assert_all_slots_free()

    def test_reading_deadline_is_total_and_restores_socket_timeout(self):
        handler = self.handler(raw=b"{}")
        handler.rfile = SimpleNamespace(read1=lambda _size: b"{")
        with mock.patch.object(server.time, "monotonic", side_effect=(0.0, 1.0, 31.0)):
            with self.assertRaises(TimeoutError):
                server.read_request_body(handler, 2)
        self.assertIsNone(handler.connection.timeout)

    def test_short_body_is_rejected_without_holding_capacity(self):
        handler = self.handler(raw=b"{}", length="3")
        handler.do_POST()
        self.assertEqual(handler.responses[0][0], 400)
        self.assert_all_slots_free()


if __name__ == "__main__":
    unittest.main()
