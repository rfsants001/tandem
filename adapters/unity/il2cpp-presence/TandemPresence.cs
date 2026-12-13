using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using BepInEx;
using BepInEx.Logging;
using BepInEx.Unity.IL2CPP;
using Tandem.MonoAdapter;
using UnityEngine;
using UnityEngine.SceneManagement;
using Pose = Tandem.MonoAdapter.Pose;

namespace Tandem.Il2CppAdapter
{
    [BepInPlugin("org.tandem.il2cpp.presence", "Tandem IL2CPP Presence", "0.1.0")]
    public sealed class PresencePlugin : BasePlugin
    {
        public override void Load()
        {
            foreach (string argument in Environment.GetCommandLineArgs())
            {
                const string hostFlag = "--tandem-pose-host=";
                const string guestFlag = "--tandem-pose-join=";
                bool host = argument.StartsWith(hostFlag, StringComparison.Ordinal);
                if (!host && !argument.StartsWith(guestFlag, StringComparison.Ordinal)) continue;
                if (!IPEndPoint.TryParse(argument.Substring(host ? hostFlag.Length : guestFlag.Length), out var endpoint)
                    || !PoseLink.PrivateAddress(endpoint.Address) || endpoint.Port != 27887)
                {
                    Log.LogError("Tandem IL2CPP: invalid private endpoint.");
                    return;
                }
                var root = Path.GetDirectoryName(Application.dataPath);
                for (int i = 0; i < BuildPin.Files.Length; i++)
                {
                    using var stream = File.OpenRead(Path.Combine(root, BuildPin.Files[i]));
                    using var hash = SHA256.Create();
                    if (!Convert.ToHexString(hash.ComputeHash(stream)).Equals(BuildPin.Hashes[i], StringComparison.Ordinal))
                    {
                        Log.LogError("Tandem IL2CPP: game build changed.");
                        return;
                    }
                }
                AddComponent<PresenceBehaviour>().Begin(endpoint, host, Log);
                return;
            }
        }
    }

    public sealed class PresenceBehaviour : MonoBehaviour
    {
        PoseLink link;
        GameObject marker;
        ManualLogSource log;
        float nextReport, nextCamera;
        Camera camera;
        Scene cachedScene;
        string scenePath;
        ulong sceneId;

        public PresenceBehaviour(IntPtr pointer) : base(pointer) { }

        internal void Begin(IPEndPoint endpoint, bool host, ManualLogSource logger)
        {
            log = logger;
            link = new PoseLink(endpoint, BuildPin.Digest, host, 15);
            link.Start();
            log.LogInfo("Tandem IL2CPP Presence loaded");
        }

        void Update()
        {
            if (link == null) return;
            var scene = SceneManager.GetActiveScene();
            if (!scene.Equals(cachedScene) || scenePath == null)
            {
                cachedScene = scene;
                scenePath = scene.path;
                sceneId = 14695981039346656037UL;
                foreach (char character in scenePath ?? "") sceneId = (sceneId ^ character) * 1099511628211UL;
                camera = null;
                nextCamera = 0;
            }
            if (camera == null && Time.unscaledTime >= nextCamera)
            {
                camera = Camera.main;
                nextCamera = Time.unscaledTime + .5f;
            }
            var local = new Pose();
            if (camera != null && scene.isLoaded && !string.IsNullOrEmpty(scenePath))
            {
                var origin = camera.transform.position;
                var yaw = camera.transform.eulerAngles.y;
                if (Pose.Valid(origin.x) && Pose.Valid(origin.y) && Pose.Valid(origin.z) && Pose.Valid(yaw))
                    local = new Pose { Available = true, X = origin.x, Y = origin.y, Z = origin.z, Yaw = yaw, Scene = sceneId };
            }
            link.Publish(local);
            var peer = link.Read(out var connected, out _, out var match, out var sent, out var received);
            if (peer.Available)
            {
                if (marker == null)
                {
                    marker = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                    marker.name = "Tandem Remote Presence";
                    Destroy(marker.GetComponent<Collider>());
                    marker.transform.localScale = Vector3.one * .24f;
                }
                marker.transform.position = new Vector3(peer.X, peer.Y - .35f, peer.Z);
                if (!marker.activeSelf) marker.SetActive(true);
            }
            else if (marker != null && marker.activeSelf) marker.SetActive(false);
            if (Time.unscaledTime >= nextReport)
            {
                nextReport = Time.unscaledTime + 2f;
                log.LogInfo($"Tandem presence connected={connected} scene={match} sent={sent} received={received}");
            }
        }

        void OnDestroy()
        {
            link?.Dispose();
            link = null;
            if (marker != null) Destroy(marker);
        }
    }
}
