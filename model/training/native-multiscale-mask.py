"""原图细节与两级上下文融合的轻量候选网络；保留原像素输出和同候选 seed。"""
from __future__ import annotations
import io
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class NativeMultiscaleMask(nn.Module):
    def __init__(self):
        super().__init__()
        self.detail = nn.Conv2d(6, 8, 3, padding=1)
        self.context4 = nn.Conv2d(8, 8, 3, padding=1)
        self.context16 = nn.Conv2d(8, 8, 3, padding=1)
        self.fuse = nn.Conv2d(24, 1, 1)

    def forward(self, pixels):
        detail = F.leaky_relu(self.detail(pixels), negative_slope=0.1)
        context4 = F.leaky_relu(self.context4(F.avg_pool2d(detail, 4, 4)), negative_slope=0.1)
        context16 = F.leaky_relu(self.context16(F.avg_pool2d(context4, 4, 4)), negative_slope=0.1)
        size = (pixels.shape[2], pixels.shape[3])
        fused = torch.cat((detail,
                           F.interpolate(context4, size=size, mode='bilinear', align_corners=False),
                           F.interpolate(context16, size=size, mode='bilinear', align_corners=False)), dim=1)
        correction = self.fuse(fused)[:, :, 13:-13, 13:-13]
        return correction + 4.0 * pixels[:, 3:4, 13:-13, 13:-13] - 2.0


def initialize(model, seed, *, nonzero=False):
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for layer in (model.detail, model.context4, model.context16, model.fuse):
            weight = rng.uniform(-0.15, 0.15, tuple(layer.weight.shape)).astype(np.float32)
            bias = rng.uniform(-0.04, 0.04, tuple(layer.bias.shape)).astype(np.float32)
            if layer is model.fuse and not nonzero:
                weight.fill(0); bias.fill(0)
            layer.weight.copy_(torch.from_numpy(weight)); layer.bias.copy_(torch.from_numpy(bias))


def state_bytes(model):
    buffer = io.BytesIO()
    np.savez(buffer, **{name: value.detach().cpu().numpy() for name, value in model.state_dict().items()})
    return buffer.getvalue()


def onnx_bytes(model):
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    nodes = []; tensors = []
    for name, layer, source in [('detail', model.detail, 'pixels'), ('context4', model.context4, 'pooled4'), ('context16', model.context16, 'pooled16')]:
        tensors.extend([numpy_helper.from_array(layer.weight.detach().cpu().numpy().copy(), name + '_w'), numpy_helper.from_array(layer.bias.detach().cpu().numpy().copy(), name + '_b')])
        nodes.append(helper.make_node('Conv', [source, name + '_w', name + '_b'], [name + '_linear'], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
        nodes.append(helper.make_node('LeakyRelu', [name + '_linear'], [name], alpha=0.1))
        if name != 'context16':
            nodes.append(helper.make_node('AveragePool', [name], ['pooled4' if name == 'detail' else 'pooled16'], kernel_shape=[4, 4], strides=[4, 4], pads=[0, 0, 0, 0], ceil_mode=0, count_include_pad=0))
    nodes.append(helper.make_node('Shape', ['detail'], ['full_shape']))
    for name in ('context4', 'context16'):
        nodes.append(helper.make_node('Resize', [name, '', '', 'full_shape'], [name + '_full'], mode='linear', coordinate_transformation_mode='half_pixel'))
    nodes.append(helper.make_node('Concat', ['detail', 'context4_full', 'context16_full'], ['fused'], axis=1))
    tensors.extend([numpy_helper.from_array(model.fuse.weight.detach().cpu().numpy().copy(), 'fuse_w'), numpy_helper.from_array(model.fuse.bias.detach().cpu().numpy().copy(), 'fuse_b')])
    nodes.append(helper.make_node('Conv', ['fused', 'fuse_w', 'fuse_b'], ['correction_full'], kernel_shape=[1, 1]))
    constants = dict(core_starts=np.array([13, 13], np.int64), core_ends=np.array([-13, -13], np.int64), core_axes=np.array([2, 3], np.int64),
                     seed_starts=np.array([3, 13, 13], np.int64), seed_ends=np.array([4, -13, -13], np.int64), seed_axes=np.array([1, 2, 3], np.int64),
                     four=np.array(4, np.float32), minus_two=np.array(-2, np.float32))
    tensors.extend(numpy_helper.from_array(value, name) for name, value in constants.items())
    nodes.extend([helper.make_node('Slice', ['correction_full', 'core_starts', 'core_ends', 'core_axes'], ['correction']),
                  helper.make_node('Slice', ['pixels', 'seed_starts', 'seed_ends', 'seed_axes'], ['seed_core']),
                  helper.make_node('Mul', ['seed_core', 'four'], ['seed_scaled']),
                  helper.make_node('Add', ['correction', 'seed_scaled'], ['uncentered']),
                  helper.make_node('Add', ['uncentered', 'minus_two'], ['logits'])])
    graph = helper.make_graph(nodes, 'native_multiscale_detail_context4_context16_1633',
        [helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 6, 'height', 'width'])],
        [helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'out_height', 'out_width'])], initializer=tensors)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)]); result.ir_version = 9
    onnx.checker.check_model(result)
    return result.SerializeToString()
