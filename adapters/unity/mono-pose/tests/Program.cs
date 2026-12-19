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
if (timeline.Delay <= 55 || timeline.Delay > 150)
    throw new InvalidOperationException("Jitter buffer must adapt within the delay budget");
var interpolated = timeline.Sample(timeline.Delay + 40);
if (interpolated.X != 1.5f || interpolated.Yaw != 360f)
    throw new InvalidOperationException("Irregularly spaced poses did not interpolate across the shortest turn");
if (timeline.Sample(600).Available) throw new InvalidOperationException("Stale avatar was still visible");
timeline.Add(new Pose { Available = true, Scene = 2, X = 20 }, 610);
if (timeline.Sample(610).X != 20) throw new InvalidOperationException("Scene changes must start a fresh timeline");
timeline.Clear();
if (timeline.Sample(610).Available) throw new InvalidOperationException("Disconnected avatar was still visible");
var smooth = new PoseBuffer(33);
for (int i = 0; i < 80; i++)
    smooth.Add(new Pose { Available = true, Scene = 1, X = i * .1f }, i * 33);
if (smooth.Delay > 37 || smooth.Sample(79 * 33 + 80).X > 8.021f)
    throw new InvalidOperationException("Stable LAN interpolation budget exceeded");
Console.WriteLine($"Stable 30 Hz interpolation delay {smooth.Delay:F1} ms");
var guard = new WorldAuthority();
guard.Reset();
var attempt = new Pose { Available = true, WorldEpoch = guard.Epoch, ActionId = 1, WorldRequest = 101 };
int applied = 0;
bool Apply(Pose _) { applied++; return true; }
for (int retry = 0; retry < 120; retry++) guard.Process(attempt, 0, false, Apply);
if (applied != 1 || guard.Outcome != ActionOutcome.Applied) throw new InvalidOperationException("Repeated effect");
attempt.ActionId = 2;
if (guard.Process(attempt, .05f, false, Apply) || guard.Last != 1) throw new InvalidOperationException("Premature receipt");
if (!guard.Process(attempt, .12f, false, Apply) || applied != 2) throw new InvalidOperationException("Retry lost");
attempt.ActionId = 3;
if (!guard.Process(attempt, .22f, true, Apply) || guard.Outcome != ActionOutcome.Rejected || applied != 2)
    throw new InvalidOperationException("Read-only guest");
attempt.ActionId = 4;
if (!guard.Process(attempt, .32f, false, _ => false) || guard.Outcome != ActionOutcome.Rejected
    || guard.Process(attempt, .5f, false, Apply)) throw new InvalidOperationException("Rejected action replayed");
guard.Reset();
if (guard.Process(attempt, 1, false, Apply)) throw new InvalidOperationException("Previous world replayed");
attempt.WorldEpoch = guard.Epoch;
if (!guard.Process(attempt, 1, false, Apply)) throw new InvalidOperationException("New connection rejected");
var timing = new TimingWindow();
for (int i = 1; i <= 100; i++) timing.Add(i);
if (!timing.Fields("test").Contains("testP95Ms=95")) throw new InvalidOperationException("p95");
if (new ObjectPoint { Id = 4097 }.Valid() || new ObjectPoint { X = float.NaN }.Valid())
    throw new InvalidOperationException("Invalid object position accepted");
var slots = new byte[WorldAuthority.Bytes];
slots[0] = 1;
slots[slots.Length - 1] = 128;
if (!WorldAuthority.Contains(slots, 0) || !WorldAuthority.Contains(slots, 4095)
    || WorldAuthority.Contains(slots, 1) || WorldAuthority.Contains(slots, 4096))
    throw new InvalidOperationException("Placement index outside the verified map");
if (args[0] == "access")
{
    var loopback = new IPEndPoint(IPAddress.Loopback, port);
    using var server = new PoseLink(loopback, new byte[32], true, 30, 1, true, true, true);
    using var client = new PoseLink(loopback, new byte[32], false, 30, 1, true, true, true);
    server.Publish(new Pose { Available = true, Scene = 1 });
    client.Publish(new Pose { Available = true, Scene = 1 });
    server.Start();
    client.Start();
    int Request()
    {
        int id = 0;
        if (!SpinWait.SpinUntil(() => server.Pending(out id) != null, 5000)) throw new Exception("No request");
        return id;
    }
    int expired = Request();
    if (server.ReadWorld().Available || client.ReadWorld().Available) throw new Exception("Data before approval");
    Thread.Sleep(30500);
    if (server.Approve(expired)) throw new Exception("Expired approval");
    if (!server.Approve(Request()) || !SpinWait.SpinUntil(() => client.ReadWorld().Available, 3000))
        throw new Exception("No approved connection");
    server.Revoke();
    Thread.Sleep(900);
    if (!server.Closed || server.ReadWorld().Available || client.ReadWorld().Available || server.Pending(out _) != null)
        throw new Exception("Revoked access reopened");
    server.Reopen();
    int rejected = Request();
    server.Revoke();
    server.Reopen();
    if (server.Approve(rejected) || !server.Approve(Request()) || !SpinWait.SpinUntil(() => server.ReadWorld().Available, 3000))
        throw new Exception("Reconnect must require fresh approval");
    Console.WriteLine("Expiry, revocation, denial and reconnection passed.");
    return;
}

bool host = args[0].StartsWith("host", StringComparison.Ordinal);
bool sceneTest = args[0].EndsWith("-scene", StringComparison.Ordinal);
bool wrongBuild = args[0] == "wrong-build" || args[0] == "wrong-key";
// Invalid peers must use the same protocol to exercise the build and invitation checks.
bool museum = wrongBuild || args[0].Contains("museum", StringComparison.Ordinal);
var identity = new byte[32];
if (args[0] == "wrong-build") identity[0] = 1;
var invitation = new byte[32];
if (args[0] == "wrong-key") invitation[0] = 1;
using var link = new PoseLink(new IPEndPoint(IPAddress.Loopback, port), identity, host, host ? 30 : 15, museum ? 1 : 0, true, true, true, invitation, DateTime.UtcNow.AddMinutes(1).Ticks);
if (!PoseLink.PrivateAddress(IPAddress.Loopback) || PoseLink.PrivateAddress(IPAddress.Parse("8.8.8.8")))
    throw new InvalidOperationException("Private address boundary");
link.Start();
var clock = Stopwatch.StartNew();
// dotnet can start the two processes seconds apart on a busy runner.
// Start the scene and movement phases from observations of the peer.
long? differentSince = null;
long? initialPoseAt = null;
long? connectedAt = null;
while (clock.ElapsedMilliseconds < (wrongBuild ? 1500 : 15000))
{
    if (host && link.Pending(out int ticket) != null)
    {
        if (link.Approve(ticket - 1)) throw new InvalidOperationException("Stale authorization");
        if (link.ReadWorld().Available || !link.Approve(ticket)) throw new InvalidOperationException("Approval failed");
    }
    long now = clock.ElapsedMilliseconds;
    if (connectedAt.HasValue && now - connectedAt.Value >= 7500) break;
    bool waitingForScene = !differentSince.HasValue || now - differentSince.Value < 1200;
    var scene = sceneTest && !host && waitingForScene ? 2UL : 1UL;
    bool move = initialPoseAt.HasValue && now - initialPoseAt.Value >= 1300;
    var objects = new ObjectPoint[host ? ObjectPoint.Batch : 1];
    objects[0] = new ObjectPoint { Id = 25, X = host ? 8.5f : 10 };
    link.Publish(new Pose { Available = true, Scene = scene, Avatar = host ? AvatarKind.Robot : AvatarKind.Archaeologist,
        UsesGameModel = host, Yaw = host ? 45f : 135f, X = (host ? 100 : 200) + (move ? 5 : 0),
        WorldStopped = museum, WorldState = host ? (ushort)4 : (ushort)0, WorldRequest = host ? (ushort)0 : (ushort)1101,
        Objects = objects, ActionId = 3, WorldEpoch = 12, ObjectMap = 87, Inventory = slots, Placed = host ? slots : null,
        Outfit = host ? (ushort)0 : (ushort)1536, Emote = host ? (byte)1 : (byte)2, EmoteId = 99 });
    var received = link.Read(out bool online, out bool moved, out SceneState comparison, out int sent, out int packets);
    if (online) connectedAt ??= now;
    if (comparison == SceneState.Different)
    {
        if (received.Available || moved || link.ReadWorld().Available || link.ReadSignals().Emote != 0)
            throw new InvalidOperationException("Remote avatar or interaction escaped the scene boundary");
        differentSince ??= now;
    }
    if (online && comparison == SceneState.Same && received.Available && received.X == (host ? 200 : 100))
        initialPoseAt ??= now;
    if (wrongBuild && online) throw new InvalidOperationException("Wrong build accepted");
    if (!wrongBuild && online && move && moved && received.Available && received.X == (host ? 205 : 105) && sent >= 2 && packets >= 2)
    {
        if (comparison != SceneState.Same || (sceneTest && !differentSince.HasValue)) throw new InvalidOperationException("Scene match was not verified");
        if (received.Avatar != (host ? AvatarKind.Archaeologist : AvatarKind.Robot) || received.UsesGameModel == host
            || received.Yaw != (host ? 135f : 45f)) throw new InvalidOperationException("Remote avatar identity was not preserved");
        var world = link.ReadWorld();
        if (museum && (!world.WorldStopped || !world.Available || world.WorldState != (host ? 0 : 4) || world.WorldRequest != (host ? 1101 : 0)
            || world.ActionId != 3 || world.WorldEpoch != 12 || world.ObjectMap != 87
            || world.Objects[0].Id != 25 || world.Objects[0].X != (host ? 10 : 8.5f)
            || !WorldAuthority.Contains(world.Inventory, 4095)
            || WorldAuthority.Contains(world.Placed, 4095) != !host))
            throw new InvalidOperationException("Authoritative museum state was not exchanged");
        if (received.Outfit != (host ? 1536 : 0) || link.ReadSignals().Emote != (host ? 2 : 1))
            throw new InvalidOperationException("Outfit or emote was not synchronized");
        if (!link.Metrics().Contains("rttP95Ms=") || !link.Metrics().Contains("jitterMs=")) throw new InvalidOperationException("Missing timing");
        Thread.Sleep(800);
        Console.WriteLine((host ? "Host" : "Guest") + " received remote movement.");
        return;
    }
    Thread.Sleep(25);
}
if (!wrongBuild) throw new InvalidOperationException(
    $"{args[0]} did not receive movement (connected={connectedAt.HasValue}, different={differentSince.HasValue}, initial={initialPoseAt.HasValue})");
Console.WriteLine($"{args[0]} rejected.");
