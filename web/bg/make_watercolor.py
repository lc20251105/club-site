import numpy as np
from PIL import Image, ImageFilter
W,H=1400,1000
rng=np.random.default_rng(20261231)
def noise(octs, base=3, pers=0.55):
    out=np.zeros((H,W),np.float32); amp=1; tot=0
    for o in range(octs):
        n=base*2**o
        g=rng.random((max(2,int(n*H/W)+1), n+1)).astype(np.float32)
        im=Image.fromarray((g*255).astype(np.uint8)).resize((W,H),Image.BICUBIC)
        out+=np.asarray(im,np.float32)/255*amp; tot+=amp; amp*=pers
    out/=tot; return (out-out.min())/(out.max()-out.min())
def sstep(x,a,b): t=np.clip((x-a)/(b-a),0,1); return t*t*(3-2*t)
def blur(a,r): return np.asarray(Image.fromarray((np.clip(a,0,1)*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)),np.float32)/255
pig=noise(6,3); mist=noise(6,2); edge=noise(7,6,0.6)
# 水彩暈染：深色顏料塊（邊緣帶一點不規則），白色雲霧
deep=sstep(pig+0.18*(edge-0.5),0.50,0.74); deep=0.75*blur(deep,10)+0.25*deep
soft=sstep(pig,0.30,0.62)
white=sstep(mist+0.15*(edge-0.5),0.52,0.80); white=0.8*blur(white,14)+0.2*white
c=lambda h: np.array([int(h[i:i+2],16) for i in (1,3,5)],np.float32)
base,mid,dp,wh=c('#fddbe4'),c('#fbc4d2'),c('#f79fb4'),c('#fff5f8')
img=np.broadcast_to(base,(H,W,3)).copy()
mixc=lambda img,col,a: img+(col-img)*a[...,None]
img=mixc(img,mid,soft*0.75); img=mixc(img,dp,deep*0.6); img=mixc(img,wh,white*0.85)
grain=(rng.random((H,W)).astype(np.float32)-0.5)*5; img+=blur(grain/10+0.5,0.6)[...,None]*0 + grain[...,None]*0.5
out=Image.fromarray(np.clip(img,0,255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
out.save('watercolor-pink.webp',quality=62,method=6); out.resize((700,500)).save('preview.png')
import os; print(os.path.getsize('watercolor-pink.webp'))
