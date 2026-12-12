using System;
using System.Diagnostics;
using System.Net;
using System.Threading;
using Tandem.MonoAdapter;

if (args.Length != 2 || !int.TryParse(args[1], out int port))
    throw new ArgumentException("Expected role and test port");
bool host = args[0] == "host";
bool wrongBuild = args[0] == "wrong-build";
var identity = new byte[32];
if (wrongBuild) identity[0] = 1;
using var link = new PoseLink(new IPEndPoint(IPAddress.Loopback, port), identity, host, 20);
if (!PoseLink.PrivateAddress(IPAddress.Loopback) || PoseLink.PrivateAddress(IPAddress.Parse("8.8.8.8")))
    throw new InvalidOperationException("Private address boundary");
link.Start();
var clock = Stopwatch.StartNew();
while (clock.ElapsedMilliseconds < (wrongBuild ? 1500 : 7500))
{
    link.Publish(new Pose { Available = true, X = (host ? 100 : 200) + (clock.ElapsedMilliseconds < 1200 ? 0 : 5) });
    var received = link.Read(out bool online, out bool moved, out int sent, out int packets);
    if (wrongBuild && online) throw new InvalidOperationException("Wrong build accepted");
    if (!wrongBuild && online && moved && received.Available && received.X == (host ? 205 : 105) && sent >= 2 && packets >= 2)
    {
        Thread.Sleep(800);
        Console.WriteLine((host ? "Host" : "Guest") + " received remote movement.");
        return;
    }
    Thread.Sleep(25);
}
if (!wrongBuild) throw new InvalidOperationException("The other process did not report movement");
Console.WriteLine("Mismatching build rejected.");
