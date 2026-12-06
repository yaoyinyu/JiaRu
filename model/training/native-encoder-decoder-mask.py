"""保留原分割模型，以连续局部卷积和逐级跳接补充原像素边缘特征。"""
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
_spec = importlib.util.spec_from_file_location('_native_encoder_parallel_base', BASE_SOURCE)
base_network = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = base_network
_spec.loader.exec_module(base_network)

CHANNELS = (8, 16, 24, 32, 48)


def block(inputs, outputs):
    return nn.Sequential(nn.Conv2d(inputs, outputs, 3, padding=1),
                         nn.LeakyReLU(0.1),
                         nn.Conv2d(outputs, outputs, 3, padding=1),
                         nn.LeakyReLU(0.1))


class NativeEncoderDecoderMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.base = base_network.NativeParallelResidualMask()
        self.encoders = nn.ModuleList()
        previous = 6
        for channels in CHANNELS:
            self.encoders.append(block(previous, channels))
            previous = channels
        self.decoders = nn.ModuleList()
        for channels in reversed(CHANNELS[:-1]):
            self.decoders.append(block(previous + channels, channels))
            previous = channels
        self.head = nn.Conv2d(CHANNELS[0], 1, 1)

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
        return self.base(pixels) + self.head(value)[:, :, 13:-13, 13:-13]


def initialize_branch(model, seed, *, nonzero=False):
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for name, layer in model.named_modules():
            if name.startswith('base.') or not isinstance(layer, nn.Conv2d):
                continue
            # 固定种子和适合连续卷积的方差，避免层数增加后信号过小。
            bound = np.sqrt(6.0 / (1.01 * layer.in_channels * layer.kernel_size[0]**2))
            weight = rng.uniform(-bound, bound, tuple(layer.weight.shape)).astype(np.float32)
            bias = np.zeros(tuple(layer.bias.shape), dtype=np.float32)
            if name == 'head' and not nonzero:
                weight.fill(0)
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
    initialize_branch(model, seed)


def initialize(model, seed, *, nonzero=False):
    base_network.initialize(model.base, seed, nonzero=nonzero)
    initialize_branch(model, seed + 2, nonzero=nonzero)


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

    def conv(layer, name, source, activation=True):
        kernel = layer.kernel_size[0]
        tensors.extend([numpy_helper.from_array(layer.weight.detach().cpu().numpy().copy(), name + '_w'),
                        numpy_helper.from_array(layer.bias.detach().cpu().numpy().copy(), name + '_b')])
        nodes.append(helper.make_node('Conv', [source, name + '_w', name + '_b'], [name + '_linear'],
                                      kernel_shape=[kernel, kernel], pads=[kernel // 2] * 4))
        if activation:
            nodes.append(helper.make_node('LeakyRelu', [name + '_linear'], [name], alpha=0.1))
            return name
        return name + '_linear'

    def two_convs(layers, name, source):
        value = conv(layers[0], name + '_0', source)
        return conv(layers[2], name + '_2', value)

    value, skips = 'pixels', []
    for index, layers in enumerate(model.encoders):
        if index:
            pooled = f'pool_{index}'
            nodes.append(helper.make_node('AveragePool', [value], [pooled], kernel_shape=[2, 2], strides=[2, 2]))
            value = pooled
        value = two_convs(layers, f'encoder_{index}', value)
        skips.append(value)
    tensors.append(numpy_helper.from_array(np.asarray([2, 3], dtype=np.int64), 'spatial_axes'))
    previous_channels = CHANNELS[-1]
    for index, (layers, skip, channels) in enumerate(zip(model.decoders, reversed(skips[:-1]), reversed(CHANNELS[:-1]))):
        name = f'decoder_{index}'
        tensors.append(numpy_helper.from_array(np.asarray([1, previous_channels], dtype=np.int64), name + '_prefix'))
        nodes.extend([
            helper.make_node('Shape', [skip], [name + '_skip_shape']),
            helper.make_node('Gather', [name + '_skip_shape', 'spatial_axes'], [name + '_spatial'], axis=0),
            helper.make_node('Concat', [name + '_prefix', name + '_spatial'], [name + '_size'], axis=0),
            helper.make_node('Resize', [value, '', '', name + '_size'], [name + '_upsampled'],
                             mode='linear', coordinate_transformation_mode='half_pixel'),
            helper.make_node('Concat', [skip, name + '_upsampled'], [name + '_joined'], axis=1),
        ])
        value = two_convs(layers, name, name + '_joined')
        previous_channels = channels
    value = conv(model.head, 'head', value, activation=False)
    for name, values in dict(core_starts=[13, 13], core_ends=[-13, -13], core_axes=[2, 3]).items():
        tensors.append(numpy_helper.from_array(np.asarray(values, dtype=np.int64), name))
    nodes.extend([helper.make_node('Slice', [value, 'core_starts', 'core_ends', 'core_axes'], ['delta']),
                  helper.make_node('Add', ['original_logits', 'delta'], ['logits'])])
    graph = helper.make_graph(nodes, 'native_parallel_with_encoder_decoder',
        [helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 6, 'height', 'width'])],
        [helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'out_height', 'out_width'])], initializer=tensors)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)])
    result.ir_version = 9
    onnx.checker.check_model(result)
    return result.SerializeToString()
