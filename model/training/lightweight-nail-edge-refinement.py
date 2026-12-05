"""逐像素轻量甲缘头；保留候选提示，支持带3像素上下文的独立分块。"""
from __future__ import annotations

from pathlib import Path
import numpy as np
import torch
from torch import nn


class LightweightNailEdgeRefiner(nn.Module):
    """RGB与同候选粗遮罩输入；输出logits，有限空mask表示拒识。"""

    halo = 3
    input_channels = 4

    def __init__(self) -> None:
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(4, 8, 3, padding=1), nn.ReLU(),
            nn.Conv2d(8, 8, 3, padding=1, groups=8), nn.ReLU(),
            nn.Conv2d(8, 8, 1), nn.ReLU(),
            nn.Conv2d(8, 8, 3, padding=1, groups=8), nn.ReLU(),
            nn.Conv2d(8, 1, 1),
        )

    def forward(self, pixels: torch.Tensor) -> torch.Tensor:
        return self.layers(pixels)


class CompactNailEdgeRefiner(nn.Module):
    """同7×7感受范围的两层标准卷积，供独立运行预算控制。"""

    halo = 3
    input_channels = 4

    def __init__(self) -> None:
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(4, 4, 1), nn.ReLU(),
            nn.Conv2d(4, 1, 7, padding=3),
        )

    def forward(self, pixels: torch.Tensor) -> torch.Tensor:
        return self.layers(pixels)


def initialize_nonzero_interface_control(model: LightweightNailEdgeRefiner, seed: int) -> None:
    """确定性未训练控制，仅检查接口、算子与成本，不参与质量选择。"""
    rng = np.random.default_rng(seed)
    with torch.no_grad():
        for layer in model.layers:
            if not isinstance(layer, nn.Conv2d):
                continue
            values = rng.uniform(-0.15, 0.15, tuple(layer.weight.shape)).astype(np.float32)
            if layer.groups == 8:
                values[:, 0, 1, 1] += np.float32(0.8)
            elif layer.kernel_size == (1, 1) and layer.out_channels == 8:
                values[np.arange(8), np.arange(8), 0, 0] += np.float32(0.8)
            layer.weight.copy_(torch.from_numpy(values))
            layer.bias.fill_(0.02 if layer.out_channels == 8 else -0.01)


def export_lightweight_refiner(model: LightweightNailEdgeRefiner, destination: Path) -> None:
    """直接逐层导出标准算子，避免追踪额外消耗模型前向预算。"""
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    nodes, initializers = [], []
    previous = "pixels"
    for index, layer in enumerate(model.layers):
        output = "logits" if index == len(model.layers) - 1 else f"layer_{index}"
        if isinstance(layer, nn.Conv2d):
            weight, bias = f"weight_{index}", f"bias_{index}"
            initializers.extend([
                numpy_helper.from_array(layer.weight.detach().cpu().numpy().copy(), weight),
                numpy_helper.from_array(layer.bias.detach().cpu().numpy().copy(), bias),
            ])
            py, px = layer.padding
            nodes.append(helper.make_node("Conv", [previous, weight, bias], [output],
                kernel_shape=list(layer.kernel_size), pads=[py, px, py, px],
                strides=[1, 1], group=layer.groups))
        elif isinstance(layer, nn.ReLU):
            nodes.append(helper.make_node("Relu", [previous], [output]))
        else:
            raise ValueError(f"unsupported refiner layer: {type(layer).__name__}")
        previous = output
    graph = helper.make_graph(nodes, "lightweight_nail_edge_refiner", [
        helper.make_tensor_value_info("pixels", TensorProto.FLOAT, [1, 4, "height", "width"]),
    ], [helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 1, "height", "width"])],
        initializer=initializers)
    exported = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    exported.ir_version = 9
    onnx.checker.check_model(exported)
    with destination.open("xb") as output:
        output.write(exported.SerializeToString())
