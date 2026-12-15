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
        Material fallbackMaterial;
        KayKitAvatar fallback;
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
            emote = activeEmote;
            if (fallback != null) AnimateGait(position, Time.unscaledDeltaTime);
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
            fallback = new KayKitAvatar(root, fallbackMaterial, kind);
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
            fallback.Animate(emote > 0 ? 5 + emote : state, delta, horizontalSpeed);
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
            if (fallback != null) fallback.Dispose();
            fallback = null;
            horizontalSpeed = verticalSpeed = landingTime = 0f;
            airborne = hasPreviousPosition = false;
        }
    }
}
