using System;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Tandem.MonoAdapter
{
    internal sealed class DinoBonesWorld
    {
        public static SessionWorld Open(bool host, Action<string> report)
        {
            string managed = Path.Combine(Application.dataPath, "Managed");
            CheckAssembly(Path.Combine(managed, "DinoMuseum.dll"),
                "8A3959ACF4EA44F934B8D095471158539108350B5A75F4C2B81F14C85D617F6E");
            CheckAssembly(Path.Combine(managed, "IndieSouls.Runtime.dll"),
                "A3188EA4830D1FFC37606BF14030BB38B0B1642DE2E01ECBA0C7672F0E045D76");
            var args = Environment.GetCommandLineArgs();
            bool trial = host && Array.IndexOf(args, "--tandem-disposable-save") >= 0;
            bool readonlyGuest = host && Array.IndexOf(args, "--tandem-guest-readonly") >= 0;
            var world = new MuseumBooks(host, readonlyGuest);
            if (!host || trial)
            {
                try { IsolateSave(trial ? "TandemTrial-" : "TandemGuest-"); }
                catch { world.Dispose(); throw; }
                report(trial ? "Tandem host trial save isolated" : "Tandem guest save isolated");
            }
            return world;
        }

        static void IsolateSave(string prefix)
        {
            var savePaths = Type.GetType("IndieSouls.Save.SavePaths, IndieSouls.Runtime", true);
            var root = savePaths.GetProperty("Root", BindingFlags.Public | BindingFlags.Static);
            var original = (string)root.GetValue(null, null);
            var guest = Path.Combine(Path.GetTempPath(), prefix + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(guest);
            long budget = 128L * 1024 * 1024;
            int entries = 4096;
            foreach (var folder in new[] { "Saves", "Photos", "Config" })
                CopyProfile(Path.Combine(original, folder), Path.Combine(guest, folder), 0, ref budget, ref entries);
            savePaths.GetMethod("OverrideRootForTests", new[] { typeof(string) }).Invoke(null, new object[] { guest });
            if (!string.Equals((string)root.GetValue(null, null), guest, StringComparison.Ordinal))
                throw new InvalidOperationException("Guest save root was not redirected.");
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
    }

    internal sealed class MuseumBooks : SessionWorld
    {
        static MuseumBooks guest;
        public override int ProtocolOffset { get { return 1; } }
        readonly bool host, readonlyGuest;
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

        public MuseumBooks(bool host, bool readonlyGuest)
        {
            this.host = host;
            this.readonlyGuest = readonlyGuest;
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

        public override void Reset()
        {
            Array.Clear(stands, 0, stands.Length);
            discoverAt = 0;
            retryAt = 0;
            request = 0;
            pendingHand = null;
        }

        public override void Stop()
        {
            Reset();
            disabled = true;
            // Keep the guard active after a client error so placement cannot diverge locally.
        }

        public override void Dispose()
        {
            if (guest == this)
            {
                guest = null;
                unpatch.Invoke(harmony, new object[] { "org.tandem.pose.museum" });
            }
        }

        public override void Update(ref Pose local, Pose peer, Scene scene)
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
                if (!readonlyGuest && peer.Available && peer.WorldRequest > 0 && peer.WorldRequest <= stands.Length
                    && Time.unscaledTime >= retryAt)
                {
                    retryAt = Time.unscaledTime + .25f;
                    var target = stands[peer.WorldRequest - 1];
                    var position = new Vector3(peer.X, peer.Y, peer.Z);
                    if (target != null && (target.transform.position - position).sqrMagnitude <= 16f)
                        ApplyMissing(target, scene, beginPlace);
                }
                for (int i = 0; i < stands.Length; i++)
                    if (stands[i] != null && (bool)hasBook.GetValue(stands[i], null)) local.WorldState |= (ushort)(1 << i);
                return;
            }
            if (!peer.Available || Time.unscaledTime >= until) { request = 0; pendingHand = null; }
            if (peer.Available && peer.WorldState <= 511)
                for (int i = 0; i < stands.Length; i++)
                {
                    var stand = stands[i];
                    if (stand == null || (peer.WorldState & (1 << i)) == 0 || (bool)hasBook.GetValue(stand, null)) continue;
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
            local.WorldRequest = request;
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
