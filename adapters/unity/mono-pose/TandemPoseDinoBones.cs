using System.Collections.Generic;
using HarmonyLib;
using DinoMuseum.Blueprint;
using DinoMuseum.Books;
using DinoMuseum.Crates;
using DinoMuseum.Photo;
using DinoMuseum.Satchel;
using DinoMuseum.Save;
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
            var world = new MuseumWorld(host, readonlyGuest);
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
            var pid = System.Diagnostics.Process.GetCurrentProcess().Id;
            var guest = Path.Combine(Path.GetTempPath(), prefix + pid + "-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(guest);
            // Electron removes only our marked directory once this process has exited.
            using (var marker = new FileStream(Path.Combine(guest, ".tandem-session"), FileMode.CreateNew, FileAccess.Write))
            using (var writer = new StreamWriter(marker)) writer.Write(Path.GetFileName(guest));
            long budget = 128L * 1024 * 1024;
            int entries = 4096;
            // Never seed a client's disposable world with progress from its personal profile.
            foreach (var folder in prefix == "TandemTrial-" ? new[] { "Saves", "Photos", "Config" } : new[] { "Config" })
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

    internal sealed class MuseumWorld : SessionWorld
    {
        const string PatchId = "org.tandem.pose.museum";
        const int Books = 9;
        static MuseumWorld instance;
        readonly Harmony harmony = new Harmony(PatchId);
        readonly bool host, readonlyGuest;
        readonly WorldAuthority authority = new WorldAuthority();
        readonly BookStand[] stands = new BookStand[Books];
        readonly Dictionary<BoneBody, int> identities = new Dictionary<BoneBody, int>();
        readonly Dictionary<int, List<Renderer>> hidden = new Dictionary<int, List<Renderer>>();
        readonly List<int> release = new List<int>();
        readonly byte[] inventory = new byte[WorldAuthority.Bytes];
        readonly byte[] completed = new byte[WorldAuthority.Bytes];
        static readonly PropertyInfo satchelProperty = AccessTools.Property(typeof(BoneGrabber), "Satchel");
        static readonly MethodInfo drop = AccessTools.Method(typeof(BoneGrabber), "Drop");
        static readonly MethodInfo publish = AccessTools.Method(typeof(BoneGrabber), "PublishSatchel");
        BoneBody[] bones = new BoneBody[0];
        BonePlacer placer;
        BoneGrabber grabber;
        BoneSatchel satchel;
        PlayerHand hand;
        Pose other;
        ulong objectMap;
        uint connection, sequence, epoch;
        ushort pending, lastHeld, previousGuestHand, priority;
        int cursor;
        float priorityUntil, nextBooks;
        ObjectPoint[] points, lastReceived;
        readonly byte[] sealedBones = new byte[WorldAuthority.Bytes];
        readonly TimingWindow confirmations = new TimingWindow();
        float until, discoverAt, refreshAt, requested, showUntil;
        string notice;
        bool synchronized;
        public override bool Synchronized { get { return !disabled && SameObjects && (host ? other.WorldEpoch == authority.Epoch : synchronized); } }
        public override string Metrics { get { return confirmations.Fields("action"); } }
        public override string Notice
        {
            get
            {
                if (disabled) return "Sincronização interrompida";
                if (host) return readonlyGuest ? "Convidado em modo de observação" : null;
                if (!SameObjects || !synchronized) return "Sincronizando museu…";
                if (Time.unscaledTime < showUntil) return notice;
                if ((other.WorldState & 512) != 0) return "Somente observação";
                return pending != 0 ? "Aguardando confirmação…" : null;
            }
        }
        bool CanInteract { get { return !disabled && synchronized && SameObjects && (other.WorldState & 512) == 0; } }
        void Notify(string text)
        {
            notice = text;
            showUntil = Time.unscaledTime + 2;
        }
        bool disabled;
        public override int ProtocolOffset { get { return 1; } }

        public MuseumWorld(bool host, bool readonlyGuest)
        {
            this.host = host;
            this.readonlyGuest = readonlyGuest;
            try
            {
                Hook(typeof(BoneGrabber), "Pick", "CanTake");
                Hook(typeof(BoneGrabber), "Collect", "CanTake");
                if (!host)
                {
                    Hook(typeof(PlayerHand), "PlaceHeldBook", "RequestBook");
                    Hook(typeof(BoneGrabber), "PlaceHeld", "RequestBone");
                    Hook(typeof(BonePlacer), "StartFlight", "PreventLocalFlight");
                }
                instance = this;
            }
            catch { harmony.UnpatchSelf(); throw; }
        }

        void Hook(Type type, string method, string prefix)
        {
            harmony.Patch(AccessTools.Method(type, method), new HarmonyMethod(typeof(MuseumWorld), prefix));
        }

        static bool CanTake(BoneBody __1)
        {
            var world = instance;
            if (world == null || __1 == null) return true;
            if (world.disabled || (!world.host && !world.CanInteract)) return false;
            if (!world.identities.TryGetValue(__1, out var index)) return world.host;
            return !world.Reserved(index) && (world.host || !world.SameObjects || (!WorldAuthority.Contains(world.other.Placed, index) && !WorldAuthority.Contains(world.other.Sealed, index)));
        }

        static bool RequestBook(PlayerHand __instance, BookStand __0, ref bool __result)
        {
            if (instance == null) return true;
            __result = false;
            int index = __0 == null ? 0 : __0.SpeciesIndex;
            if (index >= 1 && index <= Books && instance.stands[index - 1] == __0 && __0.CanPlace(__instance.Held))
                instance.Request((ushort)index);
            return false;
        }

        static bool RequestBone(BoneGrabber __instance)
        {
            var world = instance;
            if (world == null) return true;
            var bone = __instance.HeldBone;
            var target = world.placer;
            if (bone == null || target == null || !target.CanPlace) return true;
            if (world.SameObjects && target.ActiveRig != null && target.ActiveRig.Species == bone.Species
                && target.ActiveRig.IndexOf(bone.MeshName) == target.TargetIndex
                && world.identities.TryGetValue(bone, out var index) && !world.Reserved(index))
                world.Request((ushort)(Books + index + 1));
            return false;
        }

        static bool PreventLocalFlight() { return instance == null; }

        void Request(ushort id)
        {
            if (!CanInteract || epoch == 0) return;
            if (pending != 0) { Notify("Aguarde a ação anterior"); return; }
            requested = Time.unscaledTime;
            showUntil = 0;
            if (++sequence == 0) ++sequence;
            pending = id;
            until = Time.unscaledTime + 3f;
        }

        public override void Reset()
        {
            ReleaseAll();
            Array.Clear(stands, 0, stands.Length);
            identities.Clear();
            bones = new BoneBody[0];
            objectMap = 0;
            placer = null;
            grabber = null;
            satchel = null;
            hand = null;
            discoverAt = refreshAt = showUntil = 0;
            synchronized = false;
            confirmations.Clear();
            pending = lastHeld = previousGuestHand = priority = 0;
            points = null;
            cursor = 0;
            priorityUntil = nextBooks = 0;
            Array.Clear(completed, 0, completed.Length);
            connection = epoch = 0;
            other = default(Pose);
            authority.Reset();
        }

        public override void Stop() { disabled = true; Reset(); }
        public override void Dispose()
        {
            ReleaseAll();
            if (instance == this) instance = null;
            harmony.UnpatchSelf();
        }

        void Discover(Scene scene)
        {
            if (grabber == null)
            {
                grabber = UnityEngine.Object.FindObjectOfType<BoneGrabber>();
                satchel = grabber == null ? null : (BoneSatchel)satchelProperty.GetValue(grabber, null);
            }
            if (placer == null) placer = UnityEngine.Object.FindObjectOfType<BonePlacer>();
            if (hand == null) hand = UnityEngine.Object.FindObjectOfType<PlayerHand>();
            Array.Clear(stands, 0, Books);
            int seen = 0;
            foreach (var stand in UnityEngine.Object.FindObjectsOfType<BookStand>())
            {
                int i = stand.SpeciesIndex - 1;
                if (stand.gameObject.scene != scene || i < 0 || i >= Books) continue;
                stands[i] = (seen & (1 << i)) != 0 ? null : stand;
                seen |= 1 << i;
            }
            if (placer == null || grabber == null || placer.gameObject.scene != scene) return;
            var list = WorldBoneIndex.All;
            if (list.Count == bones.Length && (list.Count == 0 || bones[0] == list[0])) return;
            ReleaseAll();
            identities.Clear();
            objectMap = 0;
            bones = new BoneBody[0];
            pending = 0;
            if (list.Count == 0 || list.Count > WorldAuthority.Capacity) return;
            var next = new BoneBody[list.Count];
            ulong signature = 14695981039346656037UL;
            for (int i = 0; i < list.Count; i++)
            {
                var bone = list[i];
                if (bone == null || bone.gameObject.scene != scene) return;
                next[i] = bone;
                // WorldBoneIndex is sorted by species and mesh in the verified build.
                foreach (char ch in bone.Species + "\0" + bone.MeshName + "\0")
                    signature = unchecked((signature ^ ch) * 1099511628211UL);
            }
            bones = next;
            for (int i = 0; i < bones.Length; i++) identities.Add(bones[i], i);
            cursor = 0;
            priority = lastHeld = previousGuestHand = 0;
            points = null;
            Array.Clear(completed, 0, completed.Length);
            synchronized = false;
            refreshAt = nextBooks = 0;
            objectMap = signature;
            if (host) authority.Reset();
        }

        bool SameObjects { get { return other.Available && objectMap != 0 && other.ObjectMap == objectMap; } }

        bool Reserved(int index)
        {
            return SameObjects && (!host || (!readonlyGuest && other.WorldEpoch == authority.Epoch))
                && WorldAuthority.Contains(other.Inventory, index);
        }

        void CaptureInventory(ref Pose local)
        {
            if (satchel == null || objectMap == 0) return;
            Array.Clear(inventory, 0, inventory.Length);
            foreach (var entry in satchel.Items)
                if (entry.Bone != null && identities.TryGetValue(entry.Bone, out var i))
                    inventory[i / 8] |= (byte)(1 << (i % 8));
            if (grabber.HeldBone != null && identities.TryGetValue(grabber.HeldBone, out var held))
            {
                inventory[held / 8] |= (byte)(1 << (held % 8));
                local.HeldObject = (ushort)(held + 1);
            }
            local.Inventory = inventory;
        }

        // Hide the existing remote-held mesh. Never spawn a second object or change the host's save flags.
        void ReleaseAll()
        {
            foreach (var group in hidden.Values)
                foreach (var part in group) if (part != null) part.forceRenderingOff = false;
            hidden.Clear();
        }

        void Reconcile(Pose local)
        {
            release.Clear();
            foreach (var pair in hidden)
                if ((!Reserved(pair.Key) && (host || !WorldAuthority.Contains(other.Sealed, pair.Key))) || bones[pair.Key] == null || bones[pair.Key].IsPlaced
                    || (host && WorldAuthority.Contains(local.Inventory, pair.Key))) release.Add(pair.Key);
            foreach (int index in release)
            {
                foreach (var part in hidden[index]) if (part != null) part.forceRenderingOff = false;
                hidden.Remove(index);
            }
            if (!SameObjects || placer == null || grabber == null) return;
            int restored = 0;
            for (int i = 0; i < bones.Length; i++)
            {
                bool placed = !host && WorldAuthority.Contains(other.Placed, i);
                bool taken = Reserved(i);
                bool sealedOnHost = !host && WorldAuthority.Contains(other.Sealed, i);
                if (!host && !placed && bones[i] != null && bones[i].IsPlaced)
                {
                    var item = bones[i];
                    placer.Unplace(placer.RigOf(item.Species), item, item.transform.position, item.transform.rotation);
                }
                if (!placed && !taken && !sealedOnHost) continue;
                var bone = bones[i];
                if (bone == null || bone.IsPlaced) continue;
                if (WorldAuthority.Contains(local.Inventory, i))
                {
                    if (host) continue; // host wins simultaneous pickups
                    if (grabber.HeldBone == bone) drop.Invoke(grabber, new object[] { false, true, false, true });
                    if (satchel.Remove(bone.GetComponent<Rigidbody>()))
                    {
                        bone.gameObject.SetActive(true);
                        publish.Invoke(grabber, null);
                    }
                }
                if (placed)
                {
                    // Silent restore skips rewards and progression callbacks on the guest.
                    if (restored < 8)
                    {
                        restored++;
                        placer.RestorePlaced(bone);
                    }
                }
                else if (!hidden.ContainsKey(i) && !bone.IsSealed && bone.gameObject.activeInHierarchy)
                {
                    var parts = new List<Renderer>();
                    foreach (var part in bone.GetComponentsInChildren<Renderer>())
                        if (!part.forceRenderingOff) { parts.Add(part); part.forceRenderingOff = true; }
                    hidden.Add(i, parts);
                }
            }
        }

        ObjectPoint Loose(int i)
        {
            var bone = bones[i];
            if (bone == null || bone.IsPlaced || bone.IsSealed || !bone.gameObject.activeInHierarchy
                || WorldAuthority.Contains(inventory, i)) return default(ObjectPoint);
            var body = bone.GetComponent<Rigidbody>();
            if (body == null || body.isKinematic) return default(ObjectPoint);
            var p = body.position;
            var point = new ObjectPoint { Id = (ushort)(i + 1), X = p.x, Y = p.y, Z = p.z };
            return point.Valid() ? point : default(ObjectPoint);
        }

        void Prioritize(ushort id)
        {
            priority = id;
            priorityUntil = Time.unscaledTime + 1.5f;
        }

        void CaptureLoose()
        {
            if (bones.Length == 0) return;
            var update = new ObjectPoint[ObjectPoint.Batch];
            int n = 0;
            if (priority != 0 && priority <= bones.Length && Time.unscaledTime < priorityUntil)
                update[n++] = Loose(priority - 1);
            // Round robin for late joins, with a fixed main-thread budget even in a full museum.
            for (int scanned = 0; scanned < Math.Min(32, bones.Length) && n < update.Length; scanned++)
            {
                int i = cursor;
                cursor = (cursor + 1) % bones.Length;
                var point = Loose(i);
                if (point.Id != 0) update[n++] = point;
            }
            points = update;
        }

        void ReceiveLoose()
        {
            if (!SameObjects || other.Objects == null || other.Objects == lastReceived || placer == null) return;
            lastReceived = other.Objects;
            foreach (var point in other.Objects)
            {
                int i = point.Id - 1;
                if (i < 0 || i >= bones.Length || WorldAuthority.Contains(other.Placed, i)
                    || Reserved(i) || WorldAuthority.Contains(inventory, i)) continue;
                var bone = bones[i];
                if (bone == null) continue;
                var target = new Vector3(point.X, point.Y, point.Z);
                if (bone.IsPlaced)
                {
                    // A guest may have loaded a more advanced save. Change only its disposable scene.
                    placer.Unplace(placer.RigOf(bone.Species), bone, target, bone.transform.rotation);
                    continue;
                }
                if (WorldAuthority.Contains(other.Sealed, i)) continue;
                if (bone.IsSealed)
                {
                    CrateCargo.Extract(bone);
                    bone.gameObject.SetActive(true);
                }
                if (!bone.gameObject.activeInHierarchy) continue;
                var body = bone.GetComponent<Rigidbody>();
                if (body == null || body.isKinematic || (body.position - target).sqrMagnitude < .0025f) continue;
                body.position = target;
                body.linearVelocity = Vector3.zero;
                body.angularVelocity = Vector3.zero;
            }
        }

        bool ReleaseOnHost(Pose peer, int index, Vector3 player)
        {
            if (!SameObjects || index >= bones.Length || previousGuestHand != index + 1
                || peer.Objects == null || peer.Objects[0].Id != index + 1 || Reserved(index)
                || Loose(index).Id == 0) return false;
            Prioritize((ushort)(index + 1));
            var point = peer.Objects[0];
            var desired = new Vector3(point.X, point.Y, point.Z);
            var eye = player + Vector3.up * 1.5f;
            if ((desired - eye).sqrMagnitude > 25f || Physics.Linecast(eye, desired,
                Physics.DefaultRaycastLayers, QueryTriggerInteraction.Ignore)) return false;
            var body = bones[index].GetComponent<Rigidbody>();
            body.position = desired;
            body.linearVelocity = Vector3.zero;
            body.angularVelocity = Vector3.zero;
            body.WakeUp();
            return true;
        }

        bool Accept(Pose peer)
        {
            if (!SameObjects) return false;
            var position = new Vector3(peer.X, peer.Y, peer.Z);
            if (peer.WorldRequest <= Books)
            {
                var target = stands[peer.WorldRequest - 1];
                if (target != null && (target.transform.position - position).sqrMagnitude <= 16f)
                    return ApplyBook(target);
                return false;
            }
            int i = peer.WorldRequest - Books - 1;
            if (i >= WorldAuthority.Capacity)
            {
                return ReleaseOnHost(peer, i - WorldAuthority.Capacity, position);
            }
            if (!SameObjects || i >= bones.Length || peer.HeldObject != i + 1 || !Reserved(i)
                || WorldAuthority.Contains(inventory, i) || placer == null || placer.Catalog == null) return false;
            var bone = bones[i];
            if (bone == null || bone.IsPlaced || bone.IsSealed || !bone.gameObject.activeInHierarchy) return false;
            var rig = placer.RigOf(bone.Species);
            if (rig == null || !rig.Straight || rig.IsPlaced(bone.MeshName)
                || rig.DistanceTo(position) > placer.Catalog.gateDistance + 1f) return false;
            var body = bone.GetComponent<Rigidbody>();
            return body != null && !body.isKinematic && placer.TryPlaceInto(rig, body, bone);
        }

        bool ApplyBook(BookStand stand)
        {
            if (stand.HasBook) return false;
            if (!host && hand != null && hand.Held != null && stand.CanPlace(hand.Held))
            {
                var book = hand.Held;
                return hand.ReleaseConsumed(book) && stand.RestoreSilently(book);
            }
            HandItem match = null;
            foreach (var item in UnityEngine.Object.FindObjectsOfType<HandItem>())
            {
                if (item.gameObject.scene != stand.gameObject.scene || item.IsHeld || !item.Interactable || !stand.CanPlace(item)) continue;
                if (match != null) return false;
                match = item;
            }
            if (match == null) return false;
            return host ? stand.BeginPlace(match) : stand.RestoreSilently(match);
        }

        // Only the verified disposable client scene can have a placement undone.
        void SyncBooks(ushort mask)
        {
            for (int i = 0; i < Books; i++)
            {
                var stand = stands[i];
                if (stand == null) continue;
                if ((mask & (1 << i)) != 0)
                {
                    if (!stand.HasBook) ApplyBook(stand);
                }
                else if (stand.HasBook && stand.Book != null)
                {
                    var item = stand.Book;
                    AccessTools.Field(typeof(BookStand), "_book").SetValue(stand, null);
                    AccessTools.Field(typeof(BookStand), "_phase").SetValue(stand, BookStandPhase.Empty);
                    item.OnReleased(Vector3.zero);
                    item.SetInteractable(true);
                }
            }
        }

        bool MatchesSnapshot(Pose peer)
        {
            if (peer.Placed == null || peer.Sealed == null || placer == null || grabber == null) return false;
            for (int i = 0; i < Books; i++)
                if (((peer.WorldState & (1 << i)) != 0) != (stands[i] != null && stands[i].HasBook)) return false;
            for (int i = 0; i < bones.Length; i++)
                if (bones[i] == null || bones[i].IsPlaced != WorldAuthority.Contains(peer.Placed, i)) return false;
            return true;
        }

        public override void Update(ref Pose local, Pose peer, Scene scene)
        {
            if (disabled) return;
            if (connection != peer.ConnectionId)
            {
                connection = peer.ConnectionId;
                synchronized = false;
                confirmations.Clear();
                showUntil = refreshAt = nextBooks = 0;
                pending = lastHeld = previousGuestHand = 0;
                points = null;
                authority.Reset();
                ReleaseAll();
            }
            if (Time.unscaledTime >= discoverAt)
            {
                discoverAt = Time.unscaledTime + 1f;
                Discover(scene);
            }
            if (!host)
            {
                if (epoch != peer.WorldEpoch || peer.ObjectMap != objectMap)
                {
                    synchronized = false;
                    pending = lastHeld = 0;
                }
                if (pending != 0 && peer.ActionId == sequence && peer.Outcome != ActionOutcome.Pending)
                {
                    confirmations.Add(Mathf.RoundToInt((Time.unscaledTime - requested) * 1000));
                    Notify(peer.Outcome == ActionOutcome.Applied ? "Ação confirmada" : "Ação recusada pelo anfitrião");
                    pending = 0;
                }
                else if (pending != 0 && Time.unscaledTime >= until)
                {
                    Notify("Sem confirmação · confira o objeto");
                    synchronized = false;
                    refreshAt = 0;
                    pending = 0;
                }
            }
            other = peer;
            epoch = host ? authority.Epoch : peer.WorldEpoch;
            local.WorldEpoch = epoch;
            local.ObjectMap = objectMap;
            CaptureInventory(ref local);
            if (lastHeld != 0 && lastHeld <= bones.Length && lastHeld != local.HeldObject
                && !WorldAuthority.Contains(inventory, lastHeld - 1))
            {
                if (host) Prioritize(lastHeld);
                else if (SameObjects && pending == 0 && !WorldAuthority.Contains(peer.Placed, lastHeld - 1)
                    && !Reserved(lastHeld - 1))
                {
                    var point = Loose(lastHeld - 1);
                    if (point.Id != 0)
                    {
                        points = new[] { point };
                        Request((ushort)(Books + WorldAuthority.Capacity + point.Id));
                    }
                }
            }
            lastHeld = local.HeldObject;
            if (host)
            {
                bool resolved = authority.Process(peer, Time.unscaledTime, readonlyGuest, Accept);
                if (resolved || peer.WorldRequest == 0 || peer.ActionId <= authority.Last)
                    previousGuestHand = SameObjects && peer.WorldEpoch == epoch && peer.HeldObject > 0
                    && Reserved(peer.HeldObject - 1) ? peer.HeldObject : (ushort)0;
                local.ActionId = authority.Last;
                local.Outcome = authority.Outcome;
                if (readonlyGuest) local.WorldState |= 512;
                for (int i = 0; i < Books; i++)
                    if (stands[i] != null && stands[i].HasBook) local.WorldState |= (ushort)(1 << i);
            }
            else
            {
                ReceiveLoose();
                local.WorldRequest = pending;
                local.ActionId = sequence;
            }
            if (Time.unscaledTime >= refreshAt)
            {
                refreshAt = Time.unscaledTime + .05f;
                if (host)
                {
                    CaptureLoose();
                    Array.Clear(completed, 0, completed.Length);
                    Array.Clear(sealedBones, 0, sealedBones.Length);
                    for (int i = 0; i < bones.Length; i++)
                    {
                        if (bones[i] == null) continue;
                        if (bones[i].IsPlaced) completed[i / 8] |= (byte)(1 << (i % 8));
                        else if (bones[i].IsSealed) sealedBones[i / 8] |= (byte)(1 << (i % 8));
                    }
                }
                else if (SameObjects && peer.WorldState < 1024 && Time.unscaledTime >= nextBooks)
                {
                    nextBooks = Time.unscaledTime + .3f;
                    SyncBooks(peer.WorldState);
                }
                Reconcile(local);
                if (!host && !synchronized && SameObjects) synchronized = MatchesSnapshot(peer);
            }
            if (host) { local.Placed = completed; local.Sealed = sealedBones; }
            if (host || pending > Books + WorldAuthority.Capacity) local.Objects = points;
        }
    }
}
