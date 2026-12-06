"""逐甲评分与完整RAW存取的真实边界案例。"""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import numpy as np
import cv2


def load(filename):
    path=Path('model/training')/filename
    spec=importlib.util.spec_from_file_location(path.stem.replace('-','_'),path)
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result


m=load('reference-nail-component-metrics.py')
r=load('run-nail-reference-components.py')


def authoritative_boundary(t,p):
    kernel=np.ones((3,3),np.uint8)
    tb=t.astype(np.uint8)-cv2.erode(t.astype(np.uint8),kernel,iterations=1)
    pb=p.astype(np.uint8)-cv2.erode(p.astype(np.uint8),kernel,iterations=1)
    tn=cv2.dilate(tb,np.ones((5,5),np.uint8)).astype(bool)
    pn=cv2.dilate(pb,np.ones((5,5),np.uint8)).astype(bool)
    tb=tb.astype(bool);pb=pb.astype(bool)
    precision=(pb&tn).sum()/max(1,pb.sum());recall=(tb&pn).sum()/max(1,tb.sum())
    f1=2*precision*recall/(precision+recall) if precision+recall else 0.
    union=((t&tn)|(p&pn)).sum()
    return ((t&tn)&(p&pn)).sum()/union if union else 1.,f1


class MetricsTests(unittest.TestCase):
    def setUp(self):
        self.truth=np.zeros((2,20,20),bool)
        self.truth[0,0:8,0:8]=True;self.truth[1,12:19,12:19]=True

    def test_boundary_authoritative_edge_and_random(self):
        rng=np.random.default_rng(9)
        cases=[(t,t.copy()) for t in self.truth]+[(np.ones((20,20),bool),np.ones((20,20),bool))]
        cases += [(rng.random((20,20))>.6,rng.random((20,20))>.6) for _ in range(50)]
        for t,p in cases:
            bi,f1=authoritative_boundary(t,p);actual=m.pair_metrics(t,p)
            self.assertEqual(actual['boundaryIou'],bi);self.assertEqual(actual['boundaryF1'],f1)

    def test_complete_zero_candidates(self):
        v=m.component_variant(self.truth,np.zeros((0,20,20),bool),[])
        self.assertEqual(len(v['truths']),2);self.assertTrue(all(t['matchedCandidateId'] is None for t in v['truths']))

    def test_empty_candidate_rejected_without_fallback(self):
        masks=np.stack([self.truth[0],np.zeros((20,20),bool)])
        v=m.component_variant(self.truth,masks,['a','b'])
        self.assertEqual(v['acceptedCandidateIds'],['a']);self.assertEqual(v['rejectedCandidateIds'],['b'])
        self.assertFalse(v['coarseFallbackUsed']);self.assertEqual(v['truths'][1]['iou'],0.)

    def test_low_iou_preserved_and_unmatched(self):
        masks=self.truth.copy();masks[0,8:12,:]=True
        v=m.component_variant(self.truth,masks,['a','b'])
        self.assertEqual(v['truths'][0]['matchedCandidateId'],None)
        self.assertEqual(v['truths'][0]['bestAssignedCandidateId'],'a')
        self.assertGreater(v['truths'][0]['iou'],0);self.assertEqual(v['spuriousCount'],1)

    def test_order_invariance_including_ties(self):
        masks=np.stack([self.truth[0],self.truth[0],self.truth[1]])
        self.assertEqual(m.component_variant(self.truth,masks,['z','a','m']),
                         m.component_variant(self.truth,masks[[2,0,1]],['m','z','a']))

    def test_duplicate_and_invalid_ids_rejected(self):
        for ids in [['a','a'],['a'],['a','']]:
            with self.assertRaises(ValueError):m.component_variant(self.truth,self.truth,ids)

    def test_shape_and_domain_rejected(self):
        for masks in [self.truth.astype(np.uint8),self.truth[:,:,:19],self.truth[0]]:
            with self.assertRaises(ValueError):m.component_variant(self.truth,masks,['a','b'])
        with self.assertRaises(ValueError):m.component_variant(np.zeros_like(self.truth),self.truth,['a','b'])

    def test_marker_pixels_count_union(self):
        marker=self.truth[0].copy()
        v=m.component_variant(self.truth,self.truth,['a','b'],marker)
        self.assertEqual(v['markerWindowAcceptedPixels'],64)

    def test_restore_native_threshold_and_bounds(self):
        a=np.array([[.49,.5],[.51,0]],np.float32)
        actual=m.restore_mask(a,[1,2,3,4],[5,6])
        self.assertEqual(int(actual.sum()),2);self.assertTrue(actual[2,2]);self.assertTrue(actual[3,1])
        for a2,box in [(a.astype(np.float64),[1,2,3,4]),(a,[1,2,4,4]),(a,[4,2,6,4]),(a*np.nan,[1,2,3,4])]:
            with self.assertRaises(ValueError):m.restore_mask(a2,box,[5,6])


class CaptureTests(unittest.TestCase):
    def test_nested_raw_roundtrip(self):
        import torch
        tree=(torch.arange(12,dtype=torch.float32).reshape(3,4),{'features':[torch.tensor([1.25]),None,True]})
        arrays={};schema=r.pack_tree(tree,arrays)
        with tempfile.TemporaryDirectory() as d:
            ref=r.save_arrays(Path(d)/'raw.npz',arrays);back=r.unpack_tree(schema,r.load_arrays(ref))
        self.assertIsInstance(back,tuple);self.assertTrue(torch.equal(back[0],tree[0]));self.assertTrue(torch.equal(back[1]['features'][0],tree[1]['features'][0]))

    def test_raw_nonfinite_and_manifest_tamper(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):r.save_arrays(Path(d)/'nan.npz',{'x':np.array([np.nan],np.float32)})
            ref=r.save_arrays(Path(d)/'x.npz',{'x':np.array([1.],np.float32)})
            ref['arrays']['x']['shape']=[2]
            with self.assertRaises(ValueError):r.load_arrays(ref)

    def test_exclusive_writes(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'claim.json';r.write(path,{'ok':True})
            with self.assertRaises(FileExistsError):r.write(path,{'ok':False})


if __name__=='__main__':unittest.main()
