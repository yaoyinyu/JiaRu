"""把完整源图缩放留边，保留每枚甲面的独立训练目标。"""
from __future__ import annotations

import math
import cv2
import numpy as np


def build_whole_frame_input(image_rgb, polygons, *, content_size=512, canvas_size=512, mask_ratio=4):
    """输入为完整RGB和原像素多边形；输出为固定画布、逐甲mask及归一化框。"""
    if (not isinstance(image_rgb, np.ndarray) or image_rgb.dtype != np.uint8 or
            image_rgb.ndim != 3 or image_rgb.shape[2] != 3 or min(image_rgb.shape[:2]) < 1):
        raise ValueError('invalid_whole_frame_rgb')
    if (type(content_size) is not int or type(canvas_size) is not int or
            type(mask_ratio) is not int or not 1 <= content_size <= canvas_size or
            mask_ratio < 1 or canvas_size % mask_ratio):
        raise ValueError('invalid_whole_frame_scale')
    height, width = image_rgb.shape[:2]
    scale = min(content_size / width, content_size / height)
    resized_width = max(1, min(content_size, math.floor(width * scale + .5)))
    resized_height = max(1, min(content_size, math.floor(height * scale + .5)))
    left, top = (canvas_size - resized_width) // 2, (canvas_size - resized_height) // 2
    canvas = np.full((canvas_size, canvas_size, 3), 114, np.uint8)
    canvas[top:top + resized_height, left:left + resized_width] = cv2.resize(
        image_rgb, (resized_width, resized_height), interpolation=cv2.INTER_LINEAR)
    mapped, masks, boxes = [], [], []
    for polygon in polygons:
        points = np.asarray(polygon, np.float64)
        if (points.ndim != 2 or points.shape[1] != 2 or len(points) < 3 or
                not np.isfinite(points).all() or (points < 0).any() or
                (points[:, 0] >= width).any() or (points[:, 1] >= height).any()):
            raise ValueError('invalid_whole_frame_polygon')
        # 按实际整数重采样尺寸映射，完整源图边界与像素网格使用相同变换。
        target = points * np.array([resized_width / width, resized_height / height]) + [left, top]
        low, high = target.min(axis=0), target.max(axis=0)
        if (high <= low).any():
            raise ValueError('degenerate_whole_frame_target')
        mask = np.zeros((canvas_size, canvas_size), np.uint8)
        cv2.fillPoly(mask, [target.astype(np.int32)], 1)
        small = cv2.resize(mask, (canvas_size // mask_ratio, canvas_size // mask_ratio))
        if not small.any():
            raise ValueError('whole_frame_target_lost_at_training_mask_scale')
        mapped.append(target)
        masks.append(small)
        boxes.append(np.concatenate([(low + high) / 2, high - low]) / canvas_size)
    if not mapped:
        raise ValueError('empty_whole_frame_target_list')
    return {
        'image': canvas.transpose(2, 0, 1).copy(),
        'masks': np.stack(masks),
        'bboxes': np.asarray(boxes, np.float32),
        'cls': np.zeros((len(boxes), 1), np.float32),
        'mappedPolygons': mapped,
        'mapping': {'canvasSize': canvas_size, 'contentSize': content_size,
                    'sourceWidth': width, 'sourceHeight': height,
                    'resizedWidth': resized_width, 'resizedHeight': resized_height,
                    'padLeft': left, 'padTop': top, 'maskRatio': mask_ratio},
    }
