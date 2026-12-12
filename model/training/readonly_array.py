"""冻结数组的流式身份核验；不创建完整数组的额外字节副本。"""
from __future__ import annotations

import hashlib

import numpy as np


def sha256_contiguous_array(array: np.ndarray, *, chunk_bytes: int = 1024 * 1024) -> str:
    """按C顺序核验数值数组；非连续或对象数组须先另立缓存合同。"""
    if not isinstance(array, np.ndarray) or array.dtype.hasobject:
        raise TypeError('only numeric numpy arrays are supported')
    if not array.flags.c_contiguous:
        raise ValueError('a frozen C-contiguous array is required; implicit copying is forbidden')
    if isinstance(chunk_bytes, bool) or not isinstance(chunk_bytes, int) or chunk_bytes <= 0:
        raise ValueError('chunk_bytes must be a positive integer')
    view = memoryview(array).cast('B')
    digest = hashlib.sha256()
    for offset in range(0, view.nbytes, chunk_bytes):
        digest.update(view[offset:offset + chunk_bytes])
    return digest.hexdigest()
