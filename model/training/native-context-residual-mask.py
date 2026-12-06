"""保留已训练分割图，增加多尺度、扩张卷积与非线性融合的上下文残差。"""
from __future__ import annotations

import copy
import importlib.util
from pathlib import Path
import sys

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

BASE_SOURCE = Path(__file__).with_name('native-parallel-residual-mask.py')
_spec = importlib.util.spec_from_file_location('_native_context_parallel_base', BASE_SOURCE)
base_network = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = base_network
_spec.loader.exec_module(base_network)


class NativeContextResidualMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.base = base_network.NativeParallelResidualMask()
        self.detail = nn.Conv2d(6, 16, 3, padding=1)
        self.context4 = nn.Conv2d(16, 16, 3, padding=1)
        self.context16 = nn.Conv2d(16, 16, 3, padding=1)
        self.dilated2 = nn.Conv2d(16, 16, 3, padding=2, dilation=2)
        self.dilated4 = nn.Conv2d(16, 16, 3, padding=4, dilation=4)
        self.fusion = nn.Conv2d(48, 16, 1)
        self.head = nn.Conv2d(16, 1, 1)

    def forward(self, pixels):
        detail = F.leaky_relu(self.detail(pixels), negative_slope=0.1)
        context4 = F.leaky_relu(self.context4(F.avg_pool2d(detail, 4, 4)), negative_slope=0.1)
        context16 = F.leaky_relu(self.context16(F.avg_pool2d(context4, 4, 4)), negative_slope=0.1)
        deep = F.leaky_relu(self.dilated2(context16), negative_slope=0.1)
        deep = F.leaky_relu(self.dilated4(deep), negative_slope=0.1)
        size = (pixels.shape[2], pixels.shape[3])
        features = torch.cat((detail,
                              F.interpolate(context4, size=size, mode='bilinear', align_corners=False),
                              F.interpolate(deep, size=size, mode='bilinear', align_corners=False)), dim=1)
        fused = F.leaky_relu(self.fusion(features), negative_slope=0.1)
        return self.base(pixels) + self.head(fused)[:, :, 13:-13, 13:-13]


def initialize_context(model, seed, *, nonzero=False):
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for name in ('detail', 'context4', 'context16', 'dilated2', 'dilated4', 'fusion', 'head'):
            layer = getattr(model, name)
            weight = rng.uniform(-0.15, 0.15, tuple(layer.weight.shape)).astype(np.float32)
            bias = rng.uniform(-0.04, 0.04, tuple(layer.bias.shape)).astype(np.float32)
            if name == 'head' and not nonzero:
                weight.fill(0)
                bias.fill(0)
            layer.weight.copy_(torch.from_numpy(weight))
            layer.bias.copy_(torch.from_numpy(bias))


def load_base_state(model, arrays, seed):
    expected = model.base.state_dict()
    if set(arrays) != set(expected):
        raise ValueError('complete original parallel state required')
    state = {}
    for name, value in arrays.items():
        value = np.asarray(value)
        if value.dtype != np.float32 or value.shape != tuple(expected[name].shape) or not np.isfinite(value).all():
            raise ValueError('finite exact-shape FP32 original state required: ' + name)
        state[name] = torch.from_numpy(value.copy())
    model.base.load_state_dict(state, strict=True)
    initialize_context(model, seed)


def initialize(model, seed, *, nonzero=False):
    base_network.initialize(model.base, seed, nonzero=nonzero)
    initialize_context(model, seed + 2, nonzero=nonzero)


state_bytes = base_network.state_bytes


def onnx_bytes(model):
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    original = onnx.load_model_from_string(base_network.onnx_bytes(model.base))
    nodes, tensors = [], []
    for node in original.graph.node:
        value = copy.deepcopy(node)
        for i, name in enumerate(value.input):
            if name and name != 'pixels':
                value.input[i] = 'original_' + name
        for i, name in enumerate(value.output):
            value.output[i] = 'original_' + name
        if value.name:
            value.name = 'original_' + value.name
        nodes.append(value)
    for tensor in original.graph.initializer:
        value = copy.deepcopy(tensor)
        value.name = 'original_' + value.name
        tensors.append(value)

    def conv(name, source, *, dilation=1, activation=True):
        layer = getattr(model, name)
        kernel = layer.kernel_size[0]
        pad = dilation * (kernel // 2)
        tensors.extend([numpy_helper.from_array(layer.weight.detach().cpu().numpy().copy(), name + '_w'),
                        numpy_helper.from_array(layer.bias.detach().cpu().numpy().copy(), name + '_b')])
        nodes.append(helper.make_node('Conv', [source, name + '_w', name + '_b'], [name + '_linear'],
                                      kernel_shape=[kernel, kernel], pads=[pad] * 4,
                                      dilations=[dilation, dilation]))
        if activation:
            nodes.append(helper.make_node('LeakyRelu', [name + '_linear'], [name], alpha=0.1))

    conv('detail', 'pixels')
    nodes.append(helper.make_node('AveragePool', ['detail'], ['pooled4'], kernel_shape=[4, 4], strides=[4, 4]))
    conv('context4', 'pooled4')
    nodes.append(helper.make_node('AveragePool', ['context4'], ['pooled16'], kernel_shape=[4, 4], strides=[4, 4]))
    conv('context16', 'pooled16')
    conv('dilated2', 'context16', dilation=2)
    conv('dilated4', 'dilated2', dilation=4)
    nodes.append(helper.make_node('Shape', ['detail'], ['full_shape']))
    for name in ('context4', 'dilated4'):
        nodes.append(helper.make_node('Resize', [name, '', '', 'full_shape'], [name + '_full'],
                                      mode='linear', coordinate_transformation_mode='half_pixel'))
    nodes.append(helper.make_node('Concat', ['detail', 'context4_full', 'dilated4_full'], ['features'], axis=1))
    conv('fusion', 'features')
    conv('head', 'fusion', activation=False)
    for name, values in dict(core_starts=[13, 13], core_ends=[-13, -13], core_axes=[2, 3]).items():
        tensors.append(numpy_helper.from_array(np.asarray(values, dtype=np.int64), name))
    nodes.extend([helper.make_node('Slice', ['head_linear', 'core_starts', 'core_ends', 'core_axes'], ['delta']),
                  helper.make_node('Add', ['original_logits', 'delta'], ['logits'])])
    graph = helper.make_graph(nodes, 'native_parallel3266_context10961',
        [helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 6, 'height', 'width'])],
        [helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'out_height', 'out_width'])], initializer=tensors)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)])
    result.ir_version = 9
    onnx.checker.check_model(result)
    return result.SerializeToString()
