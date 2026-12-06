"""纯原图组可执行输入检查；配对不足、角色漂移及排除成员继续拒绝。"""
import copy
import importlib.util
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
def load(name,path):
 spec=importlib.util.spec_from_file_location(name,path)
 value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value

legacy=load('marker_legacy_tests',ROOT/'tests/heterogeneous-quality-accounted-train-marker-probe_test.py')
runner=load('marker_probe_v2',ROOT/'model/training/run-heterogeneous-quality-accounted-train-marker-probe-v2.py')
legacy.m=runner
HeterogeneousTests=legacy.HeterogeneousTests

def row(marked,contrast):
 return {'markerControlRequired':marked,'interventionDistinguishableAtModelInput':contrast}

class OriginalOnlyPreflightTests(unittest.TestCase):
 def test_two_original_sources_pass_input_only_with_zero_paired_denominator(self):
  result=runner.input_contrast_gate([row(False,None),row(False,None)])
  self.assertTrue(result['ok'])
  self.assertEqual(result['decision'],'original_only_inputs_validated')
  self.assertEqual(result['reachability']['originalAllSources'],2)
  self.assertEqual(result['reachability']['originalOnlySources'],2)
  self.assertEqual(result['reachability']['requiredDistinguishableSources'],0)
  self.assertIsNone(result['reachability']['ceilingGainToRequiredGainRatio'])
  self.assertFalse(result['independentShortcutExclusionProven'])
  self.assertFalse(result['wholeSourceGroupsApproved'])

 def test_mixed_paired_contrast_failure_still_blocks_every_source(self):
  rows=[row(False,None),row(True,True),row(True,False)]
  before=copy.deepcopy(rows);result=runner.input_contrast_gate(rows)
  self.assertFalse(result['ok']);self.assertEqual(result['decision'],'unreachable')
  self.assertEqual(result['reachability']['ceilingGainToRequiredGainRatio'],.5)
  self.assertEqual(rows,before)

 def test_all_marked_and_mixed_pass_keep_actual_paired_denominators(self):
  for rows,total,paired in [([row(True,True)],1,1),([row(False,None),row(True,True)],2,1)]:
   result=runner.input_contrast_gate(rows)
   self.assertTrue(result['ok']);self.assertEqual(result['decision'],'input_contrast_reachable')
   self.assertEqual(result['reachability']['originalAllSources'],total)
   self.assertEqual(result['reachability']['requiredDistinguishableSources'],paired)

 def test_empty_unknown_and_fabricated_contrast_rejected(self):
  for rows in [[],[row(None,None)],[row(1,True)],[row(True,None)],[row(True,1)],[row(False,True)]]:
   with self.subTest(rows=rows),self.assertRaises(ValueError):runner.input_contrast_gate(rows)

 def test_whole_original_only_group_preserves_excluded_member_and_exact_budget(self):
  p,pk,index,close=legacy.fixture()
  for s,r,c in zip(p['sources'],pk['records'],close['currentControlDecisions'],strict=True):
   s['markerControlRequired']=False;s['variants']=s['variants'][:1]
   r['sourcePreserved']['windows']=[];r['variants']={'original':r['variants']['original']}
   c['controlRecordPreserved']=copy.deepcopy(r)
  p['counts'].update(markedSources=0,originalOnlySources=5,plannedInferenceInputs=5)
  self.assertEqual(runner.validate_scope(p,pk,index,close),5)
  self.assertEqual(len(p['excludedMembers']),1)
  bad=copy.deepcopy(p);bad['excludedMembers'][0]['inferenceUse']='allowed'
  with self.assertRaises(ValueError):runner.validate_scope(bad,pk,index,close)

if __name__=='__main__':unittest.main()
