using System;
using System.IO;
using UnityEngine;

namespace Tandem.MonoAdapter
{
    internal sealed class KayKitAvatar : IDisposable
    {
        // Rig and clips from Kay Lousberg, KayKit Adventurers 1.0 (CC0 1.0).
        // https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0
        struct JointPose
        {
            public Vector3 Position, Scale;
            public Quaternion Rotation;

            public JointPose(BinaryReader reader)
            {
                Position = Vector(reader);
                Rotation = new Quaternion(reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle());
                Scale = Vector(reader);
            }

            public void Apply(Transform target)
            {
                target.localPosition = Position;
                target.localRotation = Rotation;
                target.localScale = Scale;
            }

            public static JointPose Blend(JointPose a, JointPose b, float t)
            {
                return new JointPose {
                    Position = Vector3.Lerp(a.Position, b.Position, t),
                    Rotation = Quaternion.Slerp(a.Rotation, b.Rotation, t),
                    Scale = Vector3.Lerp(a.Scale, b.Scale, t)
                };
            }
        }

        sealed class Clip
        {
            public int Frames;
            public float Duration;
            public JointPose[] Samples;
        }

        readonly Clip[] clips = new Clip[8];
        Transform[] joints;
        JointPose[] displayed, transitionFrom;
        Mesh mesh;
        Texture2D texture;
        int active = -1;
        float time, transition;

        static Vector3 Vector(BinaryReader reader)
        {
            return new Vector3(reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle());
        }

        // Index counts in convert.py order: both arms, torso, head, both legs.
        static readonly int[,] ranges = {
            { 3564, 3156, 2868, 2856 },
            { 3384, 3012, 3099, 2640 },
            { 3480, 3516, 2319, 2448 },
            { 2808, 3690, 3081, 2508 }
        };

        static int[] SelectParts(AvatarKind avatar, int parts, int[] indices)
        {
            if (parts == 15) return indices;
            int read = 0, write = 0;
            for (int part = 0; part < 4; part++)
            {
                int count = ranges[(int)avatar, part];
                if ((parts & (1 << part)) != 0)
                {
                    Array.Copy(indices, read, indices, write, count);
                    write += count;
                }
                read += count;
            }
            if (read != indices.Length || write == 0) throw new InvalidDataException("Unexpected KayKit mesh layout.");
            Array.Resize(ref indices, write);
            return indices;
        }

        public KayKitAvatar(Transform root, Material material, AvatarKind avatar, int parts)
        {
            string resource = avatar.ToString().ToLowerInvariant() + ".bin";
            using (var reader = new BinaryReader(typeof(KayKitAvatar).Assembly.GetManifestResourceStream(resource)))
            {
                int vertices = reader.ReadInt32(), indexCount = reader.ReadInt32();
                int nodeCount = reader.ReadInt32(), boneCount = reader.ReadInt32(), textureBytes = reader.ReadInt32();
                var positions = new Vector3[vertices];
                var normals = new Vector3[vertices];
                var uv = new Vector2[vertices];
                var weights = new BoneWeight[vertices];
                for (int i = 0; i < vertices; i++)
                {
                    positions[i] = Vector(reader);
                    normals[i] = Vector(reader);
                    uv[i] = new Vector2(reader.ReadSingle(), reader.ReadSingle());
                    weights[i] = new BoneWeight {
                        boneIndex0 = reader.ReadByte(), boneIndex1 = reader.ReadByte(),
                        boneIndex2 = reader.ReadByte(), boneIndex3 = reader.ReadByte(),
                        weight0 = reader.ReadSingle(), weight1 = reader.ReadSingle(),
                        weight2 = reader.ReadSingle(), weight3 = reader.ReadSingle()
                    };
                }
                var indices = new int[indexCount];
                for (int i = 0; i < indexCount; i++) indices[i] = reader.ReadUInt16();

                var body = new GameObject("Tandem KayKit Avatar");
                body.transform.SetParent(root, false);
                body.transform.localRotation = Quaternion.Euler(0, 180, 0);
                joints = new Transform[nodeCount];
                displayed = new JointPose[nodeCount];
                transitionFrom = new JointPose[nodeCount];
                for (int i = 0; i < nodeCount; i++) joints[i] = new GameObject("Joint").transform;
                for (int i = 0; i < nodeCount; i++)
                {
                    int parent = reader.ReadInt32();
                    joints[i].SetParent(parent < 0 ? body.transform : joints[parent], false);
                    new JointPose(reader).Apply(joints[i]);
                }
                var bones = new Transform[boneCount];
                var bind = new Matrix4x4[boneCount];
                for (int i = 0; i < boneCount; i++)
                {
                    bones[i] = joints[reader.ReadInt32()];
                    var matrix = new Matrix4x4();
                    for (int column = 0; column < 4; column++)
                        for (int row = 0; row < 4; row++) matrix[row, column] = reader.ReadSingle();
                    bind[i] = matrix;
                }

                mesh = new Mesh { vertices = positions, normals = normals, uv = uv, triangles = SelectParts(avatar, parts, indices),
                    boneWeights = weights, bindposes = bind };
                var renderer = body.AddComponent<SkinnedMeshRenderer>();
                renderer.sharedMesh = mesh;
                renderer.bones = bones;
                renderer.localBounds = new Bounds(new Vector3(0, .8f, 0), new Vector3(3f, 3f, 3f));
                texture = new Texture2D(256, 256, TextureFormat.RGBA32, false);
                texture.LoadRawTextureData(reader.ReadBytes(textureBytes));
                texture.Apply(false, true);
                if (material != null)
                {
                    material.SetTexture(material.HasProperty("_BaseMap") ? "_BaseMap" : "_MainTex", texture);
                    renderer.sharedMaterial = material;
                }
                for (int i = 0; i < clips.Length; i++)
                {
                    var clip = new Clip { Frames = reader.ReadInt32(), Duration = reader.ReadSingle() };
                    clip.Samples = new JointPose[clip.Frames * nodeCount];
                    for (int j = 0; j < clip.Samples.Length; j++) clip.Samples[j] = new JointPose(reader);
                    clips[i] = clip;
                }
            }
            Animate(0, 0, 0);
        }

        public void Animate(int state, float delta, float speed)
        {
            if (state != active)
            {
                transition = active < 0 ? 1f : 0f;
                Array.Copy(displayed, transitionFrom, displayed.Length);
                active = state;
                time = 0;
            }
            var clip = clips[active];
            float rate = active == 1 ? Mathf.Clamp(speed / 1.6f, .65f, 1.4f)
                : active == 2 ? Mathf.Clamp(speed / 3.5f, .75f, 1.35f) : 1f;
            time += delta * rate;
            time = active == 3 || active >= 5 ? Mathf.Min(time, clip.Duration) : time % clip.Duration;
            transition = Mathf.Min(1f, transition + delta * 8f);
            float frame = time / clip.Duration * (clip.Frames - 1);
            int first = Mathf.FloorToInt(frame);
            int second = Mathf.Min(first + 1, clip.Frames - 1);
            for (int i = 0; i < joints.Length; i++)
            {
                var pose = JointPose.Blend(clip.Samples[first * joints.Length + i],
                    clip.Samples[second * joints.Length + i], frame - first);
                displayed[i] = JointPose.Blend(transitionFrom[i], pose, transition);
                displayed[i].Apply(joints[i]);
            }
        }

        public void Dispose()
        {
            UnityEngine.Object.Destroy(mesh);
            UnityEngine.Object.Destroy(texture);
        }
    }
}
