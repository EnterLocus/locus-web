"""Create the exposed coast from scratch in Blender, no imported geometry."""
from __future__ import annotations

import json
from math import cos, sin, tau, pi
from pathlib import Path
from random import Random
import sys

import bpy
from mathutils import Vector
import numpy as np

OUT = Path(sys.argv[sys.argv.index('--') + 1])
rng = Random(83931)
rand = rng.uniform
VERTICAL = Vector((0.,1.,0.))
data = {}
objects = {}


def zup(v):
    return v[0], -v[2], v[1]


def make_material(name):
    m = bpy.data.materials.new(name)
    tree = m.node_tree
    bsdf = tree.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = .846
    for suffix, key in [(".jpg","Base Color"), ("_n.png","Normal")]:
        node = tree.nodes.new("ShaderNodeTexImage")
        node.location = (-760, 60 if key != "Normal" else -350)
        node.image = bpy.data.images.load(str(OUT / "land/textures" / (name+suffix)))
        if key == "Normal":
            node.image.colorspace_settings.name = "Non-Color"
            norm = tree.nodes.new("ShaderNodeNormalMap")
            norm.location = (-420,-360)
            tree.links.new(node.outputs["Color"],norm.inputs["Color"])
            tree.links.new(norm.outputs["Normal"],bsdf.inputs[key])
        else:
            tree.links.new(node.outputs["Color"],bsdf.inputs[key])
        node.image.pack()
        node.image.filepath = "//land/textures/" + name + suffix
    return m


class Patch:
    def __init__(self,name,material="basalt",on_ground=False,sharp=.48):
        self.name,self.material,self.ground,self.sharp = name,material,on_ground,0. if on_ground else sharp
        self.coords,self.uv,self.faces = [],[],[]

    def vertex(self, v, uv):
        self.coords.append(zup(v))
        self.uv.append(uv)
        return len(self.coords)-1

    def band(self,last,row):
        for a,b,c,d in zip(last,last[1:],row[1:],row):
            self.faces += [(a,b,c),(c,d,a)]

    def emit(self):
        name = self.name
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.coords, [], self.faces)
        if mesh.validate(verbose=True):
            raise ValueError(f"Invalid geometry for {name}")
        mesh.materials.append(mats[self.material])
        mesh.update()
        layer = mesh.uv_layers.new(name="st")
        index = np.array(self.faces, 'i4').ravel()
        uvs = np.asarray(self.uv, 'f4')[index]
        layer.data.foreach_set("uv",uvs.ravel())
        # Keep the serrated silhouette, soften the interior of split facets.
        vertex = np.empty((len(self.coords), 3), 'f4')
        normal = np.empty((len(self.faces), 3), 'f4')
        mesh.vertices.foreach_get("normal",vertex.ravel())
        mesh.polygons.foreach_get("normal",normal.ravel())
        # A closed cylindrical unwrap has two copies of the seam.
        # Match their smooth normals but keep the distinct UVs.
        if self.material=="silver_cedar":
            seams={}
            for j, c in enumerate(self.coords):
                if self.uv[j][1]<.73:
                    k=tuple(round(a,4) for a in c)
                    if k in seams:
                        vertex[j]=vertex[seams[k]]=(vertex[j]+vertex[seams[k]])*.5
                    else:
                        seams[k]=j
        blended = normal.repeat(3, axis=0)*self.sharp + vertex[index]*(1-self.sharp)
        blended /= np.maximum(1.e-6, np.linalg.norm(blended,axis=-1, keepdims=True))
        mesh.polygons.foreach_set("use_smooth",np.ones((len(self.faces),),dtype=bool))
        mesh.normals_split_custom_set(blended)
        bpy.context.collection.objects.link(bpy.data.objects.new(name,mesh))
        objects[name] = dict(onGround=self.ground, material=self.material, triangles=len(self.faces))
        data.update({name+'.p':np.asarray(self.coords,'f4'),name+'.n':blended,
                     name+'.uv':uvs,name+'.i':index})


def boulder(p, x, z, base, sx, sz, height, lean, n=11, peak=.65):
    # Intersect rays with offset joint planes. Their slightly tilted axes
    # persist through the talus, fractured face and weathered cap.
    shape = [(tau*i/7+rand(-.32,.32),rand(.7,1.21)) for i in range(7)]
    slant = rand(-.105,.29)
    scale = max(.82,(sx+sz)*.36)
    u0 = rand(.0,1.)
    top = rand(.66,.8) if n < 11 else rand(.73,1.5)
    contours = [(.0,.85),(.24,.98),(.492,1.),(.535,.95),(.56,.98),(.800,.91),(.947,.89),(1.,peak)]
    if n < 14:
        contours = [(.0,.77),(.44,.96),(.89,.92),(1.,peak)]
    if n < 8:
        contours = [(.0,.83),(.52,1.),(1.,.58)]
    angles = [tau*(i+rand(-.22,.22))/n for i in range(n)]
    crags = [rand(.85,1.12) for _ in range(n)]
    direction = rand(-1.,1.)
    layers = []
    for level,(f,r) in enumerate(contours):
        ring = []
        for i,a in enumerate(angles):
            e,w = cos(a), -sin(a)
            radius = 1./max(cos(a-az)/dis for az,dis in shape)
            radius *= crags[i] * (r+rand(-.047,.047))
            dip = f + .52*f*slant*e+.085*direction*w + rand(-.022,.022)
            strata = (x+sx*(e*radius+lean*f), base+height*dip,
                      z+sz*(w*radius+slant*f))
            ring.append(p.vertex(strata,(u0 + i*scale/n, .07+top*dip)))
        ring.append(p.vertex((p.coords[ring[0]][0],p.coords[ring[0]][2],-p.coords[ring[0]][1]),
                             (u0+scale,p.uv[ring[0]][1])))
        if layers:
            p.band(layers[-1],ring)
        layers.append(ring)
    for k,ft in [(0,.0),(-1,.988)]:
        # Give the end planes their own planar projection, avoiding
        # concentric compression of the texture at the centre of the rock.
        row = []
        for a,b in zip(angles,layers[k]):
            vertex = p.coords[b]
            row.append(p.vertex((vertex[0],vertex[2],-vertex[1]),
                       (u0+scale*.5+.27*scale*cos(a), .065+top*ft+.36*top*sin(a))))
        row.append(row[0])
        centre=p.vertex((x+lean*ft*sx,base+height*ft,z+sz*slant*ft),(u0+scale*.5,.065+top*ft))
        for i in range(n):
            tri=(row[i],row[i+1],centre)
            p.faces.append(tri if k<0 else tri[::-1])


def cliffs():
    # The eroded inland bluff gives way to two outcrops and a shelf.
    # Keep a long clear horizon, rocky enough to silhouette both flanks.
    for label,side,parts in [
        ("RainCape",-1, [(61,-4,11,9,9.4),(70,-15,12,9,8.4),
                         (61,-16,8,5,5.0),(77,3,11,17,10.7)]),
        ("FirPoint",1,[(66,5,14,11,7.4),(71,-8,11,10,5.4),(58,-10,6,7,4.35)]),
        ("ErasedDike",1,[(53,-19,3.6,3.4,2.1),(58,-22,4,3.5,2.7),
                          (70,-27,7,4,2.3),(63,-24,3.6,4,1.9)]),
        ("FarStack",-1, [(46,-57,5.7,6.8,5.1),(52,-54,4.8,6,2.9),(40,-57,3.9,4.7,1.7)]),
        ("Needle",-1, [(57,-44,2.30,3.5,3.3)]),
    ]:
        for step,(x,z,w,d,cap) in enumerate(parts):
            x *= side
            p=Patch(label+f"_{step:02d}",sharp=.74)
            base=-5.8
            boulder(p,x,z,base,w,d,cap-base,side*.18,18,.73 if 'Cape' in label else .62)
            for i in range(9 if cap>6 else 5):
                phi=rand(-.89,1.97)
                a=x-side*cos(phi)*w*.76
                b=z-sin(phi)*d*.75
                r=rand(.2,.49)
                h=cap*(.68+.29*cos(2*phi)) + rand(-.6,.8)
                boulder(p,a,b,base,w*r,d*r,max(h,0.)-base,side*.24,11,rand(.45,.86))
            for i in range(25 if cap>6 else 9):
                phi=rand(-.74,1.68)
                r=rand(.063,.23)
                a=x-side*cos(phi)*w*rand(.78,1.41)
                b=z-sin(phi)*d*rand(.87,1.42)
                boulder(p,a,b,-2.4,w*r,d*r,rand(1.52,2.40)+r*cap,side*.33,7)
            p.emit()


def tube(p, path, sides, radius, taper, channels, start=.08):
    nodes = len(path)
    radii = [rand(.88,1.12) for _ in range(sides)]
    split = [rand(-1.,1.) for _ in range(sides)]
    term = [rand(-1.,1.) for _ in range(sides)]
    offset = rand(.0,1.)
    end = rand(.55,.71)
    rows=[]
    axes=[]
    for i,q in enumerate(path):
        longitudinal=(path[min(nodes-1,i+1)]-path[max(0,i-1)]).normalized()
        if i == 0:
            first = VERTICAL if abs(longitudinal.y)<.8 else Vector((1.,0.,0.))
        first = (first-first.dot(longitudinal)*longitudinal).normalized()
        second = longitudinal.cross(first)
        axes.append((first,second,longitudinal))
        f = i / (nodes-1)
        ring=[]
        for j in range(sides+1):
            k = j%sides
            az = tau*k/sides + .27*f + .063*sin(3*f+k)
            r = radius * (1.-f*taper) * radii[k]
            r *= 1.+channels*cos(az*6.+.72*f)+.049*sin(az*2.+3.*f)+.032*cos(az*7.+9.*f)
            r *= 1.+max(0., .20-f)*1.16 if sides>=12 else 1.
            rim = 0.
            # Lengthen and split a handful of strands along a diagonal tear.
            # No flat sawn ends on the main storm-cast timber.
            if i==0:
                rim = radius*(.26*split[k]+.36*sin(az-.38))
            if i==nodes-1:
                rim = radius*(.35*term[k]+.46*sin(az+.22))
            point=q+r*(cos(az)*first+sin(az)*second)+rim*longitudinal
            ring.append(p.vertex(point,(offset + j/sides,start+(end-start)*f)))
        if rows:p.band(rows[-1],ring)
        rows.append(ring)
    for row in [0,-1]:
        outward=axes[row][2]*(1. if row else -1.)
        r=radius*(1.-taper if row else 1.)
        core=path[row]-r*.27*outward
        base=p.vertex(core,(.50,.86))
        rim=[]
        heart=[]
        for j in range(sides):
            point=p.coords[rows[row][j]]
            shell=Vector((point[0],point[2],-point[1]))
            phi=tau*j/sides
            u,v=.24*cos(phi),.104*sin(phi)
            rim.append(p.vertex(shell,(.50+u,.86+v)))
            crack=(term[j] if row else split[j])
            # Deeply corrugated transition. Thin ridges split away from
            # the softened exposed knot at the end of the limb.
            shape=.67+.12*cos(3.*phi)+.09*crack
            depth=.96*max(0.,crack)**2-.14+.38*sin(2.*phi)
            chipped=shell*shape+core*(1.-shape)+outward*r*depth
            heart.append(p.vertex(chipped,(.50+u*shape,.86+v*shape)))
        if row:
            p.band(rim+[rim[0]],heart+[heart[0]])
        else:
            p.band(heart+[heart[0]],rim+[rim[0]])
        for j in range(sides):
            face=(heart[j],heart[(j+1)%sides],base)
            p.faces.append(face if row else face[::-1])


def wrack():
    for i,(x,z,az,length,girth) in enumerate([
        (-1.9,13.85,-.39,3.74,.221), (-11.7,9.97,.68,4.15,.284),
        (6.3,8.6,1.07,5.62,.243),(6.74,10.24,-.69,2.46,.168),
        (-15.8,13.6,-.86,5.5,.37), (15.1,13.5,.039,3.28,.158),
        (16.7,10.48,-1.2,1.4,.078),(-3.8,17.1,-.26,6.4,.44),
        (3.3,8.11,.72,1.75,.064),(-3.2,10.06,-.74,.95,.044),
        (-21.0,6.72,-.22,5.46,.22), (18.5,4.83,.21,3.11,.178),
        (5.2,10.62,.07,3.56,.149),(4.4,11.66,-1.46,2.67,.128),
        (7.4,12.9,.04,4.13,.244),(-9.3,11.57,.65,2.91,.121),
        (-12.4,11.04,-.92,3.08,.231),(-7.9,14.4,-.12,2.2,.188),
        (-5.3,5.25,1.04,2.52,.117),(-7.41,6.74,-.15,1.47,.042),
        (22.5,3.11,1.22,4.3,.28),(-22.4,4.2,.53,1.92,.09),
        (31.2,-2.8,.63,5.1,.37),(-25.3,1.24,-.46,3.6,.14),
        (-33.6,-2.3,1.42,6.35,.32),(5.5,7.76,.37,2.79,.114),
    ]):
        p=Patch(f"Silverwood_{i:02d}","silver_cedar",True,.11)
        h = Vector((cos(az),0.,sin(az)))
        across = Vector((-sin(az),0.,cos(az)))
        center=Vector((x,girth,z))
        phase=rand(-pi,pi)
        tilt = rand(-.38,.47)
        path=[center+h*((k/20.-.5)*length)+across*(girth*.49*sin(k*.19+phase))
              +VERTICAL*(girth*(.29*cos(k*.39+phase)+tilt*.1*(k-10))) for k in range(21)]
        tube(p,path,21,girth,rand(.18,.74),rand(.04,.103))
        # Weathered knots, torn end grain and scoured splinters.
        for e in (0,-1):
            for _ in range(rng.randint(2,6)):
                outward=h*(1. if e else -1.)
                angle=rand(0.,tau)
                along=path[e]+(.11 if e else .57)*girth*(across*cos(angle)+VERTICAL*sin(angle))
                d=outward*rand(.46,1.58)+VERTICAL*rand(-.38,.38)+across*rand(-.31,.31)
                tube(p,[along+girth*d*t for t in (-.23,.61,1.)],6,
                     girth*rand(.051,.153),.75,.107)
        for j in range(rng.randint(2,6)):
            k=rng.randint(2,18)
            d=(across*rng.choice([-1.,1.])+VERTICAL*rand(-.67,.81)+h*rand(.06,1.78)).normalized()
            r=girth*rand(.74,3.24)
            pts=[path[k]+d*r*t+h*(r*.12*t*t)+across*(r*.03*sin(9*t)) for t in np.linspace(0.,1.,5)]
            tube(p,pts,9,girth*rand(.14,.37),rand(.22,.79),.073)
        if i in (2,4,7,10,14,19,22):
            fork=h*.65+across*rand(.47,.96)+VERTICAL*rand(.18,.58)
            k = rng.choice((9,11,14))
            tube(p,[path[k]+fork*t*length*.28+across*(girth*.36*sin(t*4.)) for t in np.linspace(-.08,1.,8)],
                 13,girth*.61,.76,.104)
        if i in {0,1,4,5,7}:
            roots(p,path[1],girth,6,-h)
        p.emit()
    for i,(x,z,r) in enumerate([(-17.,16.,.41),(-13.,13.6,.38),(14.7,14.7,.32),(21.,16.,.43),(-3.,21.2,.39)]):
        p=Patch(f"Rootball_{i:02d}","silver_cedar",True,.14)
        base=Vector((x,0.,z))
        d=Vector((rand(-.5,.5),rand(.38,.69),rand(-.64,.73)))
        tube(p,[base + d*t for t in np.linspace(.0,1.,9)],21,r,.49,.149)
        roots(p,base+.35*d,r,9,-VERTICAL)
        p.emit()


def roots(p, origin, r, count, axis):
    # Split, eroded flares. Roots first run axially, then tear sideways in
    # ragged fans. The end is blunt and splintered rather than pointed.
    first = Vector((rand(-1.,1.),rand(-1.,1.),rand(-1.,1.))).cross(axis).normalized()
    second = axis.cross(first)
    for j in range(count):
        phi=tau*(j+rand(-.35,.35))/count
        lateral = first*cos(phi)+second*sin(phi)
        reach = rand(1.08, 2.15)
        flare = rand(.67, 1.68)
        torsion = rand(-.41,.38)
        def curve(t):
            return origin+r*(axis*(reach*t)+lateral*(.29+flare*t*t)+second*torsion*sin(pi*t))
        tube(p,[curve(t) for t in np.linspace(.0,1.,5)],10,r*rand(.32,.64),.58,.116)
        if j%3==1:
            fork=axis*rand(.3,.77)+second*rand(-.75,.65)
            tube(p,[curve(.68)+fork*t*r for t in np.linspace(.0,1.,4)],7,.13*r,.51,.13)


def stones():
    # Limestone-grey fragments on the wrack line. Separate cells leave
    # enough resolution in the visibility mask of a paired Room.
    for i in range(54):
        x=rand(-24.,24.)
        z=rand(2.5,6.7)+1.4*sin(x*.76)+4.76*float(i%3==1)
        p=Patch(f"Shingle_{i:02d}",on_ground=True,sharp=.30)
        for j in range(rng.randint(3,11)):
            r=rand(.012,.062)*rand(.67,1.54)
            boulder(p,x+rand(-.34,.34),z+rand(-.16,.16),-.23*r,r,rand(.57,1.2)*r,
                    rand(.38,.94)*r,.18,6)
        p.emit()


def reefs():
    # Talus detached from the cliffs, diminishing towards the open sea.
    for j, (x,z,r,h) in enumerate([
        (-39.,-48.,1.46,1.36),(-50.,-46.,2.86,.76),(-31.,-57.,2.04,.49),
        (-39.6,-32.,1.77,.43),(-28.,-53.,.78,.24),(-50.,-27.,1.43,.32),
        (43.,-25.,2.14,.64),(51.,-20.,2.42,.81),(42.,-17.,2.5,.43),
        (38.,-16.,.75,.26),(56.,-36.,1.32,.36),(52.,-40.,.74,.18),
        (30.,-11.9,.92,.47),(-28.,-11.2,.61,.74),(-42.,-15.,1.44,1.45),
    ]):
        p=Patch(f"Reef_{j:02d}",sharp=.62)
        for i in range(rng.randint(6,14)):
            strength=1. if i==0 else rand(.13,.67)
            offset=0. if i==0 else rand(-2.,2.)*r
            boulder(p,x+offset,z+.39*offset+rand(-.61,.61)*r,-2.6,r*strength,r*strength*rand(.51,1.5),
                    1.78+strength*h,rand(-.21,.38),8,rand(.48,.82))
        p.emit()


def high_tide():
    # Swept upwood, rounded fragments and shells collect on the high-water
    # line. The two open pools either side of the approach remain walkable.
    pools=[(-28.,-3.3),(-16.8,-1.1),(-11.5,.38),(-6.38,-1.7),
           (-2.07,-1.64),(1.86,-2.94),(4.5,-1.08),(12.8,-.34),(19.,-2.5),(28.,-1.)]
    for i in range(28):
        x,z=pools[i%len(pools)]
        x+=rand(-1.14,1.45)
        z+=rand(-.56,.76)+.32*sin(x*.81)
        scale=rand(.34,1.26)
        shore=Patch(f"Skerries_{i:02d}","basalt",True)
        fibre=Patch(f"Fibre_{i:02d}","silver_cedar",True)
        for j in range(rng.randint(4,47)):
            r=rand(.008,.039)*rand(.41,1.65)*scale
            a=x+rand(-.97,.97)*scale
            b=z+rand(-.48,.46)*scale
            boulder(shore,a,b,-.56*r,r,r*rand(.42,1.),r*rand(.81,1.47),.12,5)
        for j in range(rng.randint(1,8)):
            at=Vector((x+rand(-.43,.54),.009,z+rand(-.41,.32)))
            d=Vector((rand(-.86,.92),0.,rand(-.42,.61)))*rand(.065,.48)*scale
            curve=Vector((rand(-.06,.067),rand(.004,.035),rand(-.06,.062)))
            tube(fibre,[at+d*t+curve*sin(pi*t) for t in (0.,.31,.74,1.)],5,
                 rand(.004,.017),rand(.04,.66),.077)
        shore.emit()
        fibre.emit()


bpy.ops.wm.read_factory_settings(use_empty=True)
mats={k:make_material(k) for k in ["silver_cedar","basalt"]}
cliffs()
wrack()
stones()
reefs()
high_tide()
np.savez(OUT/'modeled.npz',**data)
(OUT/'modeled.json').write_text(json.dumps(objects,indent=2)+"\n")
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'headlands.blend'),compress=True)
