"""Bake seeded cliff and beach-wood maps. Attach the Blender study to the USD stage."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import shutil

import numpy as np
from PIL import Image
from scipy.interpolate import LinearNDInterpolator
from scipy.ndimage import map_coordinates
from scipy.spatial import cKDTree
from pxr import Sdf, Usd, UsdGeom, UsdShade, Vt


def field(u, v, shape, seed):
    freq, rows = shape
    a = np.random.default_rng(seed).normal(size=(rows, freq)).astype("f4")
    return map_coordinates(a, np.broadcast_arrays(v * rows, u * freq), order=3, mode='grid-wrap')


def uv(w, h):
    return np.meshgrid((np.arange(w, dtype='f4')+.5)/w, 1. - (np.arange(h, dtype='f4')+.5)/h)


def save(here, name, rgb, height, magnitude):
    Image.fromarray(np.clip(rgb, 0, 255).round().astype("uint8")).save(
        here / (name + ".jpg"), quality=94, subsampling=0)
    dy, dx = np.gradient(height)
    tangent = np.stack((-dx * magnitude, dy * magnitude, np.ones_like(dx)), axis=-1)
    tangent /= np.linalg.norm(tangent, axis=-1, keepdims=True)
    Image.fromarray(((tangent + 1) * 127.5).round().astype("uint8")).save(here / (name + "_n.png"))


def wood(here):
    # Long raised fibres on dry bleached wood, open splits and a few leaf scars.
    u, v = uv(768, 1536)
    knots = np.zeros_like(u)
    radial = np.zeros_like(u)
    distortion = .007 * field(u, v, (9, 4), 22) + .004 * field(u, v, (32, 9), 15)
    for cx, cy, r in [(.22,.58,.053), (.73,.161,.046), (.51,.385,.039), (.825,.478,.063), (.18,.243,.055)]:
        d = np.hypot(u-cx, (v-cy)*4.55) / r
        distortion -= (u-cx) * .82 * np.exp(-.55*d)
        radial += np.sin(32*d) * np.exp(-1.61*d)
        knots += np.exp(-4*d) + .68*np.exp(-17*np.square(d-.64))
    x = u + distortion
    late = field(x, v, (42, 3), 59)
    annual = field(x, v, (128, 11), 88)
    fibre = field(x, v, (390, 40), 90)
    check = np.clip((field(x, v, (88, 6), 124)-1.24)*1.46, 0., 1.)
    check += .42*np.clip((field(x, v, (240, 8), 121)-1.33)*1.34, .0, 1.)
    wear = field(u, v, (9, 7), 611)
    pores = np.random.default_rng(718).normal(size=x.shape).astype('f4')
    pith = .63*late + .83*annual + .54*fibre + .78*wear - 2.4*check + .32*pores + 2.35*radial - 3.*knots
    dark = np.minimum(.95, np.clip(.24 - .39*wear - .33*late, 0., 1.))
    color = [145., 122., 95.] + (pith * 19)[..., None] - dark[..., None] * [17, 23, 26]
    color += np.maximum(0., wear[..., None]) * [9, 14, 23]
    color += 13 * field(u,v,(6,15),532)[...,None]
    # Grit and peeling islands of darker, still-damp cedar.
    gum = field(x,v,(25,57),1331) + .56*field(x,v,(67,210),993)
    remnants = np.clip(2.46*(gum+.82*late+.16*wear-1.19),.0,1.)
    color -= remnants[...,None]*[41.,42.,36.]
    pith += .68*remnants+.55*gum
    color += .57*gum[...,None]*[24,17,11]
    # End grain shares the upper part of the atlas. Growth rings distort
    # where a waterlogged end has split across its heart.
    radius = np.hypot((u-.5), (v-.86)*2.5)
    phi = np.arctan2((v-.86)*2.5, u-.5)
    ring = np.sin(384.*(radius+.008*late+.011*wear))
    crack = np.zeros_like(u)
    for a, length in [(1.8,.12), (-.25,.19), (-1.7,.042), (.73,.212), (-2.58,.159),(.81,.183)]:
        crack += np.exp(-np.square((phi-a+.017*wear)*radius*275)) * np.clip((radius-length)*20, 0., 1.)
    core = 13*wear + 6*ring - 103*crack + 7*pores - 35*radius
    core += 14*field(u,v,(32,64),227) + 8*field(u,v,(180,60),909)
    core -= 44*np.exp(-23*radius)
    color = np.where((v > .73)[...,None], [139,112,86] + core[...,None], color)
    height = np.where(v > .73, core/36., pith-.17*pores)
    save(here, "silver_cedar", color, height, .40)


def basalt(here):
    u, v = uv(1024, 768)
    a = field(u, v, (7,8), 166)
    b = field(u, v, (22,15), 175)
    c = field(u, v, (85,75), 65)
    d = field(u, v, (244,168), 60)
    grit = np.random.default_rng(16).normal(size=u.shape)
    distortion = v + .028*a + .013*b + .005*c + .022*np.sin(2*np.pi*u)
    fissure = np.exp(-np.square(np.sin((u+.014*b + .009*a)*35)*6.6))
    strata = field(u, distortion, (5,61), 307)
    iron = np.clip(a + .64*b + .19*c - .45, 0, 1)
    ash = .82*a + .64*b + .59*c + .47*d + .24*grit - 1.1*fissure + .34*strata
    seams = .43 * np.clip((strata-1.31)*2, 0, 1)
    # A mineral vein field intersects two scales of fractured, tilted joints.
    block = np.zeros_like(u)
    fracture = np.zeros_like(u)
    seed = np.random.default_rng(327)
    for nx, ny, weight in [(7, 4, .46), (15, 17, .31), (45, 31, .21)]:
        pts=seed.random((nx * ny, 2))
        samples=np.stack((u+.006*a+.004*b+.002*c,
                          v+.032*np.sin(6.28*u)+.019*a+.005*c),axis=-1)%1.
        distances,indices=cKDTree(pts,boxsize=1.).query(samples,k=2)
        block += weight*seed.normal(size=nx*ny)[indices[...,0]]
        fracture += weight*np.exp(-np.square((distances[...,1]-distances[...,0])*nx*16.))
    blocks = [103., 95., 82.] + (9*ash+19*block-54*fracture)[...,None] + iron[...,None]*[17, 2, -10]
    blocks += seams[...,None]*[52,49,42]
    moss = np.clip(.34*b + .37*a + .12*d-.46, 0, 1)
    lichen = np.clip(c+1.12*d+.4*grit-2.3, 0,1)
    blocks += moss[...,None]*[-14,9,-23] + lichen[...,None]*[58,61,39]
    save(here, 'basalt', blocks, .42*ash+block-3*fracture+.13*seams, .68)


def substrate(stage):
    clouds = []
    for node in stage.Traverse():
        if not node.IsA(UsdGeom.Mesh) or not node.GetName().startswith('Terrain_') or 'Blend' in node.GetName():
            continue
        m = UsdGeom.Mesh(node)
        xf = np.array(m.ComputeLocalToWorldTransform(0))
        clouds.append(np.asarray(m.GetPointsAttr().Get()) @ xf[:3,:3] + xf[3,:3])
    points = np.concatenate(clouds)
    field = LinearNDInterpolator(points[:, (0, 2)], points[:, 1], fill_value=-6.)
    return field


def material(stage, name):
    path = "/root/_materials/" + name
    mat = UsdShade.Material.Define(stage, path)
    def shader(key, typ):
        node = UsdShade.Shader.Define(stage, path + "/" + key)
        node.CreateIdAttr(typ)
        return node
    t = Sdf.ValueTypeNames
    bsdf = shader("Surface", "UsdPreviewSurface")
    mat.CreateSurfaceOutput().ConnectToSource(bsdf.ConnectableAPI(), "surface")
    bsdf.CreateInput("roughness", t.Float).Set(.846)
    st = shader("UV", "UsdPrimvarReader_float2")
    st.CreateInput("varname",t.String).Set("st")
    for parameter, suffix in [("diffuseColor",".jpg"), ("normal","_n.png")]:
        n = shader(parameter, "UsdUVTexture")
        n.CreateInput("file", t.Asset).Set(Sdf.AssetPath("./textures/" + name + suffix))
        n.CreateInput("st", t.Float2).ConnectToSource(st.ConnectableAPI(), "result")
        normal = parameter == "normal"
        n.CreateInput("sourceColorSpace", t.Token).Set("raw" if normal else "sRGB")
        if normal:
            n.CreateInput("scale", t.Float4).Set((2., 2., 2., 1.))
            n.CreateInput("bias", t.Float4).Set((-1., -1., -1., 0.))
        for axis in "ST":
            n.CreateInput("wrap" + axis,t.Token).Set("repeat")
        bsdf.CreateInput(parameter, t.Normal3f if normal else t.Color3f).ConnectToSource(n.ConnectableAPI(), "rgb")
    return mat


def stand(stage, elevation):
    # Use the licensed coastal species as saplings and full-grown crowns.
    # Across the opening three sparse clumps alternate with denser belts.
    random = np.random.default_rng(54108)
    stands = [(5.8,23.2), (-14.4,20.8), (-29.8,11.4), (22.1,11.2), (32.,2.8)]
    heroes = {6:(12.3,24.7,.68),54:(2.4,27.,1.16),24:(-16.1,23.2,1.16),
              68:(-7.,32.,1.21),21:(23.,16.4,.63),74:(-27.4,8.8,.77),
              43:(-28.1,13.5,.78),32:(8.28,24.77,.41),49:(5.1,21.04,.38),
              65:(-15.,18.46,.38),79:(-26.3,11.4,.27), 58:(31.86,4.85,.47)}
    for node in stage.GetPrimAtPath('/root/Root').GetChildren():
        name = node.GetName()
        if not name.startswith(('Tree_Hero_Spruce_', 'Understory_', 'Tree_RedAlder_', 'Sway_Grass_')):
            continue
        index = int(name.split('_')[-1])
        t = node.GetAttribute("xformOp:translate")
        x,back,_ = t.Get()
        z = -back
        if name.startswith('Tree_Hero'):
            x,z,scale=heroes.get(index,(x,z,random.uniform(.74,1.35)))
            size=.37
        elif name.startswith('Tree_RedAlder'):
            size=.27
            scale=random.uniform(.63,1.33)
        else:
            size=.052
            scale=random.uniform(.56,1.81)
            if random.random() < .64:
                base=stands[random.integers(len(stands))]
                x,z=base+random.standard_normal(2)*[2.76,1.55]
        h=float(elevation(x,z))-size*scale
        t.Set((float(x),float(-z),h))
        xf=UsdGeom.Xformable(node)
        xf.AddRotateZOp().Set(float(random.uniform(-180.,180.)))
        xf.AddScaleOp().Set((scale,scale,scale*random.uniform(.87,1.12)))


def tuft(stage, elevation, foliage):
    """Re-use the libre shoreline clumps in ragged drifts along the berm."""
    seed = np.random.default_rng(8962)
    donors = tuple(foliage)
    layer=stage.GetRootLayer()
    path="/root/Root/"
    rows=[
        (31.8,3.6), (26.,7.54), (21.6,11.), (18.1,14.7), (16.42,17.),
        (12.,19.), (5.3,21.), (2.5,23.), (-4.,21.), (-10.,18.2),
        (-15.,16.2), (-19.,14.7),(-22.6,10.1),(-26.,7.4),(-33.,5.),
    ]
    for i, (x,z) in enumerate(rows):
        for j in range(seed.integers(8, 15)):
            px,pz = (x,z)+seed.normal(size=2)*[1.74,1.14]
            size = seed.uniform(.48,1.17)
            y = float(elevation(px,pz)) - .053*size
            src=path+donors[seed.integers(len(donors))]
            name=f"Sway_Nursery_{i:02d}_{j:02d}"
            dst=path+name
            if not Sdf.CopySpec(layer, src, layer, dst):
                raise ValueError("Failed to transfer authored grass")
            obj=stage.GetPrimAtPath(dst)
            obj.GetAttribute("xformOp:translate").Set((px,-pz,y))
            obj.GetAttribute("xformOp:rotateZ").Set(float(seed.uniform(-180.,180.)))
            obj.GetAttribute("xformOp:scale").Set((size,size,size*seed.uniform(.61,1.25)))
            foliage.append(name)


def ruffle(stage):
    # The free kit has intentionally crossing ribbon cards. Where 2 branches
    # approach the same plane, introduce small opposing bends at the tips.
    # Equal points (split texture seams) get identical offsets.
    for node in stage.Traverse():
        if not node.IsA(UsdGeom.Mesh) or not node.GetName().startswith("Mesh_needles"):
            continue
        mesh=UsdGeom.Mesh(node)
        v=np.asarray(mesh.GetPointsAttr().Get(),dtype="f8")
        q=v@np.array([[2.674,1.642,4.053],[-3.125,5.042,6.718],[2.582,4.197,7.73]])
        v+=.021*np.sin(q)+.009*np.sin(q*2.347)
        # Residual planar encounters in the distant crowns, seen from
        # above. Roll local groups of tips off the crossing planes by
        # a few millimetres while retaining every authored ribbon and UV.
        matrix=np.asarray(mesh.ComputeLocalToWorldTransform(0))
        world=v@matrix[:3,:3]+matrix[3,:3]
        for center in [(8.17,7.22,46.68),(74.95,25.43,110.19),(55.82,28.58,118.87),
                       (-15.36,8.05,53.77),(-68.47,14.43,80.09),(-59.89,10.47,.47),(-33.03,17.24,68.56)]:
            dist2=np.square(world-np.asarray(center)).sum(axis=1)
            selected=dist2<16.
            weight=np.maximum(.0,1.-dist2[selected]/16.)**2
            v[selected]+=.022*weight[:,None]*np.sin(q[selected]*5.1)
        vv=Vt.Vec3fArray.FromNumpy(v.astype('f4'))
        mesh.GetPointsAttr().Set(vv)
        mesh.GetExtentAttr().Set(UsdGeom.PointBased.ComputeExtent(vv))


def populate(land, output, resources, manifest):
    from strand import grade, sediment
    sediment(land / 'textures')
    wood(land / 'textures')
    basalt(land / 'textures')
    stage = Usd.Stage.Open(str(land / 'midground.usdc'))
    grade(stage, resources / "shore-bed.png", manifest["shore"])
    elevation = substrate(stage)
    stand(stage, elevation)
    ruffle(stage)
    tuft(stage, elevation, manifest["midground"]["windSway"]["entities"])
    subprocess.run([Path(shutil.which("blender")).resolve(), "--background", "--factory-startup", "--python-exit-code", "1",
                    "--python", Path(__file__).with_name("model.py"), "--", output], check=True)
    mats = {key: material(stage, key) for key in ("silver_cedar", "basalt")}
    inventory = json.loads((output / "modeled.json").read_text())
    with np.load(output / "modeled.npz") as baked:
        for key, obj in inventory.items():
            base = "/root/Root/" + key
            UsdGeom.Xform.Define(stage, base)
            m = UsdGeom.Mesh.Define(stage, base + "/Relief")
            points = baked[key + ".p"]
            if obj["onGround"]:
                local = elevation(points[:,0], -points[:,1])
                if key.startswith(("Skerries_", "Fibre_", "Shingle_")):
                    # Settle each fragment separately instead of levelling a
                    # whole tide pool with one shared percentile.
                    points[:,2] += local
                    if key.startswith(("Shingle_", "Skerries_")):
                        points[:,2] += .0021*np.sin(77.*points[:,0]+119.*points[:,1])
                else:
                    gap = points[:,2] - local
                    # The same tide leaves some logs proud and half buries others.
                    n = int(key.split("_")[-1])
                    percentile = (17,31,25,14,24)[n%5] if key.startswith("Silverwood_") else 24
                    points[:,2] -= np.percentile(gap, percentile)
            vv = Vt.Vec3fArray.FromNumpy(points)
            indices = Vt.IntArray.FromNumpy(baked[key + ".i"])
            m.CreatePointsAttr(vv)
            m.CreateFaceVertexIndicesAttr(indices)
            m.CreateFaceVertexCountsAttr(Vt.IntArray(len(indices)//3, 3))
            if obj["onGround"]:
                normals = np.zeros_like(points)
                normals[np.asarray(indices)] = baked[key + ".n"]
                m.CreateNormalsAttr(Vt.Vec3fArray.FromNumpy(normals))
                m.SetNormalsInterpolation('vertex')
            else:
                m.CreateNormalsAttr(Vt.Vec3fArray.FromNumpy(baked[key + ".n"]))
                m.SetNormalsInterpolation('faceVarying')
            m.CreateSubdivisionSchemeAttr("none")
            m.CreateExtentAttr(UsdGeom.PointBased.ComputeExtent(vv))
            uvmap = UsdGeom.PrimvarsAPI(m).CreatePrimvar("st",Sdf.ValueTypeNames.TexCoord2fArray, "faceVarying")
            uvmap.Set(Vt.Vec2fArray.FromNumpy(baked[key + ".uv"]))
            UsdShade.MaterialBindingAPI.Apply(m.GetPrim()).Bind(mats[obj['material']])
    stage.GetRootLayer().Save()
