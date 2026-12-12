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
                root.transform.SetPositionAndRotation(new Vector3(pose.X, pose.Y, pose.Z), Quaternion.Euler(0f, pose.Yaw, 0f));
            }
            var target = new Vector3(pose.X, pose.Y, pose.Z);
            if (!root.activeSelf || (root.transform.position - target).sqrMagnitude > 16f)
                root.transform.position = target;
            else root.transform.position = Vector3.Lerp(root.transform.position, target, Time.unscaledDeltaTime * 13f);
            root.transform.rotation = Quaternion.Slerp(root.transform.rotation, Quaternion.Euler(0, pose.Yaw, 0), Time.unscaledDeltaTime * 13f);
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
            if (shader == null || !shader.isSupported) shader = Shader.Find("Unlit/Color");
            if (shader != null && shader.isSupported) fallbackMaterial = new Material(shader);
            if (kind == AvatarKind.Orb)
            {
                Part(root, PrimitiveType.Sphere, 0f, .95f, 0f, new Vector3(.62f, .62f, .62f), new Color(.74f, .42f, .96f));
                Part(root, PrimitiveType.Cube, 0f, .96f, .29f, new Vector3(.28f, .12f, .08f), Color.white);
                return;
            }
            bool robot = kind == AvatarKind.Robot;
            var color = robot ? new Color(.52f, .66f, .92f) : Recipe.Amber ? new Color(.86f, .54f, .19f) : new Color(.15f, .76f, .59f);
            var dark = new Color(.19f, .23f, .31f);
            Part(root, PrimitiveType.Cube, -.16f, .32f, 0f, new Vector3(.24f, .60f, .27f), dark);
            Part(root, PrimitiveType.Cube, .16f, .32f, 0f, new Vector3(.24f, .60f, .27f), dark);
            Part(root, robot ? PrimitiveType.Cube : PrimitiveType.Capsule, 0f, .96f, 0f, new Vector3(.57f, robot ? .66f : .38f, .35f), color);
            Part(root, robot ? PrimitiveType.Cube : PrimitiveType.Sphere, 0f, 1.48f, 0f, new Vector3(.42f, .37f, .39f), color);
            Part(root, PrimitiveType.Cube, 0f, 1.50f, .20f, new Vector3(.29f, .09f, .05f), robot ? new Color(.35f, 1f, .96f) : dark);
        }

        void Part(Transform root, PrimitiveType shape, float x, float y, float z, Vector3 scale, Color color)
        {
            var part = GameObject.CreatePrimitive(shape);
            var collider = part.GetComponent<Collider>();
            if (collider != null) { collider.enabled = false; UnityEngine.Object.Destroy(collider); }
            part.transform.SetParent(root, false);
            part.transform.localPosition = new Vector3(x, y, z);
            part.transform.localScale = scale;
            var material = new MaterialPropertyBlock();
            material.SetColor("_Color", color);
            material.SetColor("_BaseColor", color);
            var renderer = part.GetComponent<Renderer>();
            if (fallbackMaterial != null) renderer.sharedMaterial = fallbackMaterial;
            renderer.SetPropertyBlock(material);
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
        }
    }
}
