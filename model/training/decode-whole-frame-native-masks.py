"""按实际整图整数重采样/留边元数据，映回完整源像素的参考解码。"""
from __future__ import annotations
import numpy as np
import torch
import torch.nn.functional as F


def validate_mapping(mapping):
    names=['canvasSize','sourceWidth','sourceHeight','resizedWidth','resizedHeight','padLeft','padTop']
    if any(type(mapping.get(k)) is not int for k in names):raise ValueError('integer full-frame mapping required')
    c,w,h,rw,rh,left,top=(mapping[k] for k in names)
    if min(c,w,h,rw,rh)<1 or min(left,top)<0 or left+rw>c or top+rh>c:raise ValueError('invalid full-frame mapping')
    return c,w,h,rw,rh,left,top


def restore_boxes(boxes,mapping):
    c,w,h,rw,rh,left,top=validate_mapping(mapping)
    if boxes.dtype!=np.float32 or boxes.ndim!=2 or boxes.shape[1]!=4 or not np.isfinite(boxes).all():raise ValueError('box domain')
    out=boxes.copy();out[:,[0,2]]=(out[:,[0,2]]-left)*(w/rw);out[:,[1,3]]=(out[:,[1,3]]-top)*(h/rh)
    out[:,[0,2]]=np.clip(out[:,[0,2]],0,w);out[:,[1,3]]=np.clip(out[:,[1,3]],0,h)
    return out


def native_masks(prototype,coefficients,boxes,mapping):
    c,w,h,rw,rh,left,top=validate_mapping(mapping)
    if (prototype.ndim!=3 or coefficients.ndim!=2 or coefficients.shape[1]!=prototype.shape[0]
            or boxes.shape!=(len(coefficients),4) or prototype.dtype!=np.float32 or coefficients.dtype!=np.float32):
        raise ValueError('native decode tensor shapes or precision')
    if not np.isfinite(prototype).all() or not np.isfinite(coefficients).all():raise ValueError('nonfinite native decode')
    source_boxes=restore_boxes(boxes,mapping)
    if not len(coefficients):return np.zeros((0,h,w),bool),source_boxes
    # align_corners=False：源像素中心先经真实整数尺寸映射，再采样低分辨率logits。
    x=(left+(torch.arange(w,dtype=torch.float32)+.5)*(rw/w))*(2/c)-1
    y=(top+(torch.arange(h,dtype=torch.float32)+.5)*(rh/h))*(2/c)-1
    yy,xx=torch.meshgrid(y,x,indexing='ij');grid=torch.stack([xx,yy],dim=-1)[None]
    proto=torch.from_numpy(prototype.copy());coef=torch.from_numpy(coefficients.copy())
    logits=(coef@proto.flatten(1)).reshape(-1,1,*prototype.shape[1:])
    result=np.empty((len(coefficients),h,w),bool)
    # 逐候选采样，使浮点中间量不随候选数量累乘。
    columns=torch.arange(w)[None,:];rows=torch.arange(h)[:,None]
    for i,box in enumerate(source_boxes):
        values=F.grid_sample(logits[i:i+1],grid,mode='bilinear',padding_mode='border',align_corners=False)[0,0]
        x0,y0,x1,y1=map(float,box)
        crop=(columns>=x0)&(columns<x1)&(rows>=y0)&(rows<y1)
        result[i]=((values>0)&crop).numpy()
    return result,source_boxes
