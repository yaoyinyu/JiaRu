"""有界无损张量存储：保留原始 dtype、形状和每个字节，同时校验编码前后身份。"""
from __future__ import annotations

import hashlib
import lzma
import math
import os
from pathlib import Path

import numpy as np

SCHEMA = 'lossless-tensor/xz/v1'
CODEC = 'xz-lzma2-preset3-crc64'
DEFAULT_MAX_RAW_BYTES = 512 * 1024**2
CHUNK_BYTES = 1024**2


def _require(value, message):
    if not value:
        raise ValueError(message)


def _description(contract, maximum):
    _require(contract.get('schema') == SCHEMA and contract.get('codec') == CODEC, 'unsupported tensor contract')
    shape = contract.get('shape')
    _require(isinstance(shape, list) and len(shape) <= 8 and all(type(n) is int and n >= 0 for n in shape), 'invalid tensor shape')
    dtype = np.dtype(contract['dtype'])
    _require(dtype.kind in 'buifc' and not dtype.hasobject and dtype.str == contract['dtype'], 'unsupported or ambiguous dtype')
    size = math.prod(shape) * dtype.itemsize
    _require(type(contract.get('rawBytes')) is int and size == contract['rawBytes'], 'shape/dtype byte count mismatch')
    _require(type(maximum) is int and 0 <= size <= maximum, 'raw tensor exceeds reader budget')
    _require(contract.get('order') == 'C', 'unsupported tensor order')
    for key in ('rawSha256', 'encodedSha256'):
        value = contract.get(key)
        _require(isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value), 'invalid SHA-256')
    _require(type(contract.get('encodedBytes')) is int and 0 < contract['encodedBytes'] <= maximum + 8 * CHUNK_BYTES, 'encoded tensor exceeds reader budget')
    return shape, dtype, size


def write_tensor(path, value, *, max_raw_bytes=DEFAULT_MAX_RAW_BYTES):
    """独占创建新文件；失败时保留部分文件，调用方记录失败并另立输出身份。"""
    array = np.asarray(value)
    _require(array.dtype.kind in 'buifc' and not array.dtype.hasobject, 'only numeric tensors are supported')
    _require(array.ndim <= 8 and type(max_raw_bytes) is int and array.nbytes <= max_raw_bytes, 'tensor exceeds writer budget')
    if not array.flags.c_contiguous:
        array = array.copy(order='C')
    raw = memoryview(array.reshape(-1).view(np.uint8))
    raw_hash = hashlib.sha256(raw).hexdigest()
    compressor = lzma.LZMACompressor(format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64, preset=3)
    encoded_hash = hashlib.sha256()
    encoded_size = 0
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('xb') as stream:
        for start in range(0, len(raw), CHUNK_BYTES):
            block = compressor.compress(raw[start:start + CHUNK_BYTES])
            stream.write(block)
            encoded_hash.update(block)
            encoded_size += len(block)
        block = compressor.flush()
        stream.write(block)
        encoded_hash.update(block)
        encoded_size += len(block)
        stream.flush()
        os.fsync(stream.fileno())
    return dict(schema=SCHEMA, codec=CODEC, shape=list(array.shape), dtype=array.dtype.str,
                order='C', rawBytes=array.nbytes, rawSha256=raw_hash,
                encodedBytes=encoded_size, encodedSha256=encoded_hash.hexdigest())


def read_tensor(path, contract, *, max_raw_bytes=DEFAULT_MAX_RAW_BYTES, copy=False):
    """先核验空间上限及编码身份，再有界解压，最后核验原始字节身份。"""
    shape, dtype, expected = _description(contract, max_raw_bytes)
    path = Path(path)
    _require(path.stat().st_size == contract['encodedBytes'], 'encoded length mismatch')
    encoded = path.read_bytes()
    _require(hashlib.sha256(encoded).hexdigest() == contract['encodedSha256'], 'encoded SHA-256 mismatch')
    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_XZ, memlimit=128 * CHUNK_BYTES)
    raw = decoder.decompress(encoded, max_length=expected + 1)
    _require(decoder.eof and not decoder.unused_data and len(raw) == expected, 'truncated, trailing or oversized tensor payload')
    _require(hashlib.sha256(raw).hexdigest() == contract['rawSha256'], 'raw SHA-256 mismatch')
    result = np.frombuffer(raw, dtype=dtype).reshape(shape)
    return result.copy() if copy else result
