# Convert the CC0 Adventurers GLBs from KayKit (source revision 672074b73ba276876a19e8816ecdc5241817ab47).
# Usage: python3 convert.py <directory containing the official GLBs> <output directory>
import json, struct, sys, bisect, math, subprocess
from pathlib import Path

source, target = map(Path, sys.argv[1:3])
choices = {'Knight': 'scout','Barbarian':'robot','Rogue_Hooded':'orb','Mage':'archaeologist'}
clips = ['Idle','Walking_A','Running_A','Jump_Start','Jump_Idle','Jump_Land','Wave','Cheer']
for name, choice in choices.items():
    raw = (source / (name + '.glb')).read_bytes()
    length = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    data = raw[28+length:]
    def view(key):
        v = doc['bufferViews'][key]
        start = v.get('byteOffset',0)
        return data[start:start+v['byteLength']]
    def accessor(key):
        a = doc['accessors'][key]
        v = doc['bufferViews'][a['bufferView']]
        fmt = '<' + {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}[a['type']] * {5126:'f',5123:'H',5125:'I',5121:'B'}[a['componentType']]
        size = struct.calcsize(fmt)
        content = view(a['bufferView'])
        return [struct.unpack_from(fmt, content, a.get('byteOffset',0) + i*v.get('byteStride',size)) for i in range(a['count'])]
    def transform(node):
        return [node.get('translation',[0,0,0]),node.get('rotation',[0,0,0,1]),node.get('scale',[1,1,1])]
    def converted(components):
        (x,y,z),(qx,qy,qz,qw),s = components
        return (x,y,-z,-qx,-qy,qz,qw,*s)
    nodes = doc['nodes']
    rig = doc['skins'][0]
    joints = rig['joints']
    parents = {child:index for index,node in enumerate(nodes) for child in node.get('children',[])}
    pos, normal, uv, ids, weights, tris = [], [], [], [], [], []
    for node in nodes:
        if node.get('skin') != 0:
            continue
        assert 'translation' not in node and 'rotation' not in node and 'scale' not in node
        for mesh in doc['meshes'][node['mesh']]['primitives']:
            attrs = mesh['attributes']
            offset = len(pos)
            indices = [offset+x[0] for x in accessor(mesh['indices'])]
            for i in range(0,len(indices),3):
                a,b,c = indices[i:i+3]
                tris.extend((a,c,b))
            pos.extend((x,y,-z) for x,y,z in accessor(attrs['POSITION']))
            normal.extend((x,y,-z) for x,y,z in accessor(attrs['NORMAL']))
            uv.extend((u,1-v) for u,v in accessor(attrs['TEXCOORD_0']))
            ids.extend(accessor(attrs['JOINTS_0']))
            weights.extend(accessor(attrs['WEIGHTS_0']))
    assert 0 < len(pos) <= 65535
    image = subprocess.run(['ffmpeg','-v','error','-f','image2pipe','-i','pipe:0',
        '-vf','scale=256:256:flags=lanczos,vflip','-pix_fmt','rgba','-f','rawvideo','pipe:1'],
        input=view(doc['images'][0]['bufferView']),capture_output=True,check=True).stdout
    assert len(image) == 256 * 256 * 4
    out = bytearray()
    def write(fmt,*args):
        out.extend(struct.pack('<'+fmt,*args))
    write('5i', len(pos),len(tris),len(nodes),len(joints),len(image))
    for fields in zip(pos,normal,uv,ids,weights):
        write('8f4B4f',*(item for field in fields for item in field))
    write(f'{len(tris)}H',*tris)
    for i,node in enumerate(nodes):
        write('i10f',parents.get(i,-1),*converted(transform(node)))
    for index,matrix in zip(joints,accessor(rig['inverseBindMatrices'])):
        signs = (1,1,-1,1)
        write('i16f',index,*(value*signs[i//4]*signs[i%4] for i,value in enumerate(matrix)))
    out.extend(image)
    for clip in clips:
        animation = next(a for a in doc['animations'] if a['name']==('Cheer' if clip=='Wave' else clip))
        channels = []
        for channel in animation['channels']:
            sampler = animation['samplers'][channel['sampler']]
            assert sampler.get('interpolation','LINEAR') in ('LINEAR','STEP')
            times = [t[0] for t in accessor(sampler['input'])]
            vals = accessor(sampler['output'])
            path = ['translation','rotation','scale'].index(channel['target']['path'])
            channels.append((channel['target']['node'],path,times,vals,sampler.get('interpolation')=='STEP'))
        duration = max(c[2][-1] for c in channels)
        frames = max(2, math.ceil(duration*60)+1)
        write('if',frames,duration)
        print(name,clip,frames)
        wrist = next(i for i,node in enumerate(nodes) if node.get('name') == 'hand.r')
        for frame in range(frames):
            time = duration*frame/(frames-1)
            transforms = [transform(node) for node in nodes]
            for node,path,times,vals,step in channels:
                index = bisect.bisect_right(times,time)
                if index==0 or index==len(times) or step:
                    value = vals[max(0,index-1)]
                else:
                    a,b = vals[index-1:index+1]
                    f = (time-times[index-1])/(times[index]-times[index-1])
                    if path==1 and sum(x*y for x,y in zip(a,b))<0:
                        b = tuple(-x for x in b)
                    value = tuple(x+(y-x)*f for x,y in zip(a,b))
                    if path==1:
                        norm = math.sqrt(sum(x*x for x in value))
                        value = tuple(x/norm for x in value)
                transforms[node][path]=value
            if clip == 'Wave':
                # Reuse the raised arm posture and add a short wrist wave.
                qx,qy,qz,qw = transforms[wrist][1]
                phase = frame/(frames-1)
                angle = .55 * math.sin(phase*6*math.pi) * math.sin(phase*math.pi)
                c, k = math.cos(angle/2), math.sin(angle/2)
                transforms[wrist][1] = (qx*c+qw*k, qy*c+qz*k, qz*c-qy*k, qw*c-qx*k)
            for t in transforms:
                write('10f',*converted(t))
    (target / (choice + '.bin')).write_bytes(out)
