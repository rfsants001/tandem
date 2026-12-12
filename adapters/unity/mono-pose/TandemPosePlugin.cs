using System;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using BepInEx;
using BepInEx.Configuration;
using Tandem.Hud;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Tandem.MonoAdapter
{
    [BepInPlugin("org.tandem.pose", "Tandem Pose", "1.3.0")]
    public sealed class TandemPose : BaseUnityPlugin
    {
        PoseLink link;
        readonly PoseAvatar avatar = new PoseAvatar();
        Transform player;
        bool reusable;
        bool playerTagAvailable = true;
        AvatarKind fallback;
        bool forceAvatar;
        SceneState sceneMatch;
        Scene activeScene;
        bool sceneKnown;
        ulong sceneId;
        float nextModelSearch;
        bool host;
        bool online;
        MuseumBooks books;
        float nextLog;
        ConfigEntry<HudCorner> corner;
        ConfigEntry<HudPalette> palette;
        ConfigEntry<HudSize> size;
        ConfigEntry<HudLanguage> language;

        void Awake()
        {
            var args = Environment.GetCommandLineArgs();
            foreach (var argument in args)
            {
                if (argument == "--tandem-avatar=robot") fallback = AvatarKind.Robot;
                if (argument == "--tandem-avatar=orb") fallback = AvatarKind.Orb;
                if (argument == "--tandem-avatar=archaeologist") fallback = AvatarKind.Archaeologist;
                if (argument == "--tandem-avatar-mode=forced") forceAvatar = true;
            }
            foreach (var argument in args)
            {
                const string hostFlag = "--tandem-pose-host=";
                const string joinFlag = "--tandem-pose-join=";
                host = argument.StartsWith(hostFlag, StringComparison.Ordinal);
                if (!host && !argument.StartsWith(joinFlag, StringComparison.Ordinal)) continue;
                var address = argument.Substring(host ? hostFlag.Length : joinFlag.Length).Split(':');
                IPAddress ip;
                int port;
                if (address.Length != 2 || !IPAddress.TryParse(address[0], out ip) || !PoseLink.PrivateAddress(ip)
                    || !int.TryParse(address[1], out port) || port != 27887) break;
                bool museum = IsSupportedMuseumBuild();
                if (museum)
                {
                    if (!PrepareMuseum()) return;
                }
                link = new PoseLink(new IPEndPoint(ip, port), Recipe.Build, host, Recipe.Hz, museum);
                corner = Config.Bind("Interface", "SessionBadgeCorner", HudCorner.BottomRight);
                palette = Config.Bind("Interface", "SessionBadgePalette", HudPalette.Neon);
                size = Config.Bind("Interface", "SessionBadgeSize", HudSize.Normal);
                language = Config.Bind("Interface", "SessionBadgeLanguage", HudLanguage.Portuguese);
                link.Start();
                Logger.LogInfo("Tandem Pose loaded");
                break;
            }
        }

        static bool IsSupportedMuseumBuild()
        {
            return BitConverter.ToString(Recipe.Build).Replace("-", "").ToLowerInvariant()
                == "7549c3d6b806b5e0ab4411b4ffaa6023d9f0aafe2fb700e115f27a6d027d1130";
        }

        bool PrepareMuseum()
        {
            try
            {
                string managed = Path.Combine(Application.dataPath, "Managed");
                CheckAssembly(Path.Combine(managed, "DinoMuseum.dll"),
                    "8A3959ACF4EA44F934B8D095471158539108350B5A75F4C2B81F14C85D617F6E");
                CheckAssembly(Path.Combine(managed, "IndieSouls.Runtime.dll"),
                    "A3188EA4830D1FFC37606BF14030BB38B0B1642DE2E01ECBA0C7672F0E045D76");
                books = new MuseumBooks(host);
                if (host) return true;
                var savePaths = Type.GetType("IndieSouls.Save.SavePaths, IndieSouls.Runtime", true);
                var original = (string)savePaths.GetProperty("Root", BindingFlags.Public | BindingFlags.Static)
                    .GetValue(null, null);
                var guestSaveRoot = Path.Combine(Path.GetTempPath(), "TandemGuest-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(guestSaveRoot);
                long budget = 128L * 1024 * 1024;
                int entries = 4096;
                foreach (var folder in new[] { "Saves", "Photos", "Config" })
                    CopyProfile(Path.Combine(original, folder), Path.Combine(guestSaveRoot, folder), 0, ref budget, ref entries);
                savePaths.GetMethod("OverrideRootForTests", new[] { typeof(string) })
                    .Invoke(null, new object[] { guestSaveRoot });
                var redirected = (string)savePaths.GetProperty("Root").GetValue(null, null);
                if (!string.Equals(redirected, guestSaveRoot, StringComparison.Ordinal))
                    throw new InvalidOperationException("Guest save root was not redirected.");
                Logger.LogInfo("Tandem guest save isolated");
                return true;
            }
            catch (Exception error)
            {
                Logger.LogError("Tandem museum setup failed: " + error.GetType().Name);
                // Keep any redirected path valid until the process has exited.
                Application.Quit(1);
                return false;
            }
        }

        static void CheckAssembly(string path, string expected)
        {
            using (var hash = SHA256.Create())
            using (var stream = File.OpenRead(path))
                if (BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "") != expected)
                    throw new InvalidDataException("Unexpected museum save implementation.");
        }

        static void CopyProfile(string from, string to, int depth, ref long budget, ref int entries)
        {
            if (!Directory.Exists(from)) return;
            if (depth > 8 || (File.GetAttributes(from) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Unexpected folder in guest save profile.");
            Directory.CreateDirectory(to);
            foreach (string path in Directory.EnumerateFileSystemEntries(from))
            {
                var attributes = File.GetAttributes(path);
                if (--entries < 0 || (attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Unexpected entry in guest save profile.");
                var name = Path.GetFileName(path);
                if (name.Equals("steam_autocloud.vdf", StringComparison.OrdinalIgnoreCase)) continue;
                var destination = Path.Combine(to, name);
                if ((attributes & FileAttributes.Directory) != 0)
                    CopyProfile(path, destination, depth + 1, ref budget, ref entries);
                else
                {
                    using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        budget -= input.Length;
                        if (budget < 0) throw new IOException("Guest save profile exceeds the copy budget.");
                        using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write))
                            input.CopyTo(output);
                    }
                }
            }
        }

        void Update()
        {
            if (link == null) return;
            var scene = SceneManager.GetActiveScene();
            if (!sceneKnown || !scene.Equals(activeScene))
            {
                activeScene = scene;
                sceneKnown = true;
                sceneId = SceneId(scene);
                player = null;
                reusable = false;
                nextModelSearch = 0;
                avatar.Dispose();
                if (books != null) books.Reset();
            }
            var camera = Camera.main;
            if (Time.realtimeSinceStartup >= nextModelSearch)
            {
                nextModelSearch = Time.realtimeSinceStartup + 1f;
                if (player == null && playerTagAvailable)
                {
                    try
                    {
                        var found = GameObject.FindWithTag("Player");
                        if (found != null) player = found.transform;
                    }
                    catch (UnityException) { playerTagAvailable = false; }
                }
                if (player == null && camera != null)
                {
                    var controller = camera.GetComponentInParent<CharacterController>();
                    if (controller != null) player = controller.transform;
                }
                reusable = player != null && PoseAvatar.CanReuse(player);
            }
            var modelAvailable = player != null && reusable;
            var actor = player != null && (Recipe.PlayerTag || modelAvailable) ? player : null;
            var local = default(Pose);
            if (sceneId != 0 && (actor != null || camera != null))
            {
                var point = actor != null ? actor : camera.transform;
                var p = point.position - (actor != null ? Vector3.zero : Vector3.up * 1.55f);
                float yaw = point.eulerAngles.y;
                if (Pose.Valid(p.x) && Pose.Valid(p.y) && Pose.Valid(p.z) && Pose.Valid(yaw))
                    local = new Pose { Available = true, X = p.x, Y = p.y, Z = p.z, Yaw = yaw, Scene = sceneId,
                        Avatar = fallback, UsesGameModel = modelAvailable && !forceAvatar };
            }
            if (books != null && local.Available)
            {
                try { books.Update(ref local, link.ReadMuseum(), scene); }
                catch (Exception error)
                {
                    Logger.LogError("Tandem museum interaction failed: " + error.GetType().Name);
                    books.Stop();
                }
            }
            link.Publish(local);
            bool movement;
            int sent, received;
            var remote = link.Read(out online, out movement, out sceneMatch, out sent, out received);
            avatar.Show(remote, modelAvailable ? player : null);
            if (Time.realtimeSinceStartup < nextLog) return;
            nextLog = Time.realtimeSinceStartup + 2f;
            Logger.LogInfo("[STATE] role=" + (host ? "Host" : "Client") + " transport=Direct players=" + (online ? "2" : "1")
                + " peers=" + (online ? "Anfitriao#0,Convidado#1" : host ? "Anfitriao#0" : "")
                + " sent=" + sent + " recv=" + received + " | proof: movementRx=" + (movement ? "1" : "0")
                + " scene=" + (sceneMatch == SceneState.Same ? "same" : sceneMatch == SceneState.Different ? "different" : "unknown"));
        }

        static ulong SceneId(Scene scene)
        {
            if (!scene.IsValid() || !scene.isLoaded) return 0;
            var path = scene.path;
            if (string.IsNullOrEmpty(path) && scene.buildIndex >= 0) path = scene.buildIndex + ":" + scene.name;
            if (string.IsNullOrEmpty(path)) return 0;
            ulong key = 14695981039346656037UL;
            foreach (char character in path) key = unchecked((key ^ character) * 1099511628211UL);
            return key == 0 ? 1UL : key;
        }

        void OnGUI()
        {
            if (link == null || Event.current.type != EventType.Repaint) return;
            DrawStatus();
        }

        void DrawStatus()
        {
            var phase = online ? SessionPhase.Connected : host ? SessionPhase.Hosting : SessionPhase.Connecting;
            var content = SessionHud.Present(phase, online ? 2 : 1, null, language.Value);
            float scale = Mathf.Max(.75f, Screen.height / 1080f) * SessionHud.SizeScale(size.Value);
            var safe = Screen.safeArea;
            var insets = new HudInsets(safe.xMin / scale, (Screen.height - safe.yMax) / scale,
                (Screen.width - safe.xMax) / scale, safe.yMin / scale);
            var placement = SessionHud.Place(corner.Value, Screen.width / scale, Screen.height / scale,
                SessionHud.BadgeWidth, SessionHud.BadgeHeight, insets);
            if (!content.HasValue || !placement.HasValue) return;
            var status = content.Value;
            var bounds = placement.Value;
            var colors = SessionHud.Colors(palette.Value);
            var savedMatrix = GUI.matrix;
            var savedColor = GUI.contentColor;
            var savedBackground = GUI.backgroundColor;
            try
            {
                GUI.matrix = Matrix4x4.Scale(new Vector3(scale, scale, 1f));
                GUI.backgroundColor = Rgb(colors.Background);
                GUI.Box(new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height), "");
                GUI.contentColor = Rgb(status.Tone == HudTone.Waiting ? colors.Waiting : colors.Connected);
                GUI.Label(new Rect(bounds.X + 10, bounds.Y + 4, bounds.Width - 20, 22), status.Title);
                GUI.contentColor = Color.white;
                string detail = sceneMatch == SceneState.Different
                    ? (language.Value == HudLanguage.English ? "Player in another scene" : "Jogador em outra cena")
                    : status.Detail;
                GUI.Label(new Rect(bounds.X + 10, bounds.Y + 24, bounds.Width - 20, 22), detail);
            }
            finally { GUI.matrix = savedMatrix; GUI.contentColor = savedColor; GUI.backgroundColor = savedBackground; }
        }

        static Color Rgb(uint value) => new Color(((value >> 16) & 255) / 255f, ((value >> 8) & 255) / 255f, (value & 255) / 255f);

        void OnDestroy()
        {
            if (link != null) link.Dispose();
            if (books != null) books.Dispose();
            avatar.Dispose();
        }
    }

    // This binding is selected only for the fingerprint checked in PrepareMuseum.
    internal sealed class MuseumBooks
    {
        static MuseumBooks guest;
        readonly bool host;
        readonly Type standType, itemType;
        readonly MethodInfo canPlace, beginPlace, restore, placeHeld;
        readonly PropertyInfo speciesIndex, hasBook, held, isHeld, interactable;
        readonly object harmony;
        readonly MethodInfo unpatch;
        readonly Component[] stands = new Component[9];
        Component pendingHand;
        byte request;
        float until, discoverAt, retryAt;
        bool applying, disabled;

        public MuseumBooks(bool host)
        {
            this.host = host;
            standType = Type.GetType("DinoMuseum.Books.BookStand, DinoMuseum", true);
            itemType = Type.GetType("DinoMuseum.Photo.HandItem, DinoMuseum", true);
            var handType = Type.GetType("DinoMuseum.Photo.PlayerHand, DinoMuseum", true);
            canPlace = Required(standType.GetMethod("CanPlace", new[] { itemType }));
            beginPlace = Required(standType.GetMethod("BeginPlace", new[] { itemType }));
            restore = Required(standType.GetMethod("RestoreSilently", new[] { itemType }));
            speciesIndex = Required(standType.GetProperty("SpeciesIndex"));
            hasBook = Required(standType.GetProperty("HasBook"));
            isHeld = Required(itemType.GetProperty("IsHeld"));
            interactable = Required(itemType.GetProperty("Interactable"));
            held = Required(handType.GetProperty("Held"));
            placeHeld = Required(handType.GetMethod("PlaceHeldBook", BindingFlags.NonPublic | BindingFlags.Instance));
            if (host) return;
            var harmonyType = Type.GetType("HarmonyLib.Harmony, 0Harmony", true);
            var methodType = Type.GetType("HarmonyLib.HarmonyMethod, 0Harmony", true);
            harmony = Activator.CreateInstance(harmonyType, "org.tandem.pose.museum");
            var patch = Required(harmonyType.GetMethod("Patch",
                new[] { typeof(MethodBase), methodType, methodType, methodType, methodType, methodType }));
            unpatch = Required(harmonyType.GetMethod("UnpatchAll", new[] { typeof(string) }));
            var prefix = Activator.CreateInstance(methodType, typeof(MuseumBooks).GetMethod("RequestPlace",
                BindingFlags.NonPublic | BindingFlags.Static));
            patch.Invoke(harmony, new[] { placeHeld, prefix, null, null, null, null });
            guest = this;
        }

        static T Required<T>(T member) where T : class
        {
            return member ?? throw new MissingMemberException("Unexpected museum interaction implementation.");
        }

        static bool RequestPlace(Component __instance, Component __0, ref bool __result)
        {
            var client = guest;
            if (client == null || client.applying) return true;
            int index = (int)client.speciesIndex.GetValue(__0, null);
            if (!client.disabled && index >= 1 && index <= client.stands.Length
                && client.stands[index - 1] == __0
                && (bool)client.canPlace.Invoke(__0, new[] { client.held.GetValue(__instance, null) }))
            {
                client.request = (byte)index;
                client.pendingHand = __instance;
                client.until = Time.unscaledTime + 3f;
            }
            __result = false;
            return false;
        }

        public void Reset()
        {
            Array.Clear(stands, 0, stands.Length);
            discoverAt = 0;
            retryAt = 0;
            request = 0;
            pendingHand = null;
        }

        public void Stop()
        {
            Reset();
            disabled = true;
            // Keep the guard active after a client error so placement cannot diverge locally.
        }

        public void Dispose()
        {
            if (guest == this)
            {
                guest = null;
                unpatch.Invoke(harmony, new object[] { "org.tandem.pose.museum" });
            }
        }

        public void Update(ref Pose local, Pose peer, Scene scene)
        {
            if (disabled) return;
            bool refresh = Time.unscaledTime >= discoverAt;
            if (refresh)
            {
                discoverAt = Time.unscaledTime + 1f;
                Array.Clear(stands, 0, stands.Length);
                ushort duplicate = 0;
                foreach (var candidate in UnityEngine.Object.FindObjectsOfType(standType))
                {
                    var stand = candidate as Component;
                    if (stand == null || stand.gameObject.scene != scene) continue;
                    int index = (int)speciesIndex.GetValue(stand, null) - 1;
                    if (index < 0 || index >= stands.Length || (duplicate & (1 << index)) != 0) continue;
                    if (stands[index] != null) { stands[index] = null; duplicate |= (ushort)(1 << index); }
                    else stands[index] = stand;
                }
            }
            if (host)
            {
                if (peer.Available && peer.BookRequest > 0 && Time.unscaledTime >= retryAt)
                {
                    retryAt = Time.unscaledTime + .25f;
                    var target = stands[peer.BookRequest - 1];
                    var position = new Vector3(peer.X, peer.Y, peer.Z);
                    if (target != null && (target.transform.position - position).sqrMagnitude <= 16f)
                        ApplyMissing(target, scene, beginPlace);
                }
                for (int i = 0; i < stands.Length; i++)
                    if (stands[i] != null && (bool)hasBook.GetValue(stands[i], null)) local.Books |= (ushort)(1 << i);
                return;
            }
            if (!peer.Available || Time.unscaledTime >= until) { request = 0; pendingHand = null; }
            if (peer.Available)
                for (int i = 0; i < stands.Length; i++)
                {
                    var stand = stands[i];
                    if (stand == null || (peer.Books & (1 << i)) == 0 || (bool)hasBook.GetValue(stand, null)) continue;
                    if (request == i + 1 && pendingHand != null)
                    {
                        object book = held.GetValue(pendingHand, null);
                        if ((bool)canPlace.Invoke(stand, new[] { book }))
                        {
                            applying = true;
                            try { placeHeld.Invoke(pendingHand, new object[] { stand }); }
                            finally { applying = false; }
                            request = 0;
                            pendingHand = null;
                            continue;
                        }
                    }
                    if (refresh) ApplyMissing(stand, scene, restore);
                }
            local.BookRequest = request;
        }

        void ApplyMissing(Component stand, Scene scene, MethodInfo apply)
        {
            if ((bool)hasBook.GetValue(stand, null)) return;
            Component match = null;
            foreach (var item in UnityEngine.Object.FindObjectsOfType(itemType))
            {
                var candidate = item as Component;
                if (candidate == null || candidate.gameObject.scene != scene || (bool)isHeld.GetValue(candidate, null)
                    || !(bool)interactable.GetValue(candidate, null) || !(bool)canPlace.Invoke(stand, new object[] { candidate }))
                    continue;
                if (match != null) return;
                match = candidate;
            }
            if (match != null) apply.Invoke(stand, new object[] { match });
        }
    }
}
