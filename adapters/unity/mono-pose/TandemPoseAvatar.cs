using System;
using System.Collections.Generic;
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
        ushort outfit;
        readonly List<Material> materials = new List<Material>();
        readonly List<KayKitAvatar> layers = new List<KayKitAvatar>();
        static readonly int[] tints = { 0xffffff, 0x81ffdd, 0xffac8c, 0xc2acff, 0xff99cf, 0xffda82 };
        Vector3 previousPosition;
        float verticalSpeed, horizontalSpeed, landingTime;
        bool airborne, hasPreviousPosition;
        byte emote;
        // Only transforms, shared meshes and materials are reused. Do not clone game behaviours.
        readonly Transform[] limbs = new Transform[8];
        readonly Quaternion[] rest = new Quaternion[8];
        float stride;
        static readonly string[][] roles = {
            new [] { "leftupleg", "leftupperleg", "thighl" }, new [] { "rightupleg", "rightupperleg", "thighr" },
            new [] { "leftleg", "leftlowerleg", "calfl" }, new [] { "rightleg", "rightlowerleg", "calfr" },
            new [] { "leftarm", "leftupperarm", "upperarml" }, new [] { "rightarm", "rightupperarm", "upperarmr" },
            new [] { "leftforearm", "leftlowerarm", "lowerarml" }, new [] { "rightforearm", "rightlowerarm", "lowerarmr" },
        };

        static Transform[] Rig(List<Renderer> renderers, Transform source)
        {
            var joints = new Transform[8];
            foreach (var renderer in renderers)
            {
                var skin = renderer as SkinnedMeshRenderer;
                if (skin == null || skin.bones.Length > 256 || skin.bones.Length == 0) return null;
                foreach (var bone in skin.bones)
                {
                    if (bone == null || !bone.IsChildOf(source)) return null;
                    string name = bone.name.ToLowerInvariant().Replace("mixamorig:", "").Replace("_", "").Replace(".", "").Replace(" ", "");
                    for (int i = 0; i < roles.Length; i++)
                    {
                        if (Array.IndexOf(roles[i], name) < 0) continue;
                        if (joints[i] != null && joints[i] != bone) return null;
                        joints[i] = bone;
                    }
                }
            }
            for (int i = 0; i < joints.Length; i++)
            {
                if (joints[i] == null) return null;
                if ((i & 2) != 0 && (!joints[i].IsChildOf(joints[i-2]) ||
                    (joints[i].position - joints[i-2].position).sqrMagnitude < .0001f)) return null;
            }
            return joints;
        }

        public static bool CanReuse(Transform player)
        {
            return player != null && Rig(Visuals(player), player) != null;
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

        public void Show(Pose pose, Transform source, byte activeEmote = 0)
        {
            if (!pose.Available)
            {
                if (root != null && root.activeSelf) root.SetActive(false);
                return;
            }
            bool useModel = pose.UsesGameModel && source != null;
            if (root == null || scene != pose.Scene || current != pose.Avatar || outfit != pose.Outfit || visualSource != (useModel ? source : null))
            {
                Dispose();
                root = new GameObject("Tandem Remote Avatar");
                scene = pose.Scene;
                current = pose.Avatar;
                outfit = pose.Outfit;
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
                        Array.Clear(limbs, 0, limbs.Length);
                    }
                    BuildFallback(root.transform, current);
                }
            }
            var position = new Vector3(pose.X, pose.Y, pose.Z);
            var rotation = Quaternion.Euler(0f, pose.Yaw, 0f);
            root.transform.SetPositionAndRotation(position, rotation);
            emote = activeEmote;
            if (usingGameModel || layers.Count > 0) AnimateGait(position, Time.unscaledDeltaTime);
            if (!root.activeSelf) root.SetActive(true);
        }

        static Transform CopyJoint(Transform original, Dictionary<Transform,Transform> copies, int depth)
        {
            Transform result;
            if (original == null || depth > 48 || copies.Count > 384) throw new InvalidOperationException();
            if (copies.TryGetValue(original, out result)) return result;
            var parent = CopyJoint(original.parent, copies, depth + 1);
            result = new GameObject("Joint").transform;
            result.SetParent(parent, false);
            result.localPosition = original.localPosition;
            result.localRotation = original.localRotation;
            result.localScale = original.localScale;
            copies.Add(original, result);
            return result;
        }

        bool BuildVisual(Transform target, Transform source)
        {
            var renderers = Visuals(source);
            var rig = Rig(renderers, source);
            if (rig == null) return false;
            var copies = new Dictionary<Transform,Transform>();
            var pivot = new GameObject("Rig").transform;
            pivot.SetParent(target, false);
            pivot.localScale = source.lossyScale;
            copies.Add(source, pivot);
            foreach (SkinnedMeshRenderer original in renderers)
            {
                var part = CopyJoint(original.transform, copies, 0);
                var skin = part.gameObject.AddComponent<SkinnedMeshRenderer>();
                skin.sharedMesh = original.sharedMesh;
                skin.sharedMaterials = original.sharedMaterials;
                var bones = original.bones;
                for (int i = 0; i < bones.Length; i++) bones[i] = CopyJoint(bones[i], copies, 0);
                skin.bones = bones;
                skin.rootBone = original.rootBone != null ? CopyJoint(original.rootBone, copies, 0) : pivot;
                skin.localBounds = original.localBounds;
                skin.updateWhenOffscreen = true;
            }
            for (int i = 0; i < limbs.Length; i++) limbs[i] = copies[rig[i]];
            for (int i = 0; i < limbs.Length; i++)
            {
                if ((i & 2) == 0)
                {
                    Vector3 direction = limbs[i+2].position - limbs[i].position;
                    Vector3 neutral = Vector3.down + Vector3.right * ((i < 4 ? .04f : .18f) * (i % 2 == 0 ? -1 : 1));
                    limbs[i].rotation = Quaternion.FromToRotation(direction, neutral) * limbs[i].rotation;
                }
                rest[i] = limbs[i].localRotation;
            }
            return true;
        }

        void AnimateRig(float delta)
        {
            float speed = Mathf.Clamp01(horizontalSpeed / 3.7f);
            stride = (stride + delta * Mathf.Lerp(4f, 12f, speed)) % (2 * Mathf.PI);
            float swing = Mathf.Sin(stride);
            for (int i = 0; i < limbs.Length; i++)
            {
                var joint = limbs[i];
                float side = i % 2 == 0 ? -1f : 1f;
                float bend = side * swing * speed;
                float pitch = i < 2 ? 34f * bend : i < 4 ? 42f * Mathf.Max(0f, -bend)
                    : i < 6 ? -30f * bend : -20f * speed;
                float roll = 0;
                if (airborne) pitch = i < 2 ? -22 : i < 4 ? 40 : -18;
                if (i >= 4 && (emote == 2 || (emote == 1 && side > 0)))
                {
                    roll = side * (i < 6 ? 128f : 22f + 22f * Mathf.Sin(Time.unscaledTime * 10f));
                    pitch = -10;
                }
                var parent = joint.parent.rotation;
                var facing = root.transform.rotation;
                var desired = Quaternion.Inverse(parent) * facing * Quaternion.Euler(pitch, 0, roll)
                    * Quaternion.Inverse(facing) * parent * rest[i];
                joint.localRotation = Quaternion.Slerp(joint.localRotation, desired, 1 - Mathf.Exp(-22f * delta));
            }
        }

        void BuildFallback(Transform root, AvatarKind kind)
        {
            var shader = Shader.Find("Universal Render Pipeline/Lit");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Standard");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Unlit/Texture");
            if (shader == null || !shader.isSupported) shader = Shader.Find("Unlit/Color");
            // A custom outfit is four two-bit mesh selectors and a bounded palette index.
            int code = outfit - 1;
            for (int model = 0; model < 4; model++)
            {
                int selected = 0;
                if (outfit == 0) selected = model == (int)kind ? 15 : 0;
                else for (int part = 0; part < 4; part++)
                    if (((code >> (2 * part)) & 3) == model) selected |= 1 << part;
                if (selected == 0) continue;
                Material material = null;
                if (shader != null && shader.isSupported)
                {
                    material = new Material(shader);
                    materials.Add(material);
                    int rgb = tints[outfit == 0 ? 0 : code >> 8];
                    var color = new Color32((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb, 255);
                    if (material.HasProperty("_BaseColor")) material.SetColor("_BaseColor", color);
                    else if (material.HasProperty("_Color")) material.SetColor("_Color", color);
                }
                layers.Add(new KayKitAvatar(root, material, (AvatarKind)model, selected));
            }
        }

        void AnimateGait(Vector3 position, float delta)
        {
            var movement = hasPreviousPosition ? position - previousPosition : Vector3.zero;
            previousPosition = position;
            hasPreviousPosition = true;
            if (movement.sqrMagnitude > 1f || delta <= 0f)
            {
                horizontalSpeed = verticalSpeed = landingTime = 0;
                airborne = false;
                movement = Vector3.zero;
            }
            delta = Mathf.Clamp(delta, 0f, .05f);
            float elevation = movement.y;
            movement.y = 0f;
            if (delta > 0f)
            {
                float blend = 1f - Mathf.Exp(-delta * 14f);
                horizontalSpeed = Mathf.Lerp(horizontalSpeed, movement.magnitude / delta, blend);
                verticalSpeed = Mathf.Lerp(verticalSpeed, elevation / delta, blend);
            }
            bool wasAirborne = airborne;
            if (wasAirborne || Mathf.Abs(verticalSpeed) > .95f)
            {
                RaycastHit hit;
                bool grounded = Physics.Raycast(position + Vector3.up * .18f, Vector3.down, out hit, .31f,
                    Physics.DefaultRaycastLayers, QueryTriggerInteraction.Ignore) && hit.normal.y >= .55f;
                airborne = !grounded;
            }
            if (wasAirborne && !airborne) landingTime = .20f;
            else landingTime = Mathf.Max(0f, landingTime - delta);
            int state = airborne ? (verticalSpeed > .1f ? 3 : 4) : landingTime > 0f ? 5
                : horizontalSpeed > 2.4f ? 2 : horizontalSpeed > .17f ? 1 : 0;
            if (usingGameModel) AnimateRig(delta);
            foreach (var layer in layers) layer.Animate(emote > 0 ? 5 + emote : state, delta, horizontalSpeed);
        }

        public void Dispose()
        {
            if (root != null) UnityEngine.Object.Destroy(root);
            root = null;
            usingGameModel = false;
            stride = 0;
            Array.Clear(limbs, 0, limbs.Length);
            foreach (var material in materials) UnityEngine.Object.Destroy(material);
            materials.Clear();
            foreach (var layer in layers) layer.Dispose();
            layers.Clear();
            horizontalSpeed = verticalSpeed = landingTime = 0f;
            airborne = hasPreviousPosition = false;
        }
    }
}
