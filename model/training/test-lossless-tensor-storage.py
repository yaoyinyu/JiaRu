"""无损读取及证据守卫测试；仅在指定临时目录创建小型夹具。"""
import copy
import hashlib
import importlib.util
import lzma
import tempfile
import unittest
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location('tensor_storage', Path(__file__).with_name('lossless-tensor-storage.py'))
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)


class StorageTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / '.tmp/tensor-storage-tests'
        base.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.path = Path(self.temp.name) / 'value.xz'

    def tearDown(self):
        self.temp.cleanup()

    def test_all_supported_bytes_and_endianness(self):
        values = [np.array(3, dtype=np.int32), np.empty((0, 3), np.float32),
                  np.arange(60, dtype=np.uint8).reshape(4, 5, 3), np.eye(7, dtype=bool),
                  np.array([-0., 0., np.inf, -np.inf, np.nan], dtype='>f4'),
                  np.array([1 + 3j, -2j], np.complex64),
                  np.array([0x7fc00001, 0x80000000, 0x7f800000], dtype=np.uint32).view(np.float32)]
        for i, value in enumerate(values):
            path = self.path.with_name(f'{i}.xz')
            contract = storage.write_tensor(path, value)
            actual = storage.read_tensor(path, contract)
            self.assertEqual(actual.shape, value.shape)
            self.assertEqual(actual.dtype.str, value.dtype.str)
            self.assertEqual(actual.tobytes(), value.tobytes())

    def test_noncontiguous_and_copy(self):
        value = np.arange(100, dtype=np.float32).reshape(10, 10)[::2, ::-1]
        contract = storage.write_tensor(self.path, value)
        self.assertEqual(storage.read_tensor(self.path, contract).tobytes(), value.tobytes())
        self.assertTrue(storage.read_tensor(self.path, contract, copy=True).flags.writeable)

    def test_overwrite_rejected_without_mutation(self):
        storage.write_tensor(self.path, np.arange(10, dtype=np.float32))
        before = self.path.read_bytes()
        with self.assertRaises(FileExistsError):
            storage.write_tensor(self.path, np.arange(20, dtype=np.float32))
        self.assertEqual(self.path.read_bytes(), before)

    def test_invalid_descriptor_and_resource_budget(self):
        c = storage.write_tensor(self.path, np.arange(10, dtype=np.float32))
        for patch in [dict(shape=[11]), dict(shape=[True]), dict(dtype='float32'), dict(order='F'), dict(codec='unknown')]:
            with self.assertRaises(ValueError):
                storage.read_tensor(self.path, dict(c, **patch))
        with self.assertRaises(ValueError):
            storage.read_tensor(self.path, c, max_raw_bytes=39)
        with self.assertRaises(ValueError):
            storage.write_tensor(self.path.with_name('object.xz'), np.array([{}], dtype=object))

    def test_encoded_and_raw_corruption_rejected(self):
        c = storage.write_tensor(self.path, np.arange(10, dtype=np.float32))
        with self.assertRaises(ValueError):
            storage.read_tensor(self.path, dict(c, rawSha256='0' * 64))
        data = bytearray(self.path.read_bytes()); data[20] ^= 1
        self.path.write_bytes(data)
        with self.assertRaises(ValueError):
            storage.read_tensor(self.path, c)

    def test_truncation_and_concatenated_stream_rejected(self):
        c = storage.write_tensor(self.path, np.arange(10, dtype=np.float32))
        original = self.path.read_bytes()
        for data in [original[:-1], original + original]:
            self.path.write_bytes(data)
            changed = dict(c, encodedBytes=len(data), encodedSha256=hashlib.sha256(data).hexdigest())
            with self.assertRaises(ValueError):
                storage.read_tensor(self.path, changed)

    def test_decompression_bounded_by_declared_raw_size(self):
        c = storage.write_tensor(self.path, np.arange(4, dtype=np.float32))
        data = lzma.compress(b'\0' * 1024**2, preset=3)
        self.path.write_bytes(data)
        c.update(encodedBytes=len(data), encodedSha256=hashlib.sha256(data).hexdigest())
        with self.assertRaises(ValueError):
            storage.read_tensor(self.path, c)


if __name__ == '__main__':
    unittest.main(verbosity=2)
