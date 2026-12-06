import importlib.util
import unittest
from pathlib import Path
import numpy as np

spec=importlib.util.spec_from_file_location('decode',Path('model/training/decode-whole-frame-native-masks.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


def mapping(w=8,h=8,rw=8,rh=8,left=0,top=0,c=8):
    return dict(canvasSize=c,sourceWidth=w,sourceHeight=h,resizedWidth=rw,resizedHeight=rh,padLeft=left,padTop=top)


class NativeDecodeTests(unittest.TestCase):
    def test_full_frame_nonzero_control(self):
        proto=np.array([[[-1,1],[-1,1]]],np.float32)
        masks,boxes=m.native_masks(proto,np.ones((1,1),np.float32),np.array([[0,0,8,8]],np.float32),mapping())
        expected=np.zeros((1,8,8),bool);expected[:,:,4:]=True
        self.assertTrue(np.array_equal(masks,expected));self.assertEqual(boxes.tolist(),[[0,0,8,8]])

    def test_odd_actual_padding_and_independent_scales(self):
        g=mapping(80,51,8,5,0,1)
        box=np.array([[2,1,6,6]],np.float32)
        out=m.restore_boxes(box,g)
        np.testing.assert_array_equal(out,np.array([[20,0,60,51]],np.float32))
        masks,_=m.native_masks(np.ones((1,2,2),np.float32),np.ones((1,1),np.float32),box,g)
        expected=np.zeros((1,51,80),bool);expected[:,:,20:60]=True
        self.assertTrue(np.array_equal(masks,expected))

    def test_empty_and_negative_outputs(self):
        proto=np.ones((1,2,2),np.float32)
        empty,_=m.native_masks(proto,np.zeros((0,1),np.float32),np.zeros((0,4),np.float32),mapping())
        self.assertEqual(empty.shape,(0,8,8))
        masks,_=m.native_masks(-proto,np.ones((1,1),np.float32),np.array([[0,0,8,8]],np.float32),mapping())
        self.assertEqual(masks.sum(),0)

    def test_odd_padding_preserves_native_edge_location(self):
        proto=np.array([[[-1,-1],[1,1]]],np.float32)
        mask,_=m.native_masks(proto,np.ones((1,1),np.float32),np.array([[0,1,8,6]],np.float32),mapping(80,51,8,5,0,1))
        expected=np.zeros((1,51,80),bool);expected[:,31:]=True
        self.assertTrue(np.array_equal(mask,expected))

    def test_invalid_inputs_rejected(self):
        for g in [mapping(left=-1),mapping(rh=9),mapping(w=0)]:
            with self.assertRaises(ValueError):m.restore_boxes(np.zeros((0,4),np.float32),g)
        with self.assertRaises(ValueError):m.native_masks(np.full((1,2,2),np.nan,np.float32),np.ones((1,1),np.float32),np.ones((1,4),np.float32),mapping())
        with self.assertRaises(ValueError):m.restore_boxes(np.ones((1,4),np.float64),mapping())


if __name__=='__main__':unittest.main()
