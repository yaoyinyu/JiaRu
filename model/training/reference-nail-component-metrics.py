"""完整原图参考模型评分；稳定候选身份、一对一分配、空输出拒识。"""
from __future__ import annotations
import numpy as np
import cv2
from scipy.optimize import linear_sum_assignment


def validate_masks(masks, size):
    values=np.asarray(masks)
    if values.ndim!=3 or values.shape[1:]!=tuple(size) or values.dtype!=np.bool_:
        raise ValueError('mask domain or dimensions')
    return values


def boundary(mask):
    eroded=cv2.erode(mask.astype(np.uint8),np.ones((3,3),np.uint8),iterations=1)
    return mask & ~eroded.astype(bool)


def pair_metrics(truth, prediction, tolerance=2):
    if truth.ndim!=2 or truth.shape!=prediction.shape or truth.dtype!=bool or prediction.dtype!=bool or not truth.any():
        raise ValueError('invalid full-source truth/prediction')
    if type(tolerance) is not int or tolerance<1:raise ValueError('boundary tolerance')
    tb=boundary(truth);pb=boundary(prediction)
    kernel=np.ones((2*tolerance+1,2*tolerance+1),np.uint8)
    td=cv2.dilate(tb.astype(np.uint8),kernel)>0
    pd=cv2.dilate(pb.astype(np.uint8),kernel)>0
    # 内边界带定义为原mask中距轮廓不超过固定原像素距离的区域。
    ti=truth & td;pi=prediction & pd
    union=int((truth|prediction).sum());bu=int((ti|pi).sum())
    precision=int((pb&td).sum())/int(pb.sum()) if pb.any() else 0.
    recall=int((tb&pd).sum())/max(1,int(tb.sum()))
    return {'iou':int((truth&prediction).sum())/union,
            'boundaryIou':int((ti&pi).sum())/bu if bu else 1.,
            'boundaryF1':2*precision*recall/(precision+recall) if precision+recall else 0.}


def component_variant(truths, masks, candidate_ids, marker_mask=None, tolerance=2):
    truths=np.asarray(truths)
    if truths.ndim!=3 or truths.dtype!=bool or not len(truths) or any(not t.any() for t in truths):
        raise ValueError('complete nonempty truth denominator required')
    masks=validate_masks(masks,truths.shape[1:])
    if len(candidate_ids)!=len(masks) or len(set(candidate_ids))!=len(candidate_ids):raise ValueError('candidate identity denominator')
    if any(not isinstance(c,str) or not c for c in candidate_ids):raise ValueError('invalid candidate identity')
    if marker_mask is None:marker_mask=np.zeros(truths.shape[1:],bool)
    if marker_mask.shape!=truths.shape[1:] or marker_mask.dtype!=bool:raise ValueError('marker window domain')
    # 有效空输出仍在推理分母，接受集合中明确撤除，绝不回填粗mask。
    accepted=sorted((j for j,m in enumerate(masks) if m.any()),key=lambda j:candidate_ids[j])
    ious=np.zeros((len(truths),len(accepted)),np.float64)
    for i,t in enumerate(truths):
        for k,j in enumerate(accepted):
            p=masks[j];ious[i,k]=int((t&p).sum())/int((t|p).sum())
    rows,cols=linear_sum_assignment(-ious) if ious.size else ([],[])
    # 继承旧诊断的0.75匹配门，同时保留全部最佳分配和低分指标。
    assignment={int(i):accepted[int(k)] for i,k in zip(rows,cols,strict=True)}
    matched={i:j for i,j in assignment.items() if ious[i,accepted.index(j)]>=.75}
    out=[]
    for i,t in enumerate(truths):
        j=assignment.get(i)
        metrics=pair_metrics(t,masks[j],tolerance) if j is not None else dict(iou=0.,boundaryIou=0.,boundaryF1=0.)
        out.append(dict(truthIndex=i+1,matchedCandidateId=candidate_ids[j] if i in matched else None,
                        bestAssignedCandidateId=candidate_ids[j] if j is not None else None,**metrics))
    union=np.any(masks,axis=0) if len(masks) else np.zeros(truths.shape[1:],bool)
    return dict(truths=out,acceptedCandidateIds=[candidate_ids[j] for j in accepted],
                rejectedCandidateIds=sorted(candidate_ids[j] for j,m in enumerate(masks) if not m.any()),
                spuriousCount=len(set(accepted)-set(matched.values())),
                spuriousCountMeaning='accepted_predictions_unmatched_at_iou_0.75_including_low_quality',
                markerWindowAcceptedPixels=int((union&marker_mask).sum()),executionError=False,coarseFallbackUsed=False)


def restore_mask(probability,crop_box,image_size):
    if probability.dtype!=np.float32 or probability.ndim!=2 or not np.isfinite(probability).all() or np.any((probability<0)|(probability>1)):
        raise ValueError('native probability domain')
    if len(image_size)!=2 or len(crop_box)!=4 or any(type(v) is not int for v in [*image_size,*crop_box]):raise ValueError('source coordinates')
    w,h=image_size;x0,y0,x1,y1=crop_box
    if not(0<=x0<x1<=w and 0<=y0<y1<=h) or probability.shape!=(y1-y0,x1-x0):raise ValueError('native crop dimensions')
    out=np.zeros((h,w),bool);out[y0:y1,x0:x1]=probability>=.5
    return out
