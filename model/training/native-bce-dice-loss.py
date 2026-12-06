"""完整候选甲面的普通BCE与soft Dice联合目标；不改变推理图。"""
import torch
from torch.nn import functional as F

def loss(logits, target, seed, coefficient):
    """单候选完整原图ROI；空目标同样验收，无阈值或后处理。"""
    if logits.shape != target.shape or logits.ndim != 4 or logits.shape[0] != 1:
        raise ValueError('one complete candidate with identical logit/target shapes required')
    if float(coefficient) != 1.0:
        raise ValueError('plain BCE coefficient must be exactly one')
    probability = torch.sigmoid(logits)
    intersection = (probability * target).sum()
    denominator = probability.sum() + target.sum() + 1.0
    dice = 1.0 - (2.0 * intersection + 1.0) / denominator
    return F.binary_cross_entropy_with_logits(logits, target, reduction='mean') + dice
