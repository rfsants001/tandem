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

        public void Show(Pose pose, Transform source, byte activeEmote = 0)
        {
            if (!pose.Available)
            {
                if (root != null && root.activeSelf) root.SetActive(false);
                return;
            }
            bool useModel = activeEmote == 0 && pose.UsesGameModel && source != null;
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
                        ReleaseSnapshots();
                    }
                    BuildFallback(root.transform, current);
                }
            }
            var position = new Vector3(pose.X, pose.Y, pose.Z);
            var rotation = Quaternion.Euler(0f, pose.Yaw, 0f);
            root.transform.SetPositionAndRotation(position, rotation);
            emote = activeEmote;
            if (layers.Count > 0) AnimateGait(position, Time.unscaledDeltaTime);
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
            foreach (var layer in layers) layer.Animate(emote > 0 ? 5 + emote : state, delta, horizontalSpeed);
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
            foreach (var material in materials) UnityEngine.Object.Destroy(material);
            materials.Clear();
            foreach (var layer in layers) layer.Dispose();
            layers.Clear();
            horizontalSpeed = verticalSpeed = landingTime = 0f;
            airborne = hasPreviousPosition = false;
        }
    }
}
