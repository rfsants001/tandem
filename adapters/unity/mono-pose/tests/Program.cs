using System;
using System.Diagnostics;
using System.Net;
using System.Threading;
using Tandem.MonoAdapter;

if (args.Length != 2 || !int.TryParse(args[1], out int port))
    throw new ArgumentException("Expected role and test port");
bool host = args[0].StartsWith("host", StringComparison.Ordinal);
bool sceneTest = args[0].EndsWith("-scene", StringComparison.Ordinal);
bool wrongBuild = args[0] == "wrong-build";
var identity = new byte[32];
if (wrongBuild) identity[0] = 1;
using var link = new PoseLink(new IPEndPoint(IPAddress.Loopback, port), identity, host, 20);
if (!PoseLink.PrivateAddress(IPAddress.Loopback) || PoseLink.PrivateAddress(IPAddress.Parse("8.8.8.8")))
    throw new InvalidOperationException("Private address boundary");
link.Start();
var clock = Stopwatch.StartNew();
bool mismatchObserved = false;
while (clock.ElapsedMilliseconds < (wrongBuild ? 1500 : 7500))
{
    var scene = sceneTest && !host && clock.ElapsedMilliseconds < 1200 ? 2UL : 1UL;
    link.Publish(new Pose { Available = true, Scene = scene, Avatar = host ? AvatarKind.Robot : AvatarKind.Archaeologist,
        UsesGameModel = host, Yaw = host ? 45f : 135f, X = (host ? 100 : 200) + (clock.ElapsedMilliseconds < 2500 ? 0 : 5) });
    var received = link.Read(out bool online, out bool moved, out SceneState comparison, out int sent, out int packets);
    if (comparison == SceneState.Different)
    {
        if (received.Available || moved) throw new InvalidOperationException("Remote avatar escaped the scene boundary");
        mismatchObserved = true;
    }
    if (wrongBuild && online) throw new InvalidOperationException("Wrong build accepted");
    if (!wrongBuild && online && moved && received.Available && received.X == (host ? 205 : 105) && sent >= 2 && packets >= 2)
    {
        if (comparison != SceneState.Same || (sceneTest && !mismatchObserved)) throw new InvalidOperationException("Scene match was not verified");
        if (received.Avatar != (host ? AvatarKind.Archaeologist : AvatarKind.Robot) || received.UsesGameModel == host
            || received.Yaw != (host ? 135f : 45f)) throw new InvalidOperationException("Remote avatar identity was not preserved");
        Thread.Sleep(800);
        Console.WriteLine((host ? "Host" : "Guest") + " received remote movement.");
        return;
    }
    Thread.Sleep(25);
}
if (!wrongBuild) throw new InvalidOperationException("The other process did not report movement");
Console.WriteLine("Mismatching build rejected.");
