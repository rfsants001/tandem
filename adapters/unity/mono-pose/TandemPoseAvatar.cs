using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace Tandem.MonoAdapter
{
    internal sealed class PoseAvatar : IDisposable
    {
        GameObject root;
        Transform visualSource;
        ulong scene;
        AvatarKind current;
        bool usingGameModel;
        Material fallbackMaterial;
        Texture2D avatarTexture;
        Transform[] gaitBones;
        Transform[] rigidLimbs;
        Transform orbSpin;
        Transform orbBody;
        float shoulderRest;
        Vector3 previousPosition;
        float gaitDistance, movementBlend, verticalSpeed, airBlend, landingBlend, idleTime, orbAngle;
        bool airborne;
        enum Locomotion { Idle, Walk, Run, Jump, Fall, Land }
        Locomotion locomotion;
        bool hasPreviousPosition;
        readonly List<Mesh> snapshots = new List<Mesh>();

        public static bool CanReuse(Transform player)
        {
            return player != null && Visuals(player).Count > 0;
        }

        static List<Renderer> Visuals(Transform player)
        {
            var result = new List<Renderer>();
            var bounds = new Bounds();
            int vertices = 0;
            foreach (var renderer in player.GetComponentsInChildren<Renderer>(false))
            {
                if (result.Count == 24) break;
                var meshRenderer = renderer as MeshRenderer;
                var skinned = renderer as SkinnedMeshRenderer;
                var filter = meshRenderer != null ? meshRenderer.GetComponent<MeshFilter>() : null;
                var mesh = skinned != null ? skinned.sharedMesh : filter != null ? filter.sharedMesh : null;
                if (mesh == null || mesh.vertexCount > 200000 || mesh.subMeshCount == 0 || !renderer.enabled) continue;
                if (renderer.bounds.size.magnitude > 6f || FirstPersonOnly(renderer.transform, player)) continue;
                vertices += mesh.vertexCount;
                if (vertices > 400000) return new List<Renderer>();
                if (result.Count == 0) bounds = renderer.bounds;
                else bounds.Encapsulate(renderer.bounds);
                result.Add(renderer);
            }
            if (bounds.size.y < .75f || bounds.size.y > 4f || bounds.size.x > 3f || bounds.size.z > 3f) result.Clear();
            return result;
        }

        static bool FirstPersonOnly(Transform part, Transform player)
        {
            for (var node = part; node != null && node != player; node = node.parent)
            {
                if (node.GetComponent<Camera>() != null) return true;
                var name = node.name.ToLowerInvariant();
                if (name.Contains("viewmodel") || name.Contains("firstperson") || name.Contains("first_person")
                    || name.Contains("fp_arms") || name.Contains("camera")) return true;
            }
            return false;
        }

        public void Show(Pose pose, Transform source)
        {
            if (!pose.Available)
            {
                if (root != null && root.activeSelf) root.SetActive(false);
                return;
            }
            bool useModel = pose.UsesGameModel && source != null;
            if (root == null || scene != pose.Scene || current != pose.Avatar || visualSource != (useModel ? source : null))
            {
                Dispose();
                root = new GameObject("Tandem Remote Avatar");
                scene = pose.Scene;
                current = pose.Avatar;
                visualSource = useModel ? source : null;
                if (useModel)
                {
                    try { usingGameModel = BuildVisual(root.transform, source); }
                    catch (Exception) { usingGameModel = false; }
                }
                if (!usingGameModel)
                {
                    if (root.transform.childCount > 0)
                    {
                        UnityEngine.Object.Destroy(root);
                        root = new GameObject("Tandem Remote Avatar");
                        ReleaseSnapshots();
                    }
                    BuildFallback(root.transform, current);
                }
            }
            var position = new Vector3(pose.X, pose.Y, pose.Z);
            var rotation = Quaternion.Euler(0f, pose.Yaw, 0f);
            root.transform.SetPositionAndRotation(position, rotation);
            if (gaitBones != null || rigidLimbs != null || orbSpin != null)
                AnimateGait(position, rotation, Time.unscaledDeltaTime);
            if (!root.activeSelf) root.SetActive(true);
        }

        bool BuildVisual(Transform target, Transform source)
        {
            var renderers = Visuals(source);
            if (renderers.Count == 0) return false;
            foreach (var original in renderers)
            {
                Mesh asset;
                if (original is SkinnedMeshRenderer skinned)
                {
                    asset = new Mesh();
                    snapshots.Add(asset);
                    skinned.BakeMesh(asset);
                }
                else asset = original.GetComponent<MeshFilter>().sharedMesh;
                var part = new GameObject("Visual");
                part.transform.SetParent(target, false);
                part.transform.localPosition = Quaternion.Inverse(source.rotation) * (original.transform.position - source.position);
                part.transform.localRotation = Quaternion.Inverse(source.rotation) * original.transform.rotation;
                part.transform.localScale = original.transform.lossyScale;
                part.AddComponent<MeshFilter>().sharedMesh = asset;
                part.AddComponent<MeshRenderer>().sharedMaterials = original.sharedMaterials;
            }
            return true;
        }

        void BuildFallback(Transform root, AvatarKind kind)
        {
            var shader = Shader.Find("Universal Render Pipeline/Lit");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Standard");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Unlit/Texture");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Unlit/Color");
            if (shader != null && shader.isSupported) fallbackMaterial = new Material(shader);
            if (kind == AvatarKind.Orb) BuildOrb(root);
            else if (kind == AvatarKind.Robot) BuildRobot(root);
            else
            {
                // Mint models (CC0 1.0), converted to Unity coordinates and RGB:
                // https://mint.gg/free-3d-models/archaeologist-character
                // https://mint.gg/free-3d-models/orange-spacesuit-astronaut
                bool archaeology = kind == AvatarKind.Archaeologist;
                shoulderRest = archaeology ? 33f : 13f;
                if (!BuildTexturedAvatar(root, archaeology ? "TandemArchaeologist.bin" : "TandemScout.bin",
                    archaeology ? 15092 : 14718, archaeology ? 57330 : 57834))
                    BuildScout(root);
            }
        }

        bool BuildTexturedAvatar(Transform root, string asset, int vertexCount, int indexCount)
        {
            if (fallbackMaterial == null) return false;
            string textureProperty = fallbackMaterial.HasProperty("_BaseMap") ? "_BaseMap" : "_MainTex";
            if (!fallbackMaterial.HasProperty(textureProperty)) return false;
            const int textureSize = 512;
            const int textureBytes = textureSize * textureSize * 3;
            using (var resource = typeof(PoseAvatar).Assembly.GetManifestResourceStream(asset))
            {
                if (resource == null || resource.Length != vertexCount * 32 + indexCount * 2 + textureBytes)
                    return false;
                using (var reader = new BinaryReader(resource))
                {
                    var vertices = ReadVectors(reader, vertexCount);
                    var normals = ReadVectors(reader, vertexCount);
                    var uv = new Vector2[vertexCount];
                    var triangles = new int[indexCount];
                    for (int i = 0; i < uv.Length; i++)
                        uv[i] = new Vector2(reader.ReadSingle(), reader.ReadSingle());
                    for (int i = 0; i < triangles.Length; i++)
                        triangles[i] = reader.ReadUInt16();

                    var mesh = new Mesh();
                    snapshots.Add(mesh);
                    mesh.vertices = vertices;
                    mesh.normals = normals;
                    mesh.uv = uv;
                    mesh.triangles = triangles;
                    avatarTexture = new Texture2D(textureSize, textureSize, TextureFormat.RGB24, false);
                    avatarTexture.LoadRawTextureData(reader.ReadBytes(textureBytes));
                    avatarTexture.Apply(false, true);
                    fallbackMaterial.SetTexture(textureProperty, avatarTexture);
                    var body = new GameObject("Tandem Avatar Model");
                    body.transform.SetParent(root, false);
                    BuildGait(body, mesh, vertices);
                }
            }
            return true;
        }

        void BuildGait(GameObject body, Mesh mesh, Vector3[] vertices)
        {
            gaitBones = new Transform[8];
            gaitBones[0] = Bone("Body", body.transform, Vector3.zero);
            gaitBones[1] = Bone("Chest", gaitBones[0], new Vector3(0, .88f, 0));
            gaitBones[2] = Bone("Left thigh", gaitBones[0], new Vector3(-.115f, .76f, 0));
            gaitBones[3] = Bone("Right thigh", gaitBones[0], new Vector3(.115f, .76f, 0));
            gaitBones[4] = Bone("Left knee", gaitBones[2], new Vector3(0, -.35f, 0));
            gaitBones[5] = Bone("Right knee", gaitBones[3], new Vector3(0, -.35f, 0));
            gaitBones[6] = Bone("Left shoulder", gaitBones[1], new Vector3(-.23f, .34f, 0));
            gaitBones[7] = Bone("Right shoulder", gaitBones[1], new Vector3(.23f, .34f, 0));
            var bind = new Matrix4x4[gaitBones.Length];
            for (int i = 0; i < bind.Length; i++)
                bind[i] = gaitBones[i].worldToLocalMatrix * body.transform.localToWorldMatrix;
            var weights = new BoneWeight[vertices.Length];
            for (int i = 0; i < vertices.Length; i++)
            {
                var point = vertices[i];
                int side = point.x < 0 ? 0 : 1;
                if (point.y < .52f)
                    weights[i] = Blend(4 + side, 2 + side, Mathf.SmoothStep(1f, 0f, Mathf.InverseLerp(.31f, .51f, point.y)));
                else if (point.y < .79f && Mathf.Abs(point.x) < .25f)
                    weights[i] = Blend(2 + side, 0, Mathf.SmoothStep(1f, 0f, Mathf.InverseLerp(.61f, .79f, point.y)));
                else
                {
                    float arm = Mathf.SmoothStep(0f, 1f, Mathf.InverseLerp(.20f, .31f, Mathf.Abs(point.x)))
                        * Mathf.SmoothStep(1f, 0f, Mathf.InverseLerp(1.17f, 1.30f, point.y));
                    weights[i] = Blend(6 + side, 1, arm);
                }
            }
            mesh.bindposes = bind;
            mesh.boneWeights = weights;
            var renderer = body.AddComponent<SkinnedMeshRenderer>();
            renderer.sharedMesh = mesh;
            renderer.sharedMaterial = fallbackMaterial;
            renderer.bones = gaitBones;
            renderer.rootBone = gaitBones[0];
            var bounds = mesh.bounds;
            bounds.Expand(.5f);
            renderer.localBounds = bounds;
        }

        static Transform Bone(string name, Transform parent, Vector3 position)
        {
            var bone = new GameObject(name).transform;
            bone.SetParent(parent, false);
            bone.localPosition = position;
            return bone;
        }

        static BoneWeight Blend(int first, int second, float weight)
        {
            return weight >= .5f
                ? new BoneWeight { boneIndex0 = first, weight0 = weight, boneIndex1 = second, weight1 = 1f - weight }
                : new BoneWeight { boneIndex0 = second, weight0 = 1f - weight, boneIndex1 = first, weight1 = weight };
        }

        void AnimateGait(Vector3 position, Quaternion rotation, float delta)
        {
            var movement = position - previousPosition;
            previousPosition = position;
            float elevation = movement.y;
            movement.y = 0;
            if (!hasPreviousPosition || movement.sqrMagnitude > 1f || Mathf.Abs(elevation) > 1f || delta <= 0)
            {
                movement = Vector3.zero;
                elevation = 0;
                gaitDistance = movementBlend = verticalSpeed = airBlend = landingBlend = idleTime = 0;
                orbAngle = 0;
                airborne = false;
            }
            hasPreviousPosition = true;
            delta = Mathf.Clamp(delta, 0, .05f);
            idleTime += delta;
            var speed = delta > 0 ? movement.magnitude / delta : 0;
            verticalSpeed = Mathf.Lerp(verticalSpeed, delta > 0 ? elevation / delta : 0f, Mathf.Clamp01(delta * 14f));
            bool wasAirborne = airborne;
            if (wasAirborne || Mathf.Abs(verticalSpeed) > .70f)
            {
                RaycastHit hit;
                bool grounded = Physics.Raycast(position + Vector3.up * .18f, Vector3.down, out hit, .31f,
                    Physics.DefaultRaycastLayers, QueryTriggerInteraction.Ignore) && hit.normal.y >= .55f;
                airborne = !grounded && (wasAirborne || Mathf.Abs(verticalSpeed) > .95f);
            }
            if (wasAirborne && !airborne) landingBlend = 1f;
            else landingBlend = Mathf.MoveTowards(landingBlend, 0, delta * 4.5f);
            airBlend = Mathf.MoveTowards(airBlend, airborne ? 1 : 0, delta * 9f);
            movementBlend = Mathf.MoveTowards(movementBlend, Mathf.Clamp01(speed / 1.8f), delta * 6f);
            locomotion = airborne ? (verticalSpeed > .10f ? Locomotion.Jump : Locomotion.Fall)
                : landingBlend > .1f ? Locomotion.Land
                : speed > 2.4f ? Locomotion.Run : movementBlend > .07f ? Locomotion.Walk : Locomotion.Idle;
            var run = Mathf.InverseLerp(2.1f, 4.2f, speed);
            var strideBlend = movementBlend * (1 - airBlend) * (1 - landingBlend * .65f);
            float airPose = locomotion == Locomotion.Jump ? -1f : 1f;
            float breath = Mathf.Sin(idleTime * 2.5f) * (1 - movementBlend);
            float direction = Vector3.Dot(rotation * Vector3.forward, movement) < -.005f ? -1f : 1f;
            gaitDistance = (gaitDistance + Mathf.Min(movement.magnitude, .2f)
                * Mathf.Lerp(6.5f, 5.2f, run) * direction * (1 - airBlend)) % (2f * Mathf.PI);
            float stride = Mathf.Sin(gaitDistance);
            float lift = Mathf.Cos(gaitDistance);
            if (orbSpin != null)
            {
                orbAngle = (orbAngle + delta * (32f + 45f * run)) % 360f;
                orbSpin.localRotation = Quaternion.Euler(3f + 11f * airBlend, orbAngle, 0f);
                orbBody.localPosition = Vector3.up * (.025f * breath + .08f * airBlend - .10f * landingBlend);
                orbBody.localRotation = Quaternion.Euler(13f * movementBlend + 24f * airPose * airBlend, 0, 0);
                return;
            }
            if (rigidLimbs != null)
            {
                float swing = stride * strideBlend;
                float leg = Mathf.Lerp(23f, 41f, run) * swing;
                float arm = Mathf.Lerp(16f, 35f, run) * swing;
                rigidLimbs[0].localRotation = Quaternion.Euler(leg - 19f * airBlend - 11f * landingBlend, 0, 0);
                rigidLimbs[1].localRotation = Quaternion.Euler(-leg - 12f * airBlend - 11f * landingBlend, 0, 0);
                rigidLimbs[2].localRotation = Quaternion.Euler(-arm + 2f * breath + 38f * airPose * airBlend, 0, 14f * airBlend);
                rigidLimbs[3].localRotation = Quaternion.Euler(arm - 2f * breath + 38f * airPose * airBlend, 0, -14f * airBlend);
                return;
            }
            gaitBones[1].localRotation = Quaternion.Euler(2f * breath + (3f + 10f * run) * strideBlend
                + 12f * landingBlend - 9f * airPose * airBlend, 6f * stride * strideBlend, 0);
            float step = Mathf.Lerp(29f, 49f, run) * stride * strideBlend;
            gaitBones[2].localRotation = Quaternion.Euler(step - 19f * airBlend - 12f * landingBlend, 0, 0);
            gaitBones[3].localRotation = Quaternion.Euler(-step - 11f * airBlend - 12f * landingBlend, 0, 0);
            gaitBones[4].localRotation = Quaternion.Euler(28f * Mathf.Max(0, lift) * strideBlend + 28f * airBlend + 25f * landingBlend, 0, 0);
            gaitBones[5].localRotation = Quaternion.Euler(28f * Mathf.Max(0, -lift) * strideBlend + 21f * airBlend + 25f * landingBlend, 0, 0);
            float hands = Mathf.Lerp(20f, 42f, run) * stride * strideBlend;
            gaitBones[6].localRotation = Quaternion.Euler(-hands + 2f * breath + 34f * airPose * airBlend, 0, shoulderRest - 16f * airBlend);
            gaitBones[7].localRotation = Quaternion.Euler(hands - 2f * breath + 34f * airPose * airBlend, 0, -shoulderRest + 16f * airBlend);
        }

        static Vector3[] ReadVectors(BinaryReader reader, int count)
        {
            var vectors = new Vector3[count];
            for (int i = 0; i < count; i++)
                vectors[i] = new Vector3(reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle());
            return vectors;
        }

        enum Form { Rounded, Sphere, Capsule, Ring }

        void BuildScout(Transform root)
        {
            uint suit = Recipe.Amber ? 0xD18343u : 0x27AE9Bu;
            var leftLeg = Bone("Left leg", root, new Vector3(-.15f, .68f, 0));
            var rightLeg = Bone("Right leg", root, new Vector3(.15f, .68f, 0));
            var leftArm = Bone("Left arm", root, new Vector3(-.30f, 1.19f, 0));
            var rightArm = Bone("Right arm", root, new Vector3(.30f, 1.19f, 0));
            rigidLimbs = new[] { leftLeg, rightLeg, leftArm, rightArm };
            Piece(root, Form.Rounded, 0, .98f, -.20f, .48f, .64f, .32f, 0, 0, 0, 0x345164);
            Piece(root, Form.Capsule, -.15f, .95f, -.34f, .16f, .23f, .16f, 0, 0, 0, 0x91B5AC);
            Piece(root, Form.Capsule, .15f, .95f, -.34f, .16f, .23f, .16f, 0, 0, 0, 0x91B5AC);
            Piece(leftLeg, Form.Capsule, 0, -.29f, 0, .23f, .32f, .23f, 0, 0, -4, 0x314957);
            Piece(rightLeg, Form.Capsule, 0, -.29f, 0, .23f, .32f, .23f, 0, 0, 4, 0x314957);
            Piece(leftLeg, Form.Rounded, -.01f, -.57f, .055f, .25f, .21f, .36f, 0, 0, 0, 0x243744);
            Piece(rightLeg, Form.Rounded, .01f, -.57f, .055f, .25f, .21f, .36f, 0, 0, 0, 0x243744);
            Piece(root, Form.Rounded, 0, .96f, 0, .57f, .63f, .36f, 0, 0, 0, suit);
            Piece(root, Form.Rounded, 0, .76f, .075f, .51f, .12f, .30f, 0, 0, 0, 0x2B4A53);
            Piece(leftArm, Form.Rounded, -.05f, -.21f, 0, .18f, .52f, .22f, 0, 0, -13, 0x5ABFA8);
            Piece(rightArm, Form.Rounded, .05f, -.21f, 0, .18f, .52f, .22f, 0, 0, 13, 0x5ABFA8);
            Piece(leftArm, Form.Sphere, -.10f, -.47f, .02f, .17f, .20f, .18f, 0, 0, 0, 0x324A56);
            Piece(rightArm, Form.Sphere, .10f, -.47f, .02f, .17f, .20f, .18f, 0, 0, 0, 0x324A56);
            Piece(root, Form.Rounded, 0, 1.07f, .176f, .31f, .14f, .07f, 0, 0, 0, 0xC8EFE1);
            Piece(root, Form.Rounded, .078f, 1.07f, .216f, .09f, .034f, .025f, 0, 0, 0, 0xF8C963);
            Piece(root, Form.Sphere, 0, 1.52f, 0, .53f, .48f, .50f, 0, 0, 0, 0xF0EEE0);
            Piece(root, Form.Rounded, 0, 1.51f, .207f, .43f, .23f, .14f, 0, 0, 0, 0x21394E);
            Piece(root, Form.Rounded, -.065f, 1.56f, .274f, .23f, .028f, .015f, 0, 0, 0, 0x8CE3EA);
            Piece(root, Form.Sphere, -.25f, 1.52f, 0, .10f, .16f, .17f, 0, 0, 0, 0xF8C963);
            Piece(root, Form.Sphere, .25f, 1.52f, 0, .10f, .16f, .17f, 0, 0, 0, 0xF8C963);
        }

        void BuildRobot(Transform root)
        {
            var leftLeg = Bone("Left leg", root, new Vector3(-.16f, .67f, 0));
            var rightLeg = Bone("Right leg", root, new Vector3(.16f, .67f, 0));
            var leftArm = Bone("Left arm", root, new Vector3(-.32f, 1.16f, 0));
            var rightArm = Bone("Right arm", root, new Vector3(.32f, 1.16f, 0));
            rigidLimbs = new[] { leftLeg, rightLeg, leftArm, rightArm };
            Piece(leftLeg, Form.Capsule, 0, -.25f, 0, .16f, .29f, .17f, 0, 0, 6, 0x4B416C);
            Piece(rightLeg, Form.Capsule, 0, -.25f, 0, .16f, .29f, .17f, 0, 0, -6, 0x4B416C);
            Piece(leftLeg, Form.Rounded, -.01f, -.555f, .064f, .26f, .22f, .35f, 0, 0, 0, 0x959CDD);
            Piece(rightLeg, Form.Rounded, .01f, -.555f, .064f, .26f, .22f, .35f, 0, 0, 0, 0x959CDD);
            Piece(root, Form.Sphere, 0, .73f, 0, .38f, .28f, .32f, 0, 0, 0, 0x58477E);
            Piece(root, Form.Rounded, 0, 1.02f, 0, .58f, .53f, .39f, 0, 0, 0, 0xE6E5F8);
            Piece(root, Form.Rounded, 0, 1.02f, .182f, .34f, .25f, .095f, 0, 0, 0, 0x887FCA);
            Piece(root, Form.Sphere, 0, 1.03f, .239f, .12f, .12f, .05f, 0, 0, 0, 0x85F2ED);
            Piece(root, Form.Sphere, -.32f, 1.16f, 0, .22f, .22f, .25f, 0, 0, 0, 0x9985D2);
            Piece(root, Form.Sphere, .32f, 1.16f, 0, .22f, .22f, .25f, 0, 0, 0, 0x9985D2);
            Piece(leftArm, Form.Capsule, -.05f, -.20f, 0, .13f, .16f, .14f, 0, 0, -11, 0x514876);
            Piece(rightArm, Form.Capsule, .05f, -.20f, 0, .13f, .16f, .14f, 0, 0, 11, 0x514876);
            Piece(leftArm, Form.Rounded, -.09f, -.36f, .015f, .17f, .20f, .17f, 0, 0, -11, 0xAEABD6);
            Piece(rightArm, Form.Rounded, .09f, -.36f, .015f, .17f, .20f, .17f, 0, 0, 11, 0xAEABD6);
            Piece(root, Form.Rounded, 0, 1.48f, 0, .54f, .40f, .45f, 0, 0, 0, 0xEEEEFC);
            Piece(root, Form.Rounded, 0, 1.48f, .205f, .43f, .25f, .115f, 0, 0, 0, 0x28213F);
            Piece(root, Form.Rounded, -.089f, 1.51f, .267f, .080f, .092f, .034f, 0, 0, 0, 0x8EFFF2);
            Piece(root, Form.Rounded, .089f, 1.51f, .267f, .080f, .092f, .034f, 0, 0, 0, 0x8EFFF2);
            Piece(root, Form.Capsule, .13f, 1.72f, 0, .045f, .112f, .045f, 0, 0, 14, 0x625886);
            Piece(root, Form.Sphere, .108f, 1.84f, 0, .092f, .092f, .092f, 0, 0, 0, 0xC08CFF);
        }

        void BuildOrb(Transform root)
        {
            orbBody = Bone("Orb body", root, Vector3.zero);
            root = orbBody;
            orbSpin = Bone("Rotating rings", root, new Vector3(0, 1.02f, 0));
            Piece(root, Form.Sphere, 0, 1.02f, 0, .60f, .60f, .60f, 0, 0, 0, 0x7656CB);
            Piece(orbSpin, Form.Ring, 0, 0, 0, .89f, .80f, .89f, 47, -15, -25, 0xCBADFF);
            Piece(orbSpin, Form.Ring, 0, 0, 0, .96f, .55f, .96f, -32, 18, 27, 0x83DFC9);
            Piece(root, Form.Sphere, 0, 1.02f, .253f, .36f, .34f, .16f, 0, 0, 0, 0x2C2158);
            Piece(root, Form.Sphere, 0, 1.02f, .322f, .21f, .205f, .079f, 0, 0, 0, 0xB0F3EE);
            Piece(root, Form.Sphere, 0, 1.02f, .361f, .105f, .105f, .035f, 0, 0, 0, 0xF0FFFA);
            Piece(orbSpin, Form.Sphere, -.40f, .24f, .04f, .10f, .10f, .10f, 0, 0, 0, 0xE5C6FF);
            Piece(orbSpin, Form.Sphere, .397f, -.25f, .13f, .082f, .082f, .082f, 0, 0, 0, 0xC7FFF5);
        }

        void Piece(Transform root, Form form, float x, float y, float z, float width, float height, float depth,
            float pitch, float yaw, float roll, uint paint)
        {
            var scale = new Vector3(width, height, depth);
            GameObject part;
            if (form == Form.Rounded || form == Form.Ring)
            {
                part = new GameObject(form.ToString());
                var mesh = form == Form.Rounded ? RoundedMesh(scale) : RingMesh(scale);
                snapshots.Add(mesh);
                part.AddComponent<MeshFilter>().sharedMesh = mesh;
                part.AddComponent<MeshRenderer>();
            }
            else
            {
                part = GameObject.CreatePrimitive(form == Form.Sphere ? PrimitiveType.Sphere : PrimitiveType.Capsule);
                var collider = part.GetComponent<Collider>();
                if (collider != null) { collider.enabled = false; UnityEngine.Object.Destroy(collider); }
                part.transform.localScale = scale;
            }
            part.transform.SetParent(root, false);
            part.transform.localPosition = new Vector3(x, y, z);
            part.transform.localRotation = Quaternion.Euler(pitch, yaw, roll);
            var color = new Color(((paint >> 16) & 255) / 255f, ((paint >> 8) & 255) / 255f, (paint & 255) / 255f);
            var material = new MaterialPropertyBlock();
            material.SetColor("_Color", color);
            material.SetColor("_BaseColor", color);
            material.SetFloat("_Smoothness", .61f);
            material.SetFloat("_Glossiness", .61f);
            var renderer = part.GetComponent<Renderer>();
            if (fallbackMaterial != null) renderer.sharedMaterial = fallbackMaterial;
            renderer.SetPropertyBlock(material);
        }

        static Mesh RoundedMesh(Vector3 scale)
        {
            var vertices = new List<Vector3>();
            var normals = new List<Vector3>();
            var indices = new List<int>();
            var half = scale * .5f;
            float radius = Mathf.Min(half.x, Mathf.Min(half.y, half.z)) * .79f;
            var inner = half - Vector3.one * radius;
            var faces = new[] { Vector3.right, Vector3.left, Vector3.up, Vector3.down, Vector3.forward, Vector3.back };
            const int steps = 9;
            foreach (var face in faces)
            {
                var u = Mathf.Abs(face.y) > .5f ? Vector3.right : Vector3.up;
                var v = Vector3.Cross(face, u);
                var faceOrigin = Vector3.Scale(face, half);
                int start = vertices.Count;
                for (int row = 0; row < steps; row++)
                for (int col = 0; col < steps; col++)
                {
                    var unrounded = faceOrigin + Vector3.Scale(u, half) * (2f * col / (steps - 1) - 1f)
                        + Vector3.Scale(v, half) * (2f * row / (steps - 1) - 1f);
                    var core = new Vector3(Mathf.Clamp(unrounded.x, -inner.x, inner.x),
                        Mathf.Clamp(unrounded.y, -inner.y, inner.y), Mathf.Clamp(unrounded.z, -inner.z, inner.z));
                    var normal = (unrounded - core).normalized;
                    vertices.Add(core + normal * radius);
                    normals.Add(normal);
                    if (row < steps - 1 && col < steps - 1) Quad(indices, start + row * steps + col, steps);
                }
            }
            return BuildMesh(vertices, normals, indices);
        }

        static Mesh RingMesh(Vector3 scale)
        {
            const int around = 48, tube = 12, stride = tube + 1;
            var vertices = new List<Vector3>();
            var normals = new List<Vector3>();
            var indices = new List<int>();
            for (int row = 0; row <= around; row++)
            {
                float angle = 2f * Mathf.PI * row / around;
                var outward = new Vector3(Mathf.Cos(angle), 0, Mathf.Sin(angle));
                for (int col = 0; col <= tube; col++)
                {
                    float spin = 2f * Mathf.PI * col / tube;
                    var direction = outward * Mathf.Cos(spin) + Vector3.up * Mathf.Sin(spin);
                    vertices.Add(Vector3.Scale(outward * .465f + direction * .035f, scale));
                    normals.Add(new Vector3(direction.x / scale.x, direction.y / scale.y, direction.z / scale.z).normalized);
                    if (row < around && col < tube) Quad(indices, row * stride + col, stride);
                }
            }
            return BuildMesh(vertices, normals, indices);
        }

        static void Quad(List<int> indices, int i, int stride)
        {
            indices.Add(i); indices.Add(i + 1); indices.Add(i + stride);
            indices.Add(i + 1); indices.Add(i + stride + 1); indices.Add(i + stride);
        }

        static Mesh BuildMesh(List<Vector3> vertices, List<Vector3> normals, List<int> indices)
        {
            var mesh = new Mesh();
            mesh.SetVertices(vertices);
            mesh.SetNormals(normals);
            mesh.SetTriangles(indices, 0);
            mesh.RecalculateBounds();
            return mesh;
        }

        void ReleaseSnapshots()
        {
            foreach (var mesh in snapshots) UnityEngine.Object.Destroy(mesh);
            snapshots.Clear();
        }

        public void Dispose()
        {
            if (root != null) UnityEngine.Object.Destroy(root);
            root = null;
            usingGameModel = false;
            ReleaseSnapshots();
            if (fallbackMaterial != null) UnityEngine.Object.Destroy(fallbackMaterial);
            fallbackMaterial = null;
            if (avatarTexture != null) UnityEngine.Object.Destroy(avatarTexture);
            avatarTexture = null;
            gaitBones = null;
            rigidLimbs = null;
            orbSpin = null;
            orbBody = null;
            hasPreviousPosition = false;
        }
    }
}
