"""边界辅助项：二值同构、原图边界、梯度方向和空候选守卫。"""
import ast
import importlib.util
from pathlib import Path
import unittest
import cv2
import numpy as np
import torch

HERE = Path(__file__).resolve().parent


def module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


aux = module(HERE / 'native-boundary-overlap-loss.py', 'boundary_overlap_test')
base = module(HERE / 'native-boundary-balanced-bce.py', 'boundary_bce_test')
source = HERE / 'oneoff/evaluate-pack-v2-stage-a-paired-20261203-v8-decoder-fix-size.py'
nodes = [n for n in ast.parse(source.read_text('utf-8-sig')).body if isinstance(n, ast.FunctionDef) and n.name == 'mask_metrics']
assert len(nodes) == 1
namespace = {}
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), 'exec'), namespace)
metric = namespace['mask_metrics']


class BoundaryOverlapTests(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2)
        self.target = np.zeros((41, 41), bool)
        self.target[9:31, 11:29] = True

    def tensor(self, array):
        return torch.from_numpy(np.asarray(array, np.float32))[None, None]

    def test_binary_support_matches_authority(self):
        for roi, size in [([7, 8, 41], [80, 90]), ([0, 0, 41], [41, 41]), ([0, 8, 41], [41, 49])]:
            for touch in [False, True]:
                target = self.target.copy()
                if touch:
                    target[:13, :17] = True
                for shift in [-4, 0, 3]:
                    with self.subTest(roi=roi, touch=touch, shift=shift):
                        prediction = np.roll(target, shift, axis=1)
                        pads = aux.window_padding(roi, size, target.shape)
                        t = torch.nn.functional.pad(self.tensor(target), pads)
                        p = torch.nn.functional.pad(self.tensor(prediction), pads)
                        tb, pb = aux.boundary_support(t), aux.boundary_support(p)
                        intersection = float((tb * pb).sum())
                        union = float(tb.sum() + pb.sum() - intersection)
                        observed = intersection / union if union else 0.0
                        expected = metric(t.numpy()[0, 0], p.numpy()[0, 0], 2)['boundaryIoU']
                        self.assertEqual(observed, expected)

    def test_binary_empty_and_full_frame(self):
        for target in [np.zeros((41, 41), bool), np.ones((41, 41), bool)]:
            support = aux.boundary_support(self.tensor(target)).numpy()[0, 0]
            edge = target & ~cv2.erode(target.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
            expected = target & cv2.dilate(edge.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
            self.assertTrue(np.array_equal(support, expected))

    def test_complete_roi_guard(self):
        with self.assertRaises(ValueError):
            aux.window_padding([7, 0, 41], [41, 41], (41, 41))

    def test_fp32_guard(self):
        t = self.tensor(self.target)
        with self.assertRaises(ValueError):
            aux.overlap_loss(t.double(), t.double(), [0, 0, 41], [41, 41])

    def test_shape_guard(self):
        t = self.tensor(self.target)
        with self.assertRaises(ValueError):
            aux.overlap_loss(t, t[:, :, :-1], [0, 0, 41], [41, 41])

    def test_finite_directional_gradients(self):
        t = self.tensor(self.target)
        band = self.tensor(base.roi_band(self.target, [7, 8, 41], [80, 90])).bool()
        kernel = np.ones((7, 7), np.uint8)
        cases = [self.target, cv2.dilate(self.target.astype(np.uint8), kernel).astype(bool), cv2.erode(self.target.astype(np.uint8), kernel).astype(bool), np.roll(self.target, 4, axis=1)]
        for i, prediction in enumerate(cases):
            with self.subTest(case=i):
                z = (self.tensor(prediction) * 6 - 3).requires_grad_(True)
                value = aux.loss(z, t, band, [7, 8, 41], [80, 90], base.loss)
                value.backward()
                self.assertTrue(bool(torch.isfinite(value)))
                self.assertTrue(bool(torch.isfinite(z.grad).all()))
                self.assertGreater(int(torch.count_nonzero(z.grad)), 0)
                desired_direction = 2 * t - 1
                self.assertLess(float((z.grad * desired_direction).sum()), 0.0)

    def test_empty_exact_plain_bce_and_gradient(self):
        t = torch.zeros((1, 1, 41, 41), dtype=torch.float32)
        z = torch.linspace(-3, 3, 41 * 41).reshape_as(t).requires_grad_(True)
        band = t.bool()
        observed = aux.loss(z, t, band, [0, 0, 41], [41, 41], base.loss)
        expected = torch.nn.functional.binary_cross_entropy_with_logits(z, t)
        self.assertTrue(torch.equal(observed, expected))
        observed.backward()
        self.assertTrue(bool((z.grad > 0).all()))

    def test_zero_coefficient_exact_base(self):
        t = self.tensor(self.target)
        z = (t * 4 - 2).requires_grad_(True)
        band = self.tensor(base.roi_band(self.target, [0, 0, 41], [41, 41])).bool()
        self.assertTrue(torch.equal(aux.loss(z, t, band, [0, 0, 41], [41, 41], base.loss, 0), base.loss(z, t, band)))

    def test_correct_boundary_preferred_to_shifted(self):
        t = self.tensor(self.target)
        correct = aux.overlap_loss(t * 16 - 8, t, [7, 8, 41], [80, 90])
        shifted = aux.overlap_loss(self.tensor(np.roll(self.target, 4, axis=1)) * 16 - 8, t, [7, 8, 41], [80, 90])
        self.assertLess(float(correct), float(shifted))


if __name__ == '__main__':
    unittest.main(verbosity=2)
