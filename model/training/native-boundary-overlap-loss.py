"""原图2px内边界重叠的可微辅助项；不改变推理图或评分定义。"""
import torch
from torch.nn import functional as F


def window_padding(roi, original_size, shape):
    x, y, side = map(int, roi)
    width, height = map(int, original_size)
    if tuple(shape) != (side, side) or min(x, y) < 0 or x + side > width or y + side > height:
        raise ValueError('complete same-candidate native ROI required')
    return (min(2, x), min(2, width - x - side), min(2, y), min(2, height - y - side))


def boundary_support(probability):
    """二值输入时精确对应 target & dilate(target & ~erode(target), 5)。"""
    eroded = -F.max_pool2d(-probability, 3, stride=1, padding=1)
    edge = probability - eroded
    near = F.max_pool2d(edge, 5, stride=1, padding=2)
    return probability * near


def overlap_loss(logits, target, roi, original_size):
    if logits.ndim != 4 or logits.shape != target.shape or tuple(logits.shape[:2]) != (1, 1):
        raise ValueError('one complete candidate with matching NCHW tensors required')
    if logits.dtype != torch.float32 or target.dtype != torch.float32 or logits.device != target.device:
        raise ValueError('same-device FP32 logits and binary target required')
    padding = window_padding(roi, original_size, logits.shape[-2:])
    if not bool(torch.count_nonzero(target)):
        return logits.sum() * 0.0
    probability = F.pad(logits.sigmoid(), padding, value=0.0)
    truth = F.pad(target, padding, value=0.0)
    prediction_band = boundary_support(probability)
    truth_band = boundary_support(truth)
    intersection = (prediction_band * truth_band).sum()
    union = prediction_band.sum() + truth_band.sum() - intersection
    return 1.0 - intersection / union.clamp_min(1.0e-6)


def loss(logits, target, band, roi, original_size, base_loss, coefficient=1.0):
    if coefficient < 0:
        raise ValueError('nonnegative fixed auxiliary coefficient required')
    base = base_loss(logits, target, band)
    if coefficient == 0.0 or not bool(torch.count_nonzero(target)):
        return base
    return base + coefficient * overlap_loss(logits, target, roi, original_size)
