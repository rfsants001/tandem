using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;

namespace Tandem.MonoAdapter
{
    internal struct Pose
    {
        public bool Available;
        public float X, Y, Z;

        public static bool Valid(float value)
        {
            return !float.IsInfinity(value) && !float.IsNaN(value) && Math.Abs(value) <= 1000000;
        }
    }

    internal sealed class PoseLink : IDisposable
    {
        const int Protocol = 0x54445031;
        readonly object gate = new object();
        readonly IPEndPoint endpoint;
        readonly byte[] build;
        readonly bool host;
        readonly int interval;
        volatile bool stopped;
        TcpListener listener;
        TcpClient connection;
        Pose local, remote;
        bool connected, observedMovement;
        int sent, received;

        public PoseLink(IPEndPoint endpoint, byte[] build, bool host, int hz)
        {
            this.endpoint = endpoint;
            this.build = build;
            this.host = host;
            interval = 1000 / hz;
        }

        public void Start()
        {
            new Thread(Run) { IsBackground = true, Name = "Tandem pose" }.Start();
        }

        public void Publish(Pose value) { lock (gate) local = value; }

        public Pose Read(out bool online, out bool movement, out int tx, out int rx)
        {
            lock (gate)
            {
                online = connected;
                movement = observedMovement;
                tx = sent;
                rx = received;
                return remote;
            }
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
                        lock (gate) { connected = false; remote = default(Pose); connection = null; }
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
            var output = new BinaryWriter(stream);
            output.Write(Protocol);
            output.Write(build);
            output.Flush();
            if (input.ReadInt32() != Protocol) return;
            var identity = input.ReadBytes(build.Length);
            if (identity.Length != build.Length) return;
            for (var i = 0; i < build.Length; i++) if (identity[i] != build[i]) return;
            lock (gate) { connected = true; observedMovement = false; }
            Pose baseline = default(Pose);
            while (!stopped)
            {
                Pose sample;
                lock (gate) sample = local;
                output.Write(sample.Available);
                output.Write(sample.X); output.Write(sample.Y); output.Write(sample.Z);
                output.Flush();
                var value = new Pose { Available = input.ReadBoolean(), X = input.ReadSingle(), Y = input.ReadSingle(), Z = input.ReadSingle() };
                if (!Pose.Valid(value.X) || !Pose.Valid(value.Y) || !Pose.Valid(value.Z)) return;
                lock (gate)
                {
                    remote = value;
                    if (sent < int.MaxValue) sent++;
                    if (received < int.MaxValue) received++;
                    if (value.Available)
                    {
                        if (!baseline.Available) baseline = value;
                        var x = baseline.X - value.X; var y = baseline.Y - value.Y; var z = baseline.Z - value.Z;
                        if (x * x + y * y + z * z >= 0.0625f) observedMovement = true;
                    }
                }
                Thread.Sleep(interval);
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
