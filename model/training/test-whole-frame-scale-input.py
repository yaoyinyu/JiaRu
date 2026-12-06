import importlib.util
from pathlib import Path
import unittest
import numpy as np

spec=importlib.util.spec_from_file_location('whole_frame_scale',Path(__file__).with_name('whole-frame-scale-input.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
build=module.build_whole_frame_input


class WholeFrameScaleInputTests(unittest.TestCase):
    def test_exact_size_preserves_all_rgb_and_two_separate_targets(self):
        image=np.arange(64*64*3,dtype=np.uint8).reshape(64,64,3)
        polygons=[[[1,1],[24,1],[24,24],[1,24]],[[40,40],[62,40],[62,62],[40,62]]]
        out=build(image,polygons,canvas_size=64,content_size=64,mask_ratio=1)
        np.testing.assert_array_equal(out['image'].transpose(1,2,0),image)
        self.assertEqual(out['masks'].shape,(2,64,64))
        self.assertFalse(np.any(out['masks'][0]&out['masks'][1]))

    def test_half_scale_keeps_whole_frame_and_updates_each_target(self):
        image=np.full((60,100,3),[10,60,210],np.uint8)
        polygons=[[[2,2],[15,2],[15,25],[2,25]],[[80,30],[98,30],[98,58],[80,58]]]
        out=build(image,polygons,canvas_size=128,content_size=64,mask_ratio=4)
        mapping=out['mapping']
        self.assertEqual((mapping['resizedWidth'],mapping['resizedHeight']),(64,38))
        self.assertEqual((mapping['padLeft'],mapping['padTop']),(32,45))
        rgb=out['image'].transpose(1,2,0)
        self.assertTrue(np.all(rgb[45:83,32:96]==image[0,0]))
        self.assertTrue(np.all(rgb[:45]==114))
        self.assertTrue(all(mask.any()for mask in out['masks']))
        for original,mapped in zip(polygons,out['mappedPolygons']):
            restored=(mapped-[32,45])/[.64,38/60]
            np.testing.assert_allclose(restored,original,rtol=0,atol=1e-12)
        self.assertTrue(np.all(out['bboxes']>0))

    def test_invalid_or_lost_targets_fail_explicitly(self):
        image=np.zeros((64,64,3),np.uint8)
        for polygon in [[[[-1,0],[3,0],[3,3]]],[[[0,0],[64,0],[64,3]]],[[[1,1],[float('nan'),1],[3,3]]],[]]:
            with self.assertRaises(ValueError):build(image,polygon)
        with self.assertRaisesRegex(ValueError,'lost_at_training_mask_scale'):
            build(image,[[[1,1],[2,1],[2,2],[1,2]]],canvas_size=64,content_size=8,mask_ratio=4)


if __name__=='__main__':unittest.main()
