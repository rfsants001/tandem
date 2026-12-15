using System;
using System.Diagnostics;
using System.IO;
using System.Net;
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
        public ushort WorldState;
        public byte WorldRequest;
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

    internal sealed class PoseBuffer
    {
        readonly Pose[] poses = new Pose[16];
        readonly double[] stamps = new double[16];
        readonly double interval;
        double jitter, renderTime;
        int start, count;

        public PoseBuffer(double interval) { this.interval = interval; }
        public double Delay { get { return interval * 1.5 + Math.Min(interval * 1.5, jitter * 2); } }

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
                    || previous.UsesGameModel != pose.UsesGameModel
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
            return poses[last];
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
        readonly bool signals, emotes;
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly PoseBuffer poses;
        volatile bool stopped;
        TcpListener listener;
        TcpClient connection;
        Pose local, remote;
        bool connected, observedMovement;
        int sent, received;

        public PoseLink(IPEndPoint endpoint, byte[] build, bool host, int hz, int worldProtocol = 0, bool signals = false, bool emotes = false)
        {
            this.endpoint = endpoint;
            this.build = build;
            this.host = host;
            this.worldProtocol = worldProtocol;
            this.signals = signals;
            this.emotes = emotes;
            interval = 1000 / hz;
            poses = new PoseBuffer(interval);
        }

        public void Start()
        {
            new Thread(Run) { IsBackground = true, Name = "Tandem pose" }.Start();
        }

        public void Publish(Pose value) { lock (gate) local = value; }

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
                            lock (gate) { if (stopped) return; connection = client; }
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
                    catch (SocketException) { }
                    catch (IOException) { }
                    catch (ObjectDisposedException) { }
                    finally
                    {
                        lock (gate) { connected = false; remote = default(Pose); poses.Clear(); connection = null; }
                    }
                    if (!stopped) Thread.Sleep(400);
                }
            }
            catch (SocketException) { }
            finally { if (listener != null) listener.Stop(); }
        }

        void Exchange(TcpClient peer)
        {
            peer.NoDelay = true;
            peer.ReceiveTimeout = 2000;
            peer.SendTimeout = 2000;
            var stream = peer.GetStream();
            var input = new BinaryReader(stream);
            var handshake = new BinaryWriter(stream);
            int protocol = Protocol + worldProtocol + (signals ? 16 : 0) + (emotes ? 32 : 0);
            handshake.Write(protocol);
            handshake.Write(build);
            handshake.Flush();
            if (input.ReadInt32() != protocol) return;
            var identity = input.ReadBytes(build.Length);
            if (identity.Length != build.Length) return;
            for (var i = 0; i < build.Length; i++) if (identity[i] != build[i]) return;
            lock (gate) { connected = true; observedMovement = false; }
            var writer = new Thread(() => SendPoses(peer, stream)) { IsBackground = true, Name = "Tandem pose sender" };
            writer.Start();
            try { ReceivePoses(input); }
            finally
            {
                peer.Close();
                writer.Join(2500);
            }
        }

        void SendPoses(TcpClient peer, NetworkStream stream)
        {
            var packet = new byte[(worldProtocol != 0 ? 30 : 27) + (signals ? 18 : 0) + (emotes ? 5 : 0)];
            using (var frame = new MemoryStream(packet))
            using (var output = new BinaryWriter(frame))
            {
                try
                {
                    while (!stopped)
                    {
                        long iteration = clock.ElapsedMilliseconds;
                        Pose sample;
                        lock (gate) sample = local;
                        bool archaeology = sample.Avatar == AvatarKind.Archaeologist;
                        frame.Position = 0;
                        // Older readers treat a nonzero byte as true and render Scout for this variant.
                        output.Write((byte)(sample.Available ? (archaeology ? 3 : 1) : 0));
                        output.Write(sample.X); output.Write(sample.Y); output.Write(sample.Z);
                        output.Write(sample.Yaw);
                        output.Write(sample.Scene);
                        output.Write((byte)(archaeology ? AvatarKind.Scout : sample.Avatar));
                        output.Write(sample.UsesGameModel);
                        if (worldProtocol != 0)
                        {
                            output.Write(host ? sample.WorldState : (ushort)0);
                            output.Write(host ? (byte)0 : sample.WorldRequest);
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
                        lock (gate) { if (sent < int.MaxValue) sent++; }
                        int remaining = interval - (int)(clock.ElapsedMilliseconds - iteration);
                        if (remaining > 0) Thread.Sleep(remaining);
                    }
                }
                catch (SocketException) { }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
                finally { peer.Close(); }
            }
        }

        void ReceivePoses(BinaryReader input)
        {
            Pose baseline = default(Pose);
            while (!stopped)
            {
                var status = input.ReadByte();
                var value = new Pose {
                    Available = (status & 1) != 0, X = input.ReadSingle(), Y = input.ReadSingle(), Z = input.ReadSingle(),
                    Yaw = input.ReadSingle(), Scene = input.ReadUInt64(), Avatar = (AvatarKind)input.ReadByte(),
                    UsesGameModel = input.ReadBoolean(),
                };
                if (worldProtocol != 0)
                {
                    value.WorldState = input.ReadUInt16();
                    value.WorldRequest = input.ReadByte();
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

        public void Dispose()
        {
            lock (gate)
            {
                stopped = true;
                if (connection != null) connection.Close();
                if (listener != null) listener.Stop();
            }
        }
    }
}
