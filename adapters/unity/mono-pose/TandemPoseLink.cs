using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Net.Sockets;
using System.Threading;

namespace Tandem.MonoAdapter
{
    internal enum AvatarKind : byte { Scout, Robot, Orb, Archaeologist }
    internal enum SceneState { Unknown, Same, Different }

    internal struct Pose
    {
        public bool Available;
        public float X, Y, Z;
        public float Yaw;
        public ulong Scene;
        public AvatarKind Avatar;
        public bool UsesGameModel;
        public bool WorldStopped;
        public ushort WorldState;
        public ushort WorldRequest;
        public ushort Outfit, HeldObject;
        public uint WorldEpoch, ActionId, ConnectionId;
        public ulong ObjectMap;
        public byte[] Placed, Inventory, Sealed;
        public ActionOutcome Outcome;
        public ObjectPoint[] Objects;

        public bool Ready;
        public byte Emote;
        public uint EmoteId;
        public byte Ping;
        public uint PingId;
        public float PingX, PingY, PingZ;

        public static bool Valid(float value)
        {
            return !float.IsInfinity(value) && !float.IsNaN(value) && Math.Abs(value) <= 1000000;
        }
    }

    internal struct ObjectPoint
    {
        public const int Batch = 8, Bytes = 14;
        public ushort Id;
        public float X, Y, Z;

        public bool Valid()
        {
            return Id <= WorldAuthority.Capacity && Pose.Valid(X) && Pose.Valid(Y) && Pose.Valid(Z);
        }
    }

    internal enum ActionOutcome : byte { Pending, Applied, Rejected }

    internal sealed class TimingWindow
    {
        readonly int[] values = new int[120];
        int cursor, count;
        public void Clear() { count = cursor = 0; }
        public void Add(int ms)
        {
            if (ms < 0 || ms > 60000) return;
            values[cursor] = ms;
            cursor = (cursor + 1) % values.Length;
            count = Math.Min(count + 1, values.Length);
        }

        public string Fields(string name)
        {
            if (count == 0) return "";
            int[] sorted = new int[count];
            Array.Copy(values, sorted, count);
            Array.Sort(sorted);
            return " " + name + "Ms=" + values[(cursor + values.Length - 1) % values.Length]
                + " " + name + "P95Ms=" + sorted[(count * 95 - 1) / 100];
        }
    }

    // A request is scoped to a host-issued epoch. Retransmission only repeats its receipt.
    internal sealed class WorldAuthority
    {
        public const int Capacity = 4096, Bytes = Capacity / 8;
        public uint Epoch { get; private set; } = BitConverter.ToUInt32(Guid.NewGuid().ToByteArray(), 0);
        public uint Last { get; private set; }
        public ActionOutcome Outcome { get; private set; }
        float next;
        public void Reset()
        {
            if (++Epoch == 0) ++Epoch;
            Last = 0;
            Outcome = ActionOutcome.Pending;
            next = 0;
        }

        public bool Process(Pose request, float now, bool readOnly, Func<Pose, bool> apply)
        {
            if (!request.Available || Epoch == 0 || request.WorldEpoch != Epoch
                || request.WorldRequest == 0 || request.ActionId <= Last) return false;
            // Keep the request pending during cooldown. Last only advances after a definitive result.
            if (now < next) return false;
            bool applied = !readOnly && apply(request);
            Last = request.ActionId;
            Outcome = applied ? ActionOutcome.Applied : ActionOutcome.Rejected;
            next = now + .08f;
            return true;
        }

        public static bool Contains(byte[] states, int index)
        {
            return states != null && index >= 0 && index < Capacity && (states[index / 8] & (1 << (index % 8))) != 0;
        }
    }

    internal sealed class PoseBuffer
    {
        readonly Pose[] poses = new Pose[16];
        readonly double[] stamps = new double[16];
        double interval;
        double jitter, renderTime;
        int start, count;

        public PoseBuffer(double interval) { Configure(interval); }
        public void Configure(double milliseconds) { interval = milliseconds; Clear(); }
        public double Delay { get { return interval * 1.1 + Math.Min(interval * 1.9, jitter * 2.5); } }

        public void Clear() { start = count = 0; jitter = 0; renderTime = double.NegativeInfinity; }
        public bool Fresh(double now) { return count > 0 && now - stamps[(start + count - 1) % poses.Length] <= 500; }

        public void Add(Pose pose, double now)
        {
            if (!pose.Available) { Clear(); return; }
            if (count > 0)
            {
                int last = (start + count - 1) % poses.Length;
                var previous = poses[last];
                float x = pose.X - previous.X, y = pose.Y - previous.Y, z = pose.Z - previous.Z;
                if (previous.Scene != pose.Scene || previous.Avatar != pose.Avatar
                    || previous.UsesGameModel != pose.UsesGameModel || previous.Outfit != pose.Outfit
                    || now - stamps[last] > 500 || x * x + y * y + z * z > 16f) Clear();
                else
                    jitter += (Math.Abs((now - stamps[last]) - interval) - jitter) * .15;
            }
            if (count == poses.Length)
            {
                start = (start + 1) % poses.Length;
                count--;
            }
            int next = (start + count) % poses.Length;
            poses[next] = pose;
            stamps[next] = now;
            count++;
        }

        public Pose Sample(double now)
        {
            if (!Fresh(now)) return default(Pose);
            int last = (start + count - 1) % poses.Length;
            double target = Math.Max(renderTime, now - Delay);
            renderTime = target;
            if (target <= stamps[start]) return poses[start];
            for (int n = 1; n < count; n++)
            {
                int right = (start + n) % poses.Length;
                if (stamps[right] < target) continue;
                int left = (start + n - 1) % poses.Length;
                float t = (float)((target - stamps[left]) / (stamps[right] - stamps[left]));
                var a = poses[left];
                var b = poses[right];
                a.X += (b.X - a.X) * t;
                a.Y += (b.Y - a.Y) * t;
                a.Z += (b.Z - a.Z) * t;
                float turn = (b.Yaw - a.Yaw) % 360f;
                if (turn > 180f) turn -= 360f;
                else if (turn < -180f) turn += 360f;
                a.Yaw += turn * t;
                return a;
            }
            // Bridge a short late frame only for visuals. Never predict an interaction or a teleport.
            var latest = poses[last];
            if (count < 2) return latest;
            int before = (last + poses.Length - 1) % poses.Length;
            double elapsed = stamps[last] - stamps[before];
            if (elapsed < interval * .5 || elapsed > interval * 2) return latest;
            var previous = poses[before];
            float dx = latest.X - previous.X, dz = latest.Z - previous.Z;
            double distance = Math.Sqrt(dx * dx + dz * dz);
            if (distance <= .0001 || distance > elapsed * .015) return latest;
            float ahead = (float)Math.Min(.12 / distance, Math.Min(25, target - stamps[last]) / elapsed);
            latest.X += dx * ahead;
            latest.Z += dz * ahead;
            return latest;
        }
    }

    internal sealed class PoseLink : IDisposable
    {
        const int Protocol = 0x54445032;
        readonly object gate = new object();
        readonly IPEndPoint endpoint;
        readonly byte[] build;
        readonly bool host;
        readonly int interval;
        readonly int worldProtocol;
        readonly byte[] invitation;
        readonly long validUntil;
        long published;
        bool revoked;
        readonly bool signals, emotes, enhanced;
        uint connectionId;
        int ticket;
        long expires;
        string requester;
        bool closed, approved;
        int cadence, stalls, failures;
        long receivedAt;
        uint echo;
        readonly TimingWindow rtt = new TimingWindow(), jitter = new TimingWindow();

        public string Metrics()
        {
            lock (gate) return !connected ? "" : " | net: stalls=" + stalls + " sendFail=" + failures
                + rtt.Fields("rtt") + jitter.Fields("jitter");
        }

        public string Pending(out int id)
        {
            lock (gate) { id = ticket; return requester; }
        }
        public bool Closed { get { lock (gate) return closed; } }

        public bool Approve(int id)
        {
            lock (gate)
            {
                if (requester == null || ticket != id || closed || stopped || clock.ElapsedMilliseconds >= expires) return false;
                approved = true;
                Monitor.PulseAll(gate);
                return true;
            }
        }

        public void Revoke()
        {
            lock (gate)
            {
                if (!host) return;
                if (invitation != null) revoked = true;
                closed = true;
                approved = connected = false;
                requester = null;
                if (connection != null) connection.Close();
                Monitor.PulseAll(gate);
            }
        }

        public void Reopen() { lock (gate) { if (host && !revoked) closed = false; } }

        bool Authorize(TcpClient peer, BinaryReader input, BinaryWriter output)
        {
            if (!host)
            {
                peer.ReceiveTimeout = 33000;
                bool accepted = input.ReadByte() == 1;
                peer.ReceiveTimeout = 2000;
                return accepted;
            }
            lock (gate)
            {
                if (closed || stopped) return false;
                ++ticket;
                approved = false;
                requester = ((IPEndPoint)peer.Client.RemoteEndPoint).Address.ToString();
                expires = clock.ElapsedMilliseconds + 30000;
                while (requester != null && !approved && !closed && !stopped && clock.ElapsedMilliseconds < expires)
                    Monitor.Wait(gate, 100);
                requester = null;
                if (!approved || closed || stopped || clock.ElapsedMilliseconds >= expires) return false;
            }
            output.Write((byte)1);
            output.Flush();
            return true;
        }
        static readonly byte[] emptyState = new byte[WorldAuthority.Bytes];
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly PoseBuffer poses;
        volatile bool stopped;
        TcpListener listener;
        TcpClient connection;
        Pose local, remote;
        bool connected, observedMovement;
        int sent, received;

        public PoseLink(IPEndPoint endpoint, byte[] build, bool host, int hz, int worldProtocol = 0, bool signals = false, bool emotes = false, bool enhanced = false, byte[] invitation = null, long validUntil = 0)
        {
            if (invitation != null && (invitation.Length != 32 || !enhanced)) throw new ArgumentException("Invalid invitation");
            this.invitation = invitation == null ? null : (byte[])invitation.Clone();
            this.validUntil = validUntil;
            this.endpoint = endpoint;
            this.build = build;
            this.host = host;
            this.worldProtocol = worldProtocol;
            this.signals = signals;
            this.emotes = emotes;
            this.enhanced = enhanced;
            interval = 1000 / hz;
            poses = new PoseBuffer(interval);
        }

        public void Start()
        {
            new Thread(Run) { IsBackground = true, Name = "Tandem pose" }.Start();
        }

        public void Publish(Pose value)
        {
            lock (gate)
            {
                // The game thread reuses its bitsets. The sender never reads a mutable Unity buffer.
                value.Placed = Snapshot(value.Placed, local.Placed);
                value.Sealed = Snapshot(value.Sealed, local.Sealed);
                value.Inventory = Snapshot(value.Inventory, local.Inventory);
                published = clock.ElapsedMilliseconds;
                local = value;
            }
        }

        static byte[] Snapshot(byte[] source, byte[] current)
        {
            if (source == null) return null;
            if (current != null)
            {
                int i = 0;
                while (i < source.Length && source[i] == current[i]) i++;
                if (i == source.Length) return current;
            }
            return (byte[])source.Clone();
        }

        public Pose Read(out bool online, out bool movement, out SceneState scene, out int tx, out int rx)
        {
            lock (gate)
            {
                online = connected;
                scene = MatchScene(local, remote);
                movement = scene == SceneState.Same && observedMovement;
                tx = sent;
                rx = received;
                return scene == SceneState.Same ? poses.Sample(clock.Elapsed.TotalMilliseconds) : default(Pose);
            }
        }

        public Pose ReadWorld()
        {
            lock (gate)
                return worldProtocol != 0 && connected && MatchScene(local, remote) == SceneState.Same
                    && poses.Fresh(clock.Elapsed.TotalMilliseconds) ? remote : default(Pose);
        }

        public Pose ReadSignals()
        {
            lock (gate)
            {
                if (!connected) return default(Pose);
                var value = remote;
                if (MatchScene(local, value) != SceneState.Same || !poses.Fresh(clock.Elapsed.TotalMilliseconds))
                {
                    value.Ping = 0;
                    value.Emote = 0;
                }
                return value;
            }
        }

        static SceneState MatchScene(Pose a, Pose b)
        {
            if (!a.Available || !b.Available || a.Scene == 0 || b.Scene == 0) return SceneState.Unknown;
            return a.Scene == b.Scene ? SceneState.Same : SceneState.Different;
        }

        public static bool PrivateAddress(IPAddress address)
        {
            if (address.AddressFamily != AddressFamily.InterNetwork) return false;
            byte[] a = address.GetAddressBytes();
            return a[0] == 10 || a[0] == 127 || (a[0] == 172 && a[1] >= 16 && a[1] <= 31)
                || (a[0] == 192 && a[1] == 168) || (a[0] == 100 && a[1] >= 64 && a[1] <= 127);
        }

        void Run()
        {
            try
            {
                if (host)
                {
                    lock (gate)
                    {
                        if (stopped) return;
                        listener = new TcpListener(endpoint);
                        listener.Start(1);
                    }
                }
                while (!stopped)
                {
                    try
                    {
                        using (var client = host ? listener.AcceptTcpClient() : new TcpClient(AddressFamily.InterNetwork))
                        {
                            lock (gate) { if (stopped) return; if (closed) continue; connection = client; }
                            if (host)
                            {
                                var peer = client.Client.RemoteEndPoint as IPEndPoint;
                                if (peer == null || !PrivateAddress(peer.Address)) continue;
                            }
                            else
                            {
                                var result = client.BeginConnect(endpoint.Address, endpoint.Port, null, null);
                                using (var ready = result.AsyncWaitHandle)
                                {
                                    if (!ready.WaitOne(2000)) continue;
                                    client.EndConnect(result);
                                }
                            }
                            Exchange(client);
                        }
                    }
                    catch (CryptographicException) { }
                    catch (SocketException) { }
                    catch (IOException) { }
                    catch (ObjectDisposedException) { }
                    finally
                    {
                        lock (gate) { approved = connected = false; requester = null; remote = default(Pose); poses.Clear(); connection = null; }
                    }
                    if (!stopped) Thread.Sleep(400);
                }
            }
            catch (SocketException) { }
            finally { if (listener != null) listener.Stop(); }
        }

        // Independent keys for both directions and every TCP connection. MACs authenticate,
        // they do not hide positions. Use a private, encrypted network for confidentiality.
        bool ValidInvite()
        {
            return invitation == null || (!revoked && DateTime.UtcNow.Ticks < validUntil);
        }

        static bool EqualTag(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            int difference = 0;
            for (int i = 0; i < a.Length; i++) difference |= a[i] ^ b[i];
            return difference == 0;
        }

        byte[] Derive(byte purpose, byte[] localNonce, byte[] peerNonce, int protocol)
        {
            using (var transcript = new MemoryStream())
            using (var writer = new BinaryWriter(transcript))
            using (var mac = new HMACSHA256(invitation))
            {
                writer.Write(purpose);
                writer.Write(protocol);
                writer.Write(build);
                writer.Write(host ? interval : cadence);
                writer.Write(host ? cadence : interval);
                writer.Write(host ? localNonce : peerNonce);
                writer.Write(host ? peerNonce : localNonce);
                return mac.ComputeHash(transcript.ToArray());
            }
        }

        static byte[] Tag(HMACSHA256 key, ulong sequence, byte[] packet)
        {
            var number = BitConverter.GetBytes(sequence);
            key.TransformBlock(number, 0, number.Length, number, 0);
            key.TransformFinalBlock(packet, 0, packet.Length);
            byte[] result = key.Hash;
            key.Initialize();
            return result;
        }

        void Exchange(TcpClient peer)
        {
            peer.NoDelay = true;
            peer.ReceiveTimeout = 2000;
            peer.SendTimeout = 2000;
            var stream = peer.GetStream();
            var input = new BinaryReader(stream);
            var handshake = new BinaryWriter(stream);
            int protocol = Protocol + worldProtocol + (signals ? 16 : 0) + (emotes ? 32 : 0) + (enhanced ? 128 : 0);
            if (!ValidInvite()) return;
            if (invitation != null) protocol += 256;
            handshake.Write(protocol);
            handshake.Write(build);
            if (enhanced) handshake.Write((byte)interval);
            handshake.Flush();
            if (input.ReadInt32() != protocol) return;
            var identity = input.ReadBytes(build.Length);
            if (identity.Length != build.Length) return;
            for (var i = 0; i < build.Length; i++) if (identity[i] != build[i]) return;
            cadence = enhanced ? input.ReadByte() : interval;
            if (cadence < 16 || cadence > 100) return;
            byte[] sendKey = null, receiveKey = null;
            if (invitation != null)
            {
                var nonce = new byte[32];
                using (var random = RandomNumberGenerator.Create()) random.GetBytes(nonce);
                handshake.Write(nonce);
                handshake.Flush();
                var other = input.ReadBytes(32);
                if (other.Length != 32) return;
                handshake.Write(Derive((byte)(host ? 1 : 2), nonce, other, protocol));
                handshake.Flush();
                if (!EqualTag(Derive((byte)(host ? 2 : 1), nonce, other, protocol), input.ReadBytes(32))) return;
                sendKey = Derive((byte)(host ? 3 : 4), nonce, other, protocol);
                receiveKey = Derive((byte)(host ? 4 : 3), nonce, other, protocol);
            }
            if (enhanced && !Authorize(peer, input, handshake)) return;
            if (!ValidInvite()) return;
            lock (gate)
            {
                if (++connectionId == 0) ++connectionId;
                if (closed || stopped) return;
                poses.Configure(cadence);
                rtt.Clear(); jitter.Clear();
                echo = 0; receivedAt = 0; stalls = failures = 0;
                connected = true;
                observedMovement = false;
            }
            var writer = new Thread(() => SendPoses(peer, stream, sendKey)) { IsBackground = true, Name = "Tandem pose sender" };
            writer.Start();
            try { using (var mac = receiveKey != null ? new HMACSHA256(receiveKey) : null) ReceivePoses(input, mac); }
            finally
            {
                peer.Close();
                writer.Join(2500);
            }
        }

        int PacketSize(bool senderIsHost)
        {
            int worldBytes = worldProtocol == 0 ? 0 : !enhanced ? 3 : 23 + WorldAuthority.Bytes
                + (senderIsHost ? 2 * WorldAuthority.Bytes : 0) + ObjectPoint.Bytes * (senderIsHost ? ObjectPoint.Batch : 1);
            return 27 + worldBytes + (signals ? 18 : 0) + (emotes ? 5 : 0) + (enhanced ? 14 : 0);
        }

        void SendPoses(TcpClient peer, NetworkStream stream, byte[] sendKey)
        {
            var packet = new byte[PacketSize(host)];
            ulong sequence = 0;
            using (var mac = sendKey != null ? new HMACSHA256(sendKey) : null)
            using (var frame = new MemoryStream(packet))
            using (var output = new BinaryWriter(frame))
            {
                try
                {
                    while (!stopped)
                    {
                        long iteration = clock.ElapsedMilliseconds;
                        Pose sample;
                        lock (gate)
                        {
                            sample = local;
                            if (mac != null && worldProtocol != 0 && iteration - published > 1600) return;
                        }
                        bool archaeology = sample.Avatar == AvatarKind.Archaeologist;
                        frame.Position = 0;
                        // Older readers treat a nonzero byte as true and render Scout for this variant.
                        output.Write((byte)(sample.Available ? (archaeology ? 3 : 1) : 0));
                        output.Write(sample.X); output.Write(sample.Y); output.Write(sample.Z);
                        output.Write(sample.Yaw);
                        output.Write(sample.Scene);
                        output.Write((byte)(archaeology ? AvatarKind.Scout : sample.Avatar));
                        output.Write(sample.UsesGameModel);
                        if (enhanced)
                        {
                            output.Write(sample.Outfit);
                            lock (gate)
                            {
                                long now = clock.ElapsedMilliseconds;
                                output.Write((uint)now);
                                output.Write(echo);
                                output.Write((uint)(now - receivedAt));
                            }
                        }
                        if (worldProtocol != 0)
                        {
                            output.Write((ushort)((host ? sample.WorldState : 0) | (sample.WorldStopped ? 32768 : 0)));
                            if (!enhanced) output.Write(host ? (byte)0 : (byte)sample.WorldRequest);
                            else
                            {
                                output.Write(host ? (ushort)0 : sample.WorldRequest);
                                output.Write(sample.WorldEpoch);
                                output.Write(sample.ActionId);
                                output.Write((byte)sample.Outcome);
                                output.Write(sample.ObjectMap);
                                output.Write(sample.HeldObject);
                                for (int i = 0; i < (host ? ObjectPoint.Batch : 1); i++)
                                {
                                    var point = sample.Objects == null ? default(ObjectPoint) : sample.Objects[i];
                                    output.Write(point.Id);
                                    output.Write(point.X); output.Write(point.Y); output.Write(point.Z);
                                }
                                output.Write(sample.Inventory ?? emptyState, 0, WorldAuthority.Bytes);
                                if (host) output.Write(sample.Sealed ?? emptyState, 0, WorldAuthority.Bytes);
                                if (host) output.Write(sample.Placed ?? emptyState, 0, WorldAuthority.Bytes);
                            }
                        }
                        if (signals)
                        {
                            output.Write(sample.Ready);
                            output.Write(sample.Ping);
                            output.Write(sample.PingId);
                            output.Write(sample.PingX); output.Write(sample.PingY); output.Write(sample.PingZ);
                        }
                        if (emotes)
                        {
                            output.Write(sample.Emote);
                            output.Write(sample.EmoteId);
                        }
                        stream.Write(packet, 0, packet.Length);
                        if (mac != null) stream.Write(Tag(mac, sequence++, packet), 0, 32);
                        lock (gate) { if (sent < int.MaxValue) sent++; }
                        int remaining = interval - (int)(clock.ElapsedMilliseconds - iteration);
                        if (remaining > 0) Thread.Sleep(remaining);
                    }
                }
                catch (SocketException) { }
                catch (IOException) { lock (gate) failures++; }
                catch (ObjectDisposedException) { }
                finally { peer.Close(); }
            }
        }

        void ReceivePoses(BinaryReader wire, HMACSHA256 mac)
        {
            ulong sequence = 0;
            var packet = new byte[PacketSize(!host)];
            using (var frame = new MemoryStream(packet))
            using (var authenticated = new BinaryReader(frame))
            {
            Pose baseline = default(Pose);
            while (!stopped)
            {
                var input = wire;
                if (mac != null)
                {
                    int offset = 0;
                    while (offset < packet.Length)
                    {
                        int size = wire.Read(packet, offset, packet.Length - offset);
                        if (size <= 0) return;
                        offset += size;
                    }
                    if (!EqualTag(Tag(mac, sequence++, packet), wire.ReadBytes(32))) return;
                    frame.Position = 0;
                    input = authenticated;
                }
                var status = input.ReadByte();
                long arrival = clock.ElapsedMilliseconds;
                uint sentAt = 0, reflected = 0, turnaround = 0;
                var value = new Pose {
                    Available = (status & 1) != 0, X = input.ReadSingle(), Y = input.ReadSingle(), Z = input.ReadSingle(),
                    Yaw = input.ReadSingle(), Scene = input.ReadUInt64(), Avatar = (AvatarKind)input.ReadByte(),
                    UsesGameModel = input.ReadBoolean(),
                };
                value.ConnectionId = connectionId;
                if (enhanced)
                {
                    value.Outfit = input.ReadUInt16();
                    sentAt = input.ReadUInt32();
                    reflected = input.ReadUInt32();
                    turnaround = input.ReadUInt32();
                    if (value.Outfit > 1536 || (value.Outfit != 0 && value.UsesGameModel)) return;
                }
                if (worldProtocol != 0)
                {
                    value.WorldState = input.ReadUInt16();
                    value.WorldStopped = (value.WorldState & 32768) != 0;
                    value.WorldState &= 32767;
                    value.WorldRequest = enhanced ? input.ReadUInt16() : input.ReadByte();
                    if (enhanced)
                    {
                        value.WorldEpoch = input.ReadUInt32();
                        value.ActionId = input.ReadUInt32();
                        value.Outcome = (ActionOutcome)input.ReadByte();
                        if (value.Outcome > ActionOutcome.Rejected || (host && value.Outcome != ActionOutcome.Pending)) return;
                        value.ObjectMap = input.ReadUInt64();
                        value.HeldObject = input.ReadUInt16();
                        if (value.HeldObject > WorldAuthority.Capacity) return;
                        value.Objects = new ObjectPoint[host ? 1 : ObjectPoint.Batch];
                        for (int i = 0; i < value.Objects.Length; i++)
                        {
                            value.Objects[i] = new ObjectPoint { Id = input.ReadUInt16(),
                                X = input.ReadSingle(), Y = input.ReadSingle(), Z = input.ReadSingle() };
                            if (!value.Objects[i].Valid()) return;
                        }
                        value.Inventory = input.ReadBytes(WorldAuthority.Bytes);
                        if (value.Inventory.Length != WorldAuthority.Bytes) return;
                        int items = 0;
                        foreach (int bits in value.Inventory)
                            for (int remaining = bits; remaining != 0; remaining &= remaining - 1)
                                if (++items > 64) return;
                        if (!host)
                        {
                            value.Sealed = input.ReadBytes(WorldAuthority.Bytes);
                            if (value.Sealed.Length != WorldAuthority.Bytes) return;
                            value.Placed = input.ReadBytes(WorldAuthority.Bytes);
                            if (value.Placed.Length != WorldAuthority.Bytes) return;
                        }
                    }
                    if (host ? value.WorldState != 0 : value.WorldRequest != 0) return;
                }
                if (signals)
                {
                    value.Ready = input.ReadBoolean();
                    value.Ping = input.ReadByte();
                    value.PingId = input.ReadUInt32();
                    value.PingX = input.ReadSingle(); value.PingY = input.ReadSingle(); value.PingZ = input.ReadSingle();
                    if (value.Ping > 3 || !Pose.Valid(value.PingX) || !Pose.Valid(value.PingY) || !Pose.Valid(value.PingZ)) return;
                }
                if (emotes)
                {
                    value.Emote = input.ReadByte();
                    value.EmoteId = input.ReadUInt32();
                    if (value.Emote > 2 || (value.Emote != 0 && value.EmoteId == 0)) return;
                }
                if (!Pose.Valid(value.X) || !Pose.Valid(value.Y) || !Pose.Valid(value.Z) || !Pose.Valid(value.Yaw)
                    || value.Avatar > AvatarKind.Orb || status > 3 || status == 2
                    || (status == 3 && value.Avatar != AvatarKind.Scout)) return;
                if (status == 3) value.Avatar = AvatarKind.Archaeologist;
                lock (gate)
                {
                    if (enhanced)
                    {
                        uint delta = unchecked((uint)arrival - reflected);
                        if (reflected != 0 && delta >= turnaround && delta <= 5000) rtt.Add((int)(delta - turnaround));
                        if (receivedAt != 0)
                        {
                            int elapsed = (int)(arrival - receivedAt);
                            jitter.Add(Math.Abs(elapsed - cadence));
                            if (elapsed > cadence * 3) stalls++;
                        }
                        receivedAt = arrival;
                        echo = sentAt;
                    }
                    remote = value;
                    poses.Add(value, clock.Elapsed.TotalMilliseconds);
                    if (received < int.MaxValue) received++;
                    if (MatchScene(local, value) != SceneState.Same)
                    {
                        baseline = default(Pose);
                        observedMovement = false;
                    }
                    else
                    {
                        if (!baseline.Available || baseline.Scene != value.Scene)
                        {
                            baseline = value;
                            observedMovement = false;
                        }
                        var x = baseline.X - value.X; var y = baseline.Y - value.Y; var z = baseline.Z - value.Z;
                        if (x * x + y * y + z * z >= 0.0625f) observedMovement = true;
                    }
                }
            }
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                stopped = true;
                Monitor.PulseAll(gate);
                if (connection != null) connection.Close();
                if (listener != null) listener.Stop();
            }
        }
    }
}
