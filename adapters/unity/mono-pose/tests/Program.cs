using System;
using System.Diagnostics;
using System.Net;
using System.Threading;
using Tandem.MonoAdapter;

if (args.Length != 2 || !int.TryParse(args[1], out int port))
    throw new ArgumentException("Expected role and test port");
var timeline = new PoseBuffer(50);
timeline.Add(new Pose { Available = true, Scene = 1, X = 0, Yaw = 350 }, 0);
timeline.Add(new Pose { Available = true, Scene = 1, X = 3, Yaw = 10 }, 80);
if (timeline.Delay <= 75 || timeline.Delay > 150)
    throw new InvalidOperationException("Jitter buffer must adapt within the delay budget");
var interpolated = timeline.Sample(timeline.Delay + 40);
if (interpolated.X != 1.5f || interpolated.Yaw != 360f)
    throw new InvalidOperationException("Irregularly spaced poses did not interpolate across the shortest turn");
if (timeline.Sample(600).Available) throw new InvalidOperationException("Stale avatar was still visible");
timeline.Add(new Pose { Available = true, Scene = 2, X = 20 }, 610);
if (timeline.Sample(610).X != 20) throw new InvalidOperationException("Scene changes must start a fresh timeline");
timeline.Clear();
if (timeline.Sample(610).Available) throw new InvalidOperationException("Disconnected avatar was still visible");
bool host = args[0].StartsWith("host", StringComparison.Ordinal);
bool sceneTest = args[0].EndsWith("-scene", StringComparison.Ordinal);
bool wrongBuild = args[0] == "wrong-build";
bool museum = args[0].Contains("museum", StringComparison.Ordinal);
var identity = new byte[32];
if (wrongBuild) identity[0] = 1;
using var link = new PoseLink(new IPEndPoint(IPAddress.Loopback, port), identity, host, host ? 20 : 15, museum ? 1 : 0);
if (!PoseLink.PrivateAddress(IPAddress.Loopback) || PoseLink.PrivateAddress(IPAddress.Parse("8.8.8.8")))
    throw new InvalidOperationException("Private address boundary");
link.Start();
var clock = Stopwatch.StartNew();
bool mismatchObserved = false;
while (clock.ElapsedMilliseconds < (wrongBuild ? 1500 : 7500))
{
    var scene = sceneTest && !host && clock.ElapsedMilliseconds < 1200 ? 2UL : 1UL;
    link.Publish(new Pose { Available = true, Scene = scene, Avatar = host ? AvatarKind.Robot : AvatarKind.Archaeologist,
        UsesGameModel = host, Yaw = host ? 45f : 135f, X = (host ? 100 : 200) + (clock.ElapsedMilliseconds < 2500 ? 0 : 5),
        WorldState = host ? (ushort)4 : (ushort)0, WorldRequest = host ? (byte)0 : (byte)3 });
    var received = link.Read(out bool online, out bool moved, out SceneState comparison, out int sent, out int packets);
    if (comparison == SceneState.Different)
    {
        if (received.Available || moved || link.ReadWorld().Available)
            throw new InvalidOperationException("Remote avatar or interaction escaped the scene boundary");
        mismatchObserved = true;
    }
    if (wrongBuild && online) throw new InvalidOperationException("Wrong build accepted");
    if (!wrongBuild && online && moved && received.Available && received.X == (host ? 205 : 105) && sent >= 2 && packets >= 2)
    {
        if (comparison != SceneState.Same || (sceneTest && !mismatchObserved)) throw new InvalidOperationException("Scene match was not verified");
        if (received.Avatar != (host ? AvatarKind.Archaeologist : AvatarKind.Robot) || received.UsesGameModel == host
            || received.Yaw != (host ? 135f : 45f)) throw new InvalidOperationException("Remote avatar identity was not preserved");
        var world = link.ReadWorld();
        if (museum && (!world.Available || world.WorldState != (host ? 0 : 4) || world.WorldRequest != (host ? 3 : 0)))
            throw new InvalidOperationException("Authoritative museum state was not exchanged");
        Thread.Sleep(800);
        Console.WriteLine((host ? "Host" : "Guest") + " received remote movement.");
        return;
    }
    Thread.Sleep(25);
}
if (!wrongBuild) throw new InvalidOperationException("The other process did not report movement");
Console.WriteLine("Mismatching build rejected.");
