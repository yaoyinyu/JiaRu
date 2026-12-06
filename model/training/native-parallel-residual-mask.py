"""保留既有原图分割分支，增加零输出初始化的可学习多尺度残差分支。"""
from __future__ import annotations

import copy
import importlib.util
import io
from pathlib import Path
import sys

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

BASE_SOURCE = Path(__file__).with_name('native-multiscale-mask.py')
_spec = importlib.util.spec_from_file_location('_native_parallel_multiscale_base', BASE_SOURCE)
base_network = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = base_network
_spec.loader.exec_module(base_network)


class NativeParallelResidualMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.base = base_network.NativeMultiscaleMask()
        self.extra = base_network.NativeMultiscaleMask()

    def forward(self, pixels):
        original = self.base(pixels)
        detail = F.leaky_relu(self.extra.detail(pixels), negative_slope=0.1)
        context4 = F.leaky_relu(self.extra.context4(F.avg_pool2d(detail, 4, 4)), negative_slope=0.1)
        context16 = F.leaky_relu(self.extra.context16(F.avg_pool2d(context4, 4, 4)), negative_slope=0.1)
        size = (pixels.shape[2], pixels.shape[3])
        features = torch.cat((detail,
                              F.interpolate(context4, size=size, mode='bilinear', align_corners=False),
                              F.interpolate(context16, size=size, mode='bilinear', align_corners=False)), dim=1)
        delta = self.extra.fuse(features)[:, :, 13:-13, 13:-13]
        return original + delta


def load_base_state(model, arrays, seed):
    """只加载既有分支的完整FP32状态；新增隐藏层确定性初始化，输出层置零。"""
    expected = model.base.state_dict()
    if set(arrays) != set(expected):
        raise ValueError('complete original branch state required')
    state = {}
    for name, value in arrays.items():
        value = np.asarray(value)
        if value.dtype != np.float32 or tuple(value.shape) != tuple(expected[name].shape) or not np.isfinite(value).all():
            raise ValueError('finite original FP32 state with exact shape required: ' + name)
        state[name] = torch.from_numpy(value.copy())
    model.base.load_state_dict(state, strict=True)
    base_network.initialize(model.extra, seed, nonzero=False)


def initialize(model, seed, *, nonzero=False):
    """新图控制使用两条分支的确定性非零状态；控制不参与训练选择。"""
    base_network.initialize(model.base, seed, nonzero=nonzero)
    base_network.initialize(model.extra, seed + 1, nonzero=nonzero)


def state_bytes(model):
    output = io.BytesIO()
    np.savez(output, **{name: value.detach().cpu().numpy() for name, value in model.state_dict().items()})
    return output.getvalue()


def onnx_bytes(model):
    import onnx
    from onnx import TensorProto, helper

    original = onnx.load_model_from_string(base_network.onnx_bytes(model.base))
    extra = onnx.load_model_from_string(base_network.onnx_bytes(model.extra))
    required = {'correction'}
    residual_nodes = []
    for node in reversed(extra.graph.node):
        if required.intersection(node.output):
            residual_nodes.append(node)
            required.update(name for name in node.input if name)
    residual_nodes.reverse()
    residual_initializers = [value for value in extra.graph.initializer if value.name in required]

    def renamed(nodes, initializers, prefix):
        result_nodes, result_initializers = [], []
        for node in nodes:
            value = copy.deepcopy(node)
            for i, name in enumerate(value.input):
                if name and name != 'pixels':
                    value.input[i] = prefix + name
            for i, name in enumerate(value.output):
                value.output[i] = prefix + name
            if value.name:
                value.name = prefix + value.name
            result_nodes.append(value)
        for tensor in initializers:
            value = copy.deepcopy(tensor)
            value.name = prefix + value.name
            result_initializers.append(value)
        return result_nodes, result_initializers

    base_nodes, base_initializers = renamed(original.graph.node, original.graph.initializer, 'base_')
    extra_nodes, extra_initializers = renamed(residual_nodes, residual_initializers, 'extra_')
    nodes = base_nodes + extra_nodes + [helper.make_node('Add', ['base_logits', 'extra_correction'], ['logits'])]
    graph = helper.make_graph(nodes, 'native_parallel_residual_base1633_extra1633',
        [helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 6, 'height', 'width'])],
        [helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'out_height', 'out_width'])],
        initializer=base_initializers + extra_initializers)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)])
    result.ir_version = 9
    onnx.checker.check_model(result)
    return result.SerializeToString()
