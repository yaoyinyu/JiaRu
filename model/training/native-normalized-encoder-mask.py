"""在输出头前固定按像素归一化通道均方根，保持原分支与54组学习参数。"""
from __future__ import annotations

import importlib.util
from pathlib import Path
import sys

import numpy as np
import torch
from torch.nn import functional as F

BASE_SOURCE = Path(__file__).with_name('native-encoder-decoder-mask.py')
_spec = importlib.util.spec_from_file_location('_native_normalized_encoder_base', BASE_SOURCE)
base_network = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = base_network
_spec.loader.exec_module(base_network)
EPSILON = 1e-4


def normalize_features(value):
    return value / torch.sqrt(torch.mean(value * value, dim=1, keepdim=True) + EPSILON)


class NativeEncoderDecoderMask(base_network.NativeEncoderDecoderMask):
    def forward(self, pixels):
        skips = []
        value = pixels
        for index, encoder in enumerate(self.encoders):
            if index:
                value = F.avg_pool2d(value, 2, 2)
            value = encoder(value)
            skips.append(value)
        for decoder, skip in zip(self.decoders, reversed(skips[:-1])):
            value = F.interpolate(value, size=skip.shape[-2:], mode='bilinear', align_corners=False)
            value = decoder(torch.cat((skip, value), dim=1))
        return self.base(pixels) + self.head(normalize_features(value))[:, :, 13:-13, 13:-13]


initialize = base_network.initialize
load_base_state = base_network.load_base_state
state_bytes = base_network.state_bytes


def onnx_bytes(model):
    import onnx
    from onnx import helper, numpy_helper

    original = base_network.onnx_bytes(model)
    graph = onnx.load_model_from_string(original)
    heads = [node for node in graph.graph.node if node.op_type == 'Conv' and len(node.input) > 1 and node.input[1] == 'head_w']
    if len(heads) != 1:
        raise ValueError('exactly one learned output head required')
    head = heads[0]
    source = head.input[0]
    index = next(i for i, node in enumerate(graph.graph.node) if node is head)
    nodes = [
        helper.make_node('Mul', [source, source], ['head_norm_squared']),
        helper.make_node('ReduceMean', ['head_norm_squared'], ['head_norm_mean'], axes=[1], keepdims=1),
        helper.make_node('Add', ['head_norm_mean', 'head_norm_epsilon'], ['head_norm_stable']),
        helper.make_node('Sqrt', ['head_norm_stable'], ['head_norm_rms']),
        helper.make_node('Div', [source, 'head_norm_rms'], ['head_norm_features']),
    ]
    graph.graph.initializer.append(numpy_helper.from_array(np.asarray(EPSILON, np.float32), 'head_norm_epsilon'))
    head.input[0] = 'head_norm_features'
    for offset, node in enumerate(nodes):
        graph.graph.node.insert(index + offset, node)
    onnx.checker.check_model(graph)
    return graph.SerializeToString()
