"""保留完整多尺度模型，增加原尺寸三层边缘残差；新增输出头初始化为零。"""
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
_spec = importlib.util.spec_from_file_location('_native_edge_parallel_base', BASE_SOURCE)
base_network = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = base_network
_spec.loader.exec_module(base_network)


class NativeEdgeResidualMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.base = base_network.NativeParallelResidualMask()
        self.edge1 = nn.Conv2d(6, 16, 3, padding=1)
        self.edge2 = nn.Conv2d(16, 16, 3, padding=1)
        self.edge3 = nn.Conv2d(16, 16, 3, padding=1)
        self.edge_head = nn.Conv2d(16, 1, 1)

    def forward(self, pixels):
        detail = F.leaky_relu(self.edge1(pixels), negative_slope=0.1)
        detail = F.leaky_relu(self.edge2(detail), negative_slope=0.1)
        detail = F.leaky_relu(self.edge3(detail), negative_slope=0.1)
        delta = self.edge_head(detail)[:, :, 13:-13, 13:-13]
        return self.base(pixels) + delta


def initialize_edge(model, seed, *, nonzero=False):
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for layer in (model.edge1, model.edge2, model.edge3, model.edge_head):
            weight = rng.uniform(-0.15, 0.15, tuple(layer.weight.shape)).astype(np.float32)
            bias = rng.uniform(-0.04, 0.04, tuple(layer.bias.shape)).astype(np.float32)
            if layer is model.edge_head and not nonzero:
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
    initialize_edge(model, seed)


def initialize(model, seed, *, nonzero=False):
    base_network.initialize(model.base, seed, nonzero=nonzero)
    initialize_edge(model, seed + 2, nonzero=nonzero)


state_bytes = base_network.state_bytes


def onnx_bytes(model):
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    base = onnx.load_model_from_string(base_network.onnx_bytes(model.base))
    nodes, tensors = [], []
    for node in base.graph.node:
        item = copy.deepcopy(node)
        for i, name in enumerate(item.input):
            if name and name != 'pixels':
                item.input[i] = 'original_' + name
        for i, name in enumerate(item.output):
            item.output[i] = 'original_' + name
        if item.name:
            item.name = 'original_' + item.name
        nodes.append(item)
    for value in base.graph.initializer:
        item = copy.deepcopy(value)
        item.name = 'original_' + item.name
        tensors.append(item)
    source = 'pixels'
    for name in ('edge1', 'edge2', 'edge3', 'edge_head'):
        layer = getattr(model, name)
        tensors.extend([numpy_helper.from_array(layer.weight.detach().cpu().numpy().copy(), name + '_w'),
                        numpy_helper.from_array(layer.bias.detach().cpu().numpy().copy(), name + '_b')])
        kernel = 1 if name == 'edge_head' else 3
        nodes.append(helper.make_node('Conv', [source, name + '_w', name + '_b'], [name + '_linear'],
                                      kernel_shape=[kernel, kernel], pads=[kernel // 2] * 4))
        if name != 'edge_head':
            nodes.append(helper.make_node('LeakyRelu', [name + '_linear'], [name], alpha=0.1))
            source = name
    for name, value in dict(edge_starts=[13, 13], edge_ends=[-13, -13], edge_axes=[2, 3]).items():
        tensors.append(numpy_helper.from_array(np.array(value, dtype=np.int64), name))
    nodes.extend([helper.make_node('Slice', ['edge_head_linear', 'edge_starts', 'edge_ends', 'edge_axes'], ['edge_delta']),
                  helper.make_node('Add', ['original_logits', 'edge_delta'], ['logits'])])
    graph = helper.make_graph(nodes, 'native_parallel3266_edge5537',
        [helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 6, 'height', 'width'])],
        [helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'out_height', 'out_width'])], initializer=tensors)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)])
    result.ir_version = 9
    onnx.checker.check_model(result)
    return result.SerializeToString()
