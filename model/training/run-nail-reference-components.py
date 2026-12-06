"""有界整组参考推理及零模型RAW重放；原图/候选/预算分别固定。"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import time
from types import SimpleNamespace
import numpy as np


ROOT=Path(__file__).parent


def module(filename):
    path=ROOT/filename
    spec=importlib.util.spec_from_file_location(path.stem.replace('-','_'),path)
    m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
    return m


def bind(path):
    p=Path(path).resolve()
    return dict(path=str(p),sha256=hashlib.sha256(p.read_bytes()).hexdigest())


def checked(ref):
    p=Path(ref['path'])
    if bind(p)!=ref:raise ValueError('binding mismatch: '+str(p))
    return p


def read(ref):return json.loads(checked(ref).read_bytes())


def write(path,value):
    with Path(path).open('xb') as stream:
        stream.write((json.dumps(value,ensure_ascii=False,indent=2)+'\n').encode())
        stream.flush();os.fsync(stream.fileno())


def save_arrays(path,arrays):
    # 标准npz无损编码；每张量另绑定原始字节、形状与精度。
    for a in arrays.values():
        if a.dtype.kind not in 'bufi' or not np.isfinite(a).all():raise ValueError('nonfinite or invalid RAW')
    with Path(path).open('xb') as f:np.savez_compressed(f,**arrays)
    with np.load(path,allow_pickle=False) as saved:
        if set(saved.files)!=set(arrays) or any(saved[k].tobytes()!=a.tobytes() or saved[k].dtype!=a.dtype or saved[k].shape!=a.shape for k,a in arrays.items()):
            raise ValueError('lossless RAW roundtrip')
    return dict(file=bind(path),arrays={k:dict(shape=list(a.shape),dtype=a.dtype.str,bytes=a.nbytes,
                sha256=hashlib.sha256(a.tobytes()).hexdigest()) for k,a in arrays.items()})


def load_arrays(ref):
    with np.load(checked(ref['file']),allow_pickle=False) as f:values={k:f[k].copy() for k in f.files}
    actual={k:dict(shape=list(a.shape),dtype=a.dtype.str,bytes=a.nbytes,sha256=hashlib.sha256(a.tobytes()).hexdigest()) for k,a in values.items()}
    if actual!=ref['arrays'] or any(not np.isfinite(a).all() for a in values.values()):raise ValueError('RAW tensor manifest')
    return values


def pack_tree(value,arrays):
    import torch
    if isinstance(value,torch.Tensor):
        key='raw_'+str(len(arrays));arrays[key]=value.detach().cpu().numpy().copy()
        return dict(tensor=key)
    if isinstance(value,(tuple,list)):return dict(kind=type(value).__name__,items=[pack_tree(x,arrays) for x in value])
    if isinstance(value,dict):return dict(kind='dict',items={k:pack_tree(v,arrays) for k,v in value.items()})
    if value is None or isinstance(value,(bool,int,float,str)):return dict(literal=value)
    raise ValueError('unsupported model output tree: '+type(value).__name__)


def unpack_tree(tree,arrays):
    import torch
    if 'tensor' in tree:return torch.from_numpy(arrays[tree['tensor']].copy())
    if 'literal' in tree:return tree['literal']
    if tree['kind']=='dict':return {k:unpack_tree(t,arrays) for k,t in tree['items'].items()}
    items=[unpack_tree(x,arrays) for x in tree['items']]
    return tuple(items) if tree['kind']=='tuple' else items


def result_arrays(result,size):
    boxes=result.boxes.xyxy.cpu().numpy().astype(np.float32)
    masks=np.zeros((0,*size),bool) if result.masks is None else result.masks.data.cpu().numpy()>.5
    if masks.shape!=(len(boxes),*size):raise ValueError('full native mask shape')
    return dict(boxes=boxes,confidence=result.boxes.conf.cpu().numpy().astype(np.float32),
                classes=result.boxes.cls.cpu().numpy().astype(np.float32),masks=masks)


def validate(plan):
    for ref in plan['inputs'].values():checked(ref)
    if plan['inputs']['runner']!=bind(__file__):raise ValueError('runner drift')
    if plan['phase'] not in ('stageA','stageB') or plan['trainingAllowed'] is not False:raise ValueError('phase or training permission')
    if plan['precision']!={'device':'cpu','dtype':'float32','threads':4,'seed':0,'tf32':False}:raise ValueError('precision policy')
    if plan['phase']=='stageA':
        p=read(plan['inputs']['inputPlan']);e=read(plan['inputs']['inputExecution'])
        runner=module('run-heterogeneous-quality-accounted-train-marker-probe-v2.py')
        env=module('run-train-role-marker-sensitivity-probe.py')
        if env.environment()!=read(e['inputs']['environment']):raise ValueError('environment drift')
        runner.validate_scope(p,read(p['inputs']['variantPack']),read(p['inputs']['truthRoleIndex']),read(p['inputs']['nativeControlCloseout']))
        if read(plan['inputs']['inputPreflight'])['ok'] is not True:raise ValueError('input gate')
        if plan['sources']!=p['sources'] or plan['excludedMembers']!=p['excludedMembers']:raise ValueError('whole group drift')
        expected=sum(len(s['variants']) for s in plan['sources'])
        if plan['budget']['modelCalls']!=expected:raise ValueError('Stage-A denominator')
        for s in plan['sources']:
            checked(s['sourceImage']);checked(s['annotation'])
            for v in s['variants']:checked(v['image'])
        for ref in e['inputs']['runtimeSources'].values():checked(ref)
    else:
        parent=read(plan['inputs']['stageAReport'])
        if plan['candidates']!=derive_candidates(parent):raise ValueError('fixed Stage-B candidate denominator')
        if plan['budget']['modelCalls']!=2*sum(c['cropBox'] is not None for c in plan['candidates']):raise ValueError('Stage-B denominator')
    if plan['budget']['optimizerSteps']!=0:raise ValueError('reference only')
    return plan


def derive_candidates(report):
    policy=module('saved-roi-context-policy.py');out=[]
    for i,row in enumerate(report['records']):
        a=load_arrays(row['capture']);h,w=a['rgb'].shape[:2]
        for j,box in enumerate(a['boxes']):
            crop=policy.crop_box(box,w,h,'square_context_045')
            out.append(dict(sourceRecordIndex=i,candidateIndex=j,candidateId=row['candidateIds'][j],
                            cropBox=list(crop) if crop else None,nativeSize=[crop[2]-crop[0],crop[3]-crop[1]] if crop else None))
    return out


def stage_a(plan,out,event):
    import torch
    import cv2
    from ultralytics import YOLO
    from ultralytics.models.yolo.segment.predict import SegmentationPredictor
    guard=module('train-yolo-seg.py');guard.install_read_only_ultralytics_image_check()
    truth=module('run-variable-train-role-marker-probe.py')
    metrics=module('reference-nail-component-metrics.py')
    model=YOLO(str(checked(plan['inputs']['weights'])))
    capture={};calls=0
    class CapturingPredictor(SegmentationPredictor):
        def setup_model(self,*args,**kwargs):
            super().setup_model(*args,**kwargs)
            torch.set_num_threads(4)

        def postprocess(self,preds,img,orig_imgs):
            arrays={'modelInput':img.detach().cpu().numpy().copy()}
            capture['tree']=pack_tree(preds,arrays);capture['arrays']=arrays
            return super().postprocess(preds,img,orig_imgs)
    def before_forward(_model,args):
        nonlocal calls
        if calls>=plan['budget']['modelCalls'] or torch.get_num_threads()!=4:raise ValueError('unexpected Stage-A forward or effective threads')
        event('forward_started',model='stageA',forwardIndex=calls+1)
        calls+=1
    handle=model.model.register_forward_pre_hook(before_forward);records=[]
    try:
        for s in plan['sources']:
            for v in s['variants']:
                event('input_started',identity=s['identity'],variant=v['name'])
                im=cv2.imdecode(np.frombuffer(checked(v['image']).read_bytes(),np.uint8),cv2.IMREAD_COLOR)
                if im is None or list(im.shape[:2][::-1])!=s['imageSize']:raise ValueError('native image size')
                capture.clear();before=calls
                r=model.predict(source=im,predictor=CapturingPredictor,imgsz=512,conf=.25,iou=.7,device='cpu',
                                retina_masks=True,rect=False,max_det=300,verbose=False,save=False,stream=False)[0]
                if calls!=before+1 or torch.get_num_threads()!=4:raise ValueError('forward or effective thread count')
                arrays=capture['arrays'];arrays.update(result_arrays(r,im.shape[:2]))
                arrays.update(rgb=im[:,:,::-1].copy(),truths=truth.truth_masks(s))
                ids=[s['identity']['imageSha256']+':candidate-'+str(j+1).zfill(3) for j in range(len(arrays['boxes']))]
                cap=save_arrays(out/f'input-{len(records):03d}.npz',arrays)
                row=dict(identity=s['identity'],annotation=s['annotation'],sourceGroup=s['sourceGroup'],variant=v['name'],
                         inputImage=v['image'],candidateIds=ids,rawOutputTree=capture['tree'],modelNames=model.names,
                         capture=cap,metrics=metrics.component_variant(arrays['truths'],arrays['masks'],ids))
                records.append(row);event('input_complete',capture=cap,actualModelCalls=calls)
        return records,calls
    finally:
        handle.remove();guard.remove_ultralytics_label_caches(out)


def stage_b(plan,out,event):
    import torch
    from PIL import Image
    helper=module('audit-conditional-nail-refinement-feasibility.py')
    h=module('native-dual-path-nail-refinement.py');metrics=module('reference-nail-component-metrics.py')
    base,_=helper.load_model(read(plan['inputs']['architecturePlan']))
    base.load_state_dict(torch.load(checked(plan['inputs']['baseWeights']),map_location='cpu',weights_only=False)['model'],strict=True)
    head=h.NativeBoundaryNailRefiner();head.load_state_dict(torch.load(checked(plan['inputs']['headWeights']),map_location='cpu',weights_only=True),strict=True)
    base.float().eval();head.float().eval()
    parent=read(plan['inputs']['stageAReport']);sources=[load_arrays(r['capture']) for r in parent['records']]
    calls=0;captures=[];masks=[np.zeros_like(a['masks']) for a in sources]
    for c in plan['candidates']:
        i,j=c['sourceRecordIndex'],c['candidateIndex'];a=sources[i];crop=c['cropBox']
        if crop is None:
            captures.append(dict(candidate=c,decision='crop_unavailable_rejected',capture=None));continue
        x0,y0,x1,y1=crop;rgb=a['rgb'][y0:y1,x0:x1];coarse=a['masks'][j,y0:y1,x0:x1].astype(np.uint8)*255
        small_rgb=np.asarray(Image.fromarray(rgb).resize((384,384),Image.Resampling.BILINEAR))
        small_coarse=np.asarray(Image.fromarray(coarse).resize((384,384),Image.Resampling.NEAREST))
        values=(small_rgb.astype(np.float64)/255-np.array([.485,.456,.406]))/np.array([.229,.224,.225])
        packed=np.concatenate([values.transpose(2,0,1),small_coarse[None]/255],axis=0).astype(np.float32)
        event('forward_started',model='stageBBase',candidateId=c['candidateId']);calls+=1
        with torch.inference_mode():logits=base(torch.from_numpy(packed[None]))[0,0].numpy().copy()
        if logits.shape!=(384,384) or not np.isfinite(logits).all():raise ValueError('base logits')
        probability=(1/(1+np.exp(-np.clip(logits,-80,80)))).astype(np.float32)
        native=np.asarray(Image.fromarray(probability).resize((x1-x0,y1-y0),Image.Resampling.BILINEAR)).copy()
        native_input,band=h.pack_native_input(rgb,coarse,native)
        event('forward_started',model='stageBHead',candidateId=c['candidateId']);calls+=1
        with torch.inference_mode():delta=head(torch.from_numpy(native_input[None]))[0,0].numpy().copy()
        final=h.apply_native_delta(native,delta,band)
        masks[i][j]=metrics.restore_mask(final,crop,a['rgb'].shape[1::-1])
        cap=save_arrays(out/f'candidate-{len(captures):03d}.npz',dict(baseInput=packed,baseLogits=logits,
                        baseNative=native,headInput=native_input,band=band,delta=delta,finalProbability=final))
        captures.append(dict(candidate=c,decision='inferred',capture=cap));event('input_complete',candidateId=c['candidateId'],capture=cap,actualModelCalls=calls)
    records=[]
    for row,a,pred in zip(parent['records'],sources,masks,strict=True):
        records.append(dict(identity=row['identity'],annotation=row['annotation'],sourceGroup=row['sourceGroup'],variant=row['variant'],
                            inputImage=row['inputImage'],candidateIds=row['candidateIds'],
                            metrics=metrics.component_variant(a['truths'],pred,row['candidateIds']),
                            capture=save_arrays(out/f'masks-{len(records):03d}.npz',dict(masks=pred))))
    return records,calls,captures


def run(path):
    planref=bind(path);p=validate(read(planref));out=Path(p['outputRoot'])
    if out.exists():raise FileExistsError(out)
    if shutil.disk_usage(out.parent).free<p['storage']['minimumFreeBytes']+p['storage']['maximumBytes']:raise ValueError('disk reserve')
    out.mkdir();(out/'events').mkdir();seq=0;started=time.monotonic()
    def event(phase,**fields):
        nonlocal seq
        seq+=1;write(out/'events'/f'{seq:05d}.json',dict(phase=phase,**fields))
        if sum(f.stat().st_size for f in out.rglob('*') if f.is_file())>p['storage']['maximumBytes']:raise ValueError('storage budget')
    write(out/'claim.json',dict(plan=planref,resumeAllowed=False));event('prepared')
    try:
        import torch
        torch.set_num_threads(4);torch.manual_seed(0)
        torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
        if p['phase']=='stageA':records,calls=stage_a(p,out,event);captures=[]
        else:records,calls,captures=stage_b(p,out,event)
        if calls!=p['budget']['modelCalls'] or torch.get_num_threads()!=4:raise ValueError('budget/effective thread terminal')
        report=dict(plan=planref,phase=p['phase'],records=records,candidateCaptures=captures,actualModelCalls=calls,
                    trainingAllowed=False,optimizerSteps=0,effectiveThreads=torch.get_num_threads())
        write(out/'report.json',report);event('complete',report=bind(out/'report.json'),actualModelCalls=calls)
        write(out/'terminal.json',dict(phase='complete',wallSeconds=time.monotonic()-started,report=bind(out/'report.json')))
        print(json.dumps(dict(report=bind(out/'report.json'),actualModelCalls=calls),ensure_ascii=False),flush=True)
    except BaseException as err:
        event('aborted',errorType=type(err).__name__,message=str(err));raise


def verify(path):
    """从存档RAW重建实际后处理；不加载模型或再消费前向。"""
    ref=bind(path);r=read(ref);p=validate(read(r['plan']));metrics=module('reference-nail-component-metrics.py')
    import torch
    torch.set_num_threads(4)
    if r['phase']=='stageA':
        from ultralytics.models.yolo.segment.predict import SegmentationPredictor
        for row in r['records']:
            a=load_arrays(row['capture']);predictor=SegmentationPredictor(overrides=dict(conf=.25,iou=.7,retina_masks=True,max_det=300,save=False))
            predictor.model=SimpleNamespace(names={int(k):v for k,v in row['modelNames'].items()},end2end=False)
            predictor.batch=([row['inputImage']['path']],None,None)
            preds=unpack_tree(row['rawOutputTree'],a)
            with torch.inference_mode():rr=predictor.postprocess(preds,torch.from_numpy(a['modelInput']),[a['rgb'][:,:,::-1].copy()])[0]
            reconstructed=result_arrays(rr,a['rgb'].shape[:2])
            if any(reconstructed[k].tobytes()!=a[k].tobytes() for k in reconstructed):raise ValueError('reconstruction_mismatch: Stage-A RAW decode')
            if metrics.component_variant(a['truths'],a['masks'],row['candidateIds'])!=row['metrics']:raise ValueError('Stage-A full quality mismatch')
    else:
        from PIL import Image
        h=module('native-dual-path-nail-refinement.py');parent=read(p['inputs']['stageAReport'])
        sources=[load_arrays(row['capture']) for row in parent['records']];masks=[np.zeros_like(a['masks']) for a in sources]
        if [c['candidate'] for c in r['candidateCaptures']]!=p['candidates']:raise ValueError('candidate coverage')
        for c in r['candidateCaptures']:
            cand=c['candidate'];crop=cand['cropBox']
            if crop is None:
                if c['capture'] is not None or c['decision']!='crop_unavailable_rejected':raise ValueError('invalid rejected crop')
                continue
            a=load_arrays(c['capture']);logits=a['baseLogits']
            probability=(1/(1+np.exp(-np.clip(logits,-80,80)))).astype(np.float32)
            x0,y0,x1,y1=crop;native=np.asarray(Image.fromarray(probability).resize((x1-x0,y1-y0),Image.Resampling.BILINEAR)).copy()
            i,j=cand['sourceRecordIndex'],cand['candidateIndex'];s=sources[i]
            packed,band=h.pack_native_input(s['rgb'][y0:y1,x0:x1],s['masks'][j,y0:y1,x0:x1].astype(np.uint8)*255,native)
            if native.tobytes()!=a['baseNative'].tobytes() or packed.tobytes()!=a['headInput'].tobytes() or not np.array_equal(band,a['band']):raise ValueError('conditional input reconstruction')
            final=h.apply_native_delta(native,a['delta'],band)
            if final.tobytes()!=a['finalProbability'].tobytes():raise ValueError('native RAW decode')
            masks[i][j]=metrics.restore_mask(final,crop,s['rgb'].shape[1::-1])
        for row,s,pred in zip(r['records'],sources,masks,strict=True):
            if not np.array_equal(pred,load_arrays(row['capture'])['masks']) or metrics.component_variant(s['truths'],pred,row['candidateIds'])!=row['metrics']:raise ValueError('Stage-B full quality mismatch')
    events=[json.loads(f.read_bytes()) for f in sorted((Path(path).parent/'events').glob('*.json'))]
    if sum(e['phase']=='forward_started' for e in events)!=r['actualModelCalls'] or r['actualModelCalls']!=p['budget']['modelCalls'] or events[-1]['phase']!='complete':raise ValueError('budget terminal')
    return dict(ok=True,report=ref,fullSourceRecords=len(r['records']),fullTruths=sum(len(x['metrics']['truths']) for x in r['records']),newModelCalls=0)


def main():
    parser=argparse.ArgumentParser();g=parser.add_mutually_exclusive_group(required=True)
    g.add_argument('--plan');g.add_argument('--verify-report');args=parser.parse_args()
    if args.plan:run(args.plan)
    else:print(json.dumps(verify(args.verify_report),ensure_ascii=False),flush=True)


if __name__=='__main__':main()
