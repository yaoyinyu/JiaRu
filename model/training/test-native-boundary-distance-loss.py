"""检查距离目标符号、完整图裁取及损失修边方向。"""
from pathlib import Path
import importlib.util
import unittest
import numpy as np
import torch

spec = importlib.util.spec_from_file_location('distance_loss', Path(__file__).with_name('native-boundary-distance-loss.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class BoundaryDistanceTests(unittest.TestCase):
    def test_full_geometry_sign_and_crop(self):
        target = np.zeros((41, 47), dtype=bool)
        target[10:30, 9:28] = True
        d = module.full_distance_target(target)
        self.assertTrue(np.array_equal(d > 0, target))
        self.assertEqual(float(d[10, 15]), 0.25)
        self.assertEqual(float(d[9, 15]), -0.25)
        self.assertEqual(float(d[20, 18]), 2)
        self.assertEqual(float(d[0, 0]), -2)
        self.assertTrue(np.array_equal(module.crop_distance_target(target, (5, 6, 30)), d[6:36, 5:35]))

    def test_wrong_sign_gradients_and_independent_formula(self):
        z = torch.tensor([[[[-0.3, 0.4, 0.0, 0.1]]]], dtype=torch.float32, requires_grad=True)
        d = torch.tensor([[[[0.25, -0.25, 2.0, -2.0]]]], dtype=torch.float32)
        band = torch.tensor([[[[True, True, False, False]]]])
        value = module.loss(z, d, band, empty=False)
        value.backward()
        difference = z.detach().numpy() - d.numpy()
        expected_gradient = np.clip(difference, -1, 1) * 0.25
        self.assertTrue(np.allclose(z.grad.numpy(), expected_gradient, atol=1e-7, rtol=0))
        self.assertTrue(np.all(z.grad.numpy()[d.numpy() > 0] < 0))
        self.assertTrue(np.all(z.grad.numpy()[d.numpy() < 0] > 0))
        expected = np.where(np.abs(difference) < 1, difference**2/2, np.abs(difference)-0.5).mean()
        self.assertAlmostEqual(float(value.detach()), float(expected), places=6)

    def test_empty_target(self):
        target = np.zeros((13, 17), dtype=bool)
        self.assertTrue(np.array_equal(module.full_distance_target(target), np.full(target.shape, -2, np.float32)))
        z = torch.ones((1, 1, 13, 17), requires_grad=True)
        value = module.loss(z, torch.full_like(z, -2), torch.zeros_like(z, dtype=torch.bool), empty=True)
        value.backward()
        self.assertTrue(bool((z.grad > 0).all()))


if __name__ == '__main__':
    unittest.main()
