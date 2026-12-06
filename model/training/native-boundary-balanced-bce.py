"""完整原图甲缘带与其余像素各占一半的BCE；保持原像素与FP32。"""
import cv2
import numpy as np
import torch
from torch.nn import functional as F


def native_band(target):
    target = np.asarray(target, dtype=np.bool_)
    edge = target & ~cv2.erode(target.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    return cv2.dilate(edge.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)


def roi_band(target, roi, original_size):
    x, y, side = (int(v) for v in roi)
    width, height = (int(v) for v in original_size)
    if target.shape != (side, side) or min(x, y) < 0 or x + side > width or y + side > height:
        raise ValueError('invalid complete native ROI')
    pads = ((min(3, y), min(3, height-y-side)), (min(3, x), min(3, width-x-side)))
    result = native_band(np.pad(target, pads))
    return result[pads[0][0]:pads[0][0]+side, pads[1][0]:pads[1][0]+side].copy()


def loss(logits, target, band):
    if logits.shape != target.shape or logits.shape != band.shape or logits.ndim != 4 or logits.shape[0] != 1:
        raise ValueError('one complete candidate with identical tensor shapes required')
    if band.dtype != torch.bool or band.device != logits.device:
        raise ValueError('explicit same-candidate boolean band on the same device required')
    values = F.binary_cross_entropy_with_logits(logits, target, reduction='none')
    count = int(band.sum().item())
    if int(torch.count_nonzero(target).item()) == 0 or count in (0, band.numel()):
        return values.mean()
    return 0.5 * values[band].mean() + 0.5 * values[~band].mean()
