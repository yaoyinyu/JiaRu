"""训练资源硬门及异常权重留存；不授予重试或续训资格。"""
from __future__ import annotations

import ctypes
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import shutil
from typing import Mapping

import psutil


class ResourceLimitError(RuntimeError):
    pass


@dataclass(frozen=True)
class ResourceLimits:
    minimum_available_bytes: int
    minimum_commit_available_bytes: int
    maximum_process_peak_bytes: int
    minimum_disk_free_bytes: int


def resource_sample(directory: Path) -> dict:
    info = psutil.Process().memory_info()
    commit_available = None
    if os.name == 'nt':
        class MemoryStatus(ctypes.Structure):
            _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in [
                    'total_physical', 'available_physical', 'total_pagefile',
                    'available_pagefile', 'total_virtual', 'available_virtual', 'reserved']]
        status = MemoryStatus()
        status.length = ctypes.sizeof(status)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            raise OSError('GlobalMemoryStatusEx failed')
        commit_available = int(status.available_pagefile)
    return dict(availableBytes=int(psutil.virtual_memory().available),
                commitAvailableBytes=commit_available, processRssBytes=int(info.rss),
                processPeakBytes=int(max(info.rss, getattr(info, 'peak_wset', info.rss))),
                diskFreeBytes=int(shutil.disk_usage(directory).free))


def require_resources(directory: Path, limits: ResourceLimits) -> dict:
    sample = resource_sample(directory)
    checks = [
        (sample['availableBytes'] >= limits.minimum_available_bytes, 'physical memory reserve'),
        (sample['processPeakBytes'] <= limits.maximum_process_peak_bytes, 'process peak memory'),
        (sample['diskFreeBytes'] >= limits.minimum_disk_free_bytes, 'disk reserve'),
    ]
    if limits.minimum_commit_available_bytes:
        checks.append((sample['commitAvailableBytes'] is not None and
                       sample['commitAvailableBytes'] >= limits.minimum_commit_available_bytes,
                       'system commit reserve'))
    failed = [name for ok, name in checks if not ok]
    if failed:
        raise ResourceLimitError(', '.join(failed))
    return sample


def save_parameter_snapshot(path: Path, parameters: Mapping) -> dict:
    """独占保存精确FP32参数；仅供取证，不含优化器，不表示可续训。"""
    import torch
    if not parameters:
        raise ValueError('nonempty parameter mapping required')
    state = {}
    for name, value in parameters.items():
        if not isinstance(name, str) or not name or value.dtype != torch.float32:
            raise ValueError('named FP32 tensors required')
        if not bool(torch.isfinite(value).all()):
            raise ValueError('nonfinite parameter snapshot rejected')
        state[name] = value.detach().to(device='cpu', copy=True).contiguous()
    path = Path(path)
    with path.open('xb') as stream:
        torch.save(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    return dict(path=str(path), bytes=path.stat().st_size, sha256=digest,
                tensors=len(state), rawParameterBytes=sum(x.numel()*x.element_size() for x in state.values()),
                optimizerIncluded=False, resumeAllowed=False)
