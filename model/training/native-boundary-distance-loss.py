"""按完整原图真值构造截断有符号距离，监督原尺寸分割输出。"""
import numpy as np
from scipy.ndimage import distance_transform_edt
import torch
from torch.nn import functional as F


def full_distance_target(target):
    """甲内为正、甲外为负；固定截断8原图像素并除以4。"""
    target = np.asarray(target)
    if target.dtype != np.bool_ or target.ndim != 2 or not target.size:
        raise ValueError('complete nonempty-shape boolean source target required')
    if not target.any():
        return np.full(target.shape, -2, dtype=np.float32)
    if target.all():
        raise ValueError('complete source target must include background')
    distance = distance_transform_edt(target) - distance_transform_edt(~target)
    return (np.clip(distance, -8, 8) / 4).astype(np.float32)


def crop_distance_target(target, roi):
    """先计算完整源图距离，再取冻结ROI；零图像解码。"""
    x, y, side = map(int, roi)
    if min(x, y) < 0 or side < 1 or x + side > target.shape[1] or y + side > target.shape[0]:
        raise ValueError('ROI must stay within complete source target')
    return full_distance_target(target)[y:y + side, x:x + side].copy()


def loss(logits, distance, band, *, empty):
    """同原甲缘带/其余像素各半权重；空候选取完整均值。"""
    if logits.shape != distance.shape or logits.shape != band.shape or logits.ndim != 4 or logits.shape[0] != 1:
        raise ValueError('one complete candidate with identical tensor shapes required')
    if logits.dtype != torch.float32 or distance.dtype != torch.float32 or band.dtype != torch.bool:
        raise ValueError('FP32 output/target and boolean band required')
    values = F.smooth_l1_loss(logits, distance, beta=1.0, reduction='none')
    count = int(band.sum().item())
    if empty or count in (0, band.numel()):
        return values.mean()
    return 0.5 * values[band].mean() + 0.5 * values[~band].mean()
