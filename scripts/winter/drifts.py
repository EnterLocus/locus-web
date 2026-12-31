"""Sculpt a leeward approach to the summit. Coordinates are terrain metres."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from pxr import Usd, UsdGeom, Vt


def fade(x, lo, hi):
    t = np.clip((x-lo)/(hi-lo), 0., 1.)
    return t*t*(3.-2.*t)


def deposition(x, north):
    # Preserve the boot patch in the middle. Carry a trough off the right
    # and leave two asymmetric drifts where the forest breaks the wind.
    def lens(a, b, angle, across, length):
        t = x-a
        y = north-b
        u = t*np.cos(angle) + y*np.sin(angle)
        v = y*np.cos(angle) - t*np.sin(angle)
        return np.exp(-((u/across)**2+(v/length)**2))

    r = np.hypot(x,north)
    shoulder = fade(north+np.sin(.6*x)*.46, 2.8, 9.1) * fade(north, 26., 10.)
    sweep = shoulder * (-1.62 * fade(x,-12.,-1.) + .47*np.sin(.69*x-.17*north))
    sweep -= 1.35*lens(-9.2, 15., -.48, 4.35, 7.7)
    # Roll the cornice down and away from the cabin's windows, leaving
    # a gentler shoulder where the firs end above the glacial basin.
    sweep -= 1.32*lens(-10.18, 16.2, -.23, 2.82, 5.88)
    sweep -= .44*lens(-12.1, 18.8, -.18, 2.4, 3.7)
    sweep += .34*lens(-7.9, 9.5, -.57, 4.5, 1.65)
    sweep += .39*lens(-5., 5., -.5, 3.26, 1.42)
    sweep += .30*lens(4.7, 5.2, -.5, 3.94, 1.32)
    sweep -= .43*lens(-3.2, 7., -.44, 4., 1.46)
    sweep += .35*lens(-12.7, 11.3, -.3, 4., 2.65)
    # Long, low ridges, with one shorter wind-carved lip per drift.
    strand = north*.81+x*.41+.67*np.sin(.29*x)
    rises = .074*np.sin(strand)+.046*np.cos(strand*1.85+x*.18)
    rises += .021*np.sin(2.4*x+.3*north+.46*np.sin(1.4*north))
    return (sweep+rises) * fade(r,1.8,6.5) * fade(r,29.,16.)


def arrange(plot: Path):
    plan_file = plot / 'placements.json'
    plan = json.loads(plan_file.read_bytes())
    stage = Usd.Stage.Open(str(plot / 'land/land.usdc'))
    for node in stage.GetPrimAtPath('/root/Root').GetChildren():
        if not node.GetName().startswith('Terrain_Snow_'):
            continue
        mesh = UsdGeom.Mesh(node.GetChildren()[0])
        p = np.array(mesh.GetPointsAttr().Get())
        x, y = p[:, 0], p[:, 1]
        if np.min(x*x+y*y)>29**2:
            continue
        n = np.array(mesh.GetNormalsAttr().Get())
        dz = deposition(x,y)
        h = .015
        n[:,0] -= n[:,2]*(deposition(x+h,y)-deposition(x-h,y))/(2*h)
        n[:,1] -= n[:,2]*(deposition(x,y+h)-deposition(x,y-h))/(2*h)
        n /= np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1.e-6)
        p[:,2] += dz
        mesh.GetNormalsAttr().Set(Vt.Vec3fArray.FromNumpy(n))
        mesh.GetPointsAttr().Set(Vt.Vec3fArray.FromNumpy(p))
        mesh.GetExtentAttr().Set(Vt.Vec3fArray.FromNumpy(np.stack([p.min(0),p.max(0)])))
    stage.GetRootLayer().Save()
    # Keep the plants anchored on the revised ground. The bryophytes in
    # the lee of the rocks are partly buried, like the bases of the spruce.
    rng = np.random.default_rng(664)
    for family in ('trees','props','sway'):
        for item in plan[family]:
            x, h, z = item['pos']
            r = np.hypot(x,z)
            item['pos'][1] = float(h + deposition(x,-z))
            if family == 'props' and r < 32. and h > -.6:
                burial = rng.uniform(.031,.145)
                item['snowBurial'] = item.get('snowBurial',.055) + burial
            elif family == 'trees':
                item['sink'] += .065 + .009*item['heightMeters']
    plan_file.write_text(json.dumps(plan,indent=2)+'\n')
