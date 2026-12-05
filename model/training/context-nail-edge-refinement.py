"""候选颜色/粗边位置输入的逐像素精修和独立拒识头。"""
from pathlib import Path
import numpy as np
import torch
from torch import nn


class ContextNailEdgeRefiner(nn.Module):
    input_channels = 8

    def __init__(self, negative_slope: float = 0.0):
        super().__init__()
        if negative_slope not in (0.0, 0.1):
            raise ValueError('negative_slope must be 0.0 or 0.1')
        activation = lambda: nn.LeakyReLU(negative_slope) if negative_slope else nn.ReLU()
        self.features = nn.Sequential(nn.Conv2d(8, 16, 1), activation(), nn.Conv2d(16, 8, 1), activation())
        self.mask = nn.Conv2d(8, 1, 1)
        self.presence = nn.Linear(8, 1)

    def forward(self, pixels):
        features = self.features(pixels)
        return self.mask(features), self.presence(features.mean(dim=(2, 3)))


def initialize_nonzero_context_control(model: ContextNailEdgeRefiner, seed: int):
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for parameter in model.parameters():
            parameter.copy_(torch.from_numpy(rng.uniform(-.2, .2, tuple(parameter.shape)).astype(np.float32)))


def export_context_refiner(model: ContextNailEdgeRefiner, destination: Path):
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    nodes, initializers = [], []
    previous = 'pixels'
    for index, layer in enumerate(model.features):
        name = f'feature_{index}'
        if isinstance(layer, nn.Conv2d):
            w, b = name+'_weight', name+'_bias'
            initializers.extend([numpy_helper.from_array(layer.weight.detach().numpy().copy(), w), numpy_helper.from_array(layer.bias.detach().numpy().copy(), b)])
            nodes.append(helper.make_node('Conv', [previous, w, b], [name], kernel_shape=[1, 1]))
        elif isinstance(layer, nn.LeakyReLU):
            nodes.append(helper.make_node('LeakyRelu', [previous], [name], alpha=layer.negative_slope))
        else:
            nodes.append(helper.make_node('Relu', [previous], [name]))
        previous = name
    for name, layer in [('mask', model.mask), ('presence', model.presence)]:
        w, b = name+'_weight', name+'_bias'
        initializers.extend([numpy_helper.from_array(layer.weight.detach().numpy().copy(), w), numpy_helper.from_array(layer.bias.detach().numpy().copy(), b)])
        if name == 'mask':
            nodes.append(helper.make_node('Conv', [previous, w, b], ['logits'], kernel_shape=[1, 1]))
        else:
            nodes.append(helper.make_node('ReduceMean', [previous], ['pooled'], axes=[2, 3], keepdims=0))
            nodes.append(helper.make_node('Gemm', ['pooled', w, b], ['presence_logits'], transB=1))
    graph = helper.make_graph(nodes, 'context_nail_edge_refiner', [
        helper.make_tensor_value_info('pixels', TensorProto.FLOAT, [1, 8, 'height', 'width'])], [
        helper.make_tensor_value_info('logits', TensorProto.FLOAT, [1, 1, 'height', 'width']),
        helper.make_tensor_value_info('presence_logits', TensorProto.FLOAT, [1, 1])], initializer=initializers)
    result = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)]);result.ir_version = 9
    onnx.checker.check_model(result)
    with destination.open('xb') as f:f.write(result.SerializeToString())
