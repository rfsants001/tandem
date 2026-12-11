using System;
using Tandem.Hud;

static void Check(bool condition, string name)
{
    if (!condition) throw new InvalidOperationException(name);
}

Check(SessionHud.Present(SessionPhase.Offline, 0, null) == null, "Hide offline status");
var host = SessionHud.Present(SessionPhase.Hosting, 1, null).Value;
Check(host.Title == "Aguardando jogador" && host.Detail == "1 jogador conectado", "Single-player host");
var connected = SessionHud.Present(SessionPhase.Connected, 2, 42).Value;
Check(connected.Tone == HudTone.Connected && connected.Detail == "2 jogadores conectados · 42 ms", "Connected pair with RTT");
var noMeasurement = SessionHud.Present(SessionPhase.Connected, 2, -1, HudLanguage.English).Value;
Check(noMeasurement.Detail == "2 players connected", "Omit unmeasured RTT");
Check(SessionHud.Present(SessionPhase.Reconnecting, 2, 42).Value.Title == "Tentando reconectar", "Stale count hidden when reconnecting");

var safe = new HudInsets(20, 30, 40, 50);
var badge = SessionHud.Place(HudCorner.BottomRight, 640, 400, 258, 50, safe).Value;
var notice = SessionHud.Place(HudCorner.BottomRight, 640, 400, 258, 40, safe, 56).Value;
Check(badge.X + badge.Width == 584 && badge.Y + badge.Height == 334, "Keep bottom-right inset");
Check(notice.Y + notice.Height == badge.Y - 6, "Stack notice without overlapping badge");
var top = SessionHud.Place(HudCorner.TopLeft, 640, 400, 258, 50, safe).Value;
Check(top.X == 36 && top.Y == 46, "Keep top-left inset");
Check(SessionHud.Place(HudCorner.Off, 640, 400, 258, 50) == null, "Honor disabled HUD");
Check(SessionHud.Place(HudCorner.TopRight, 640, 120, 258, 50, offset: 56) == null, "Hide if stacked items will not fit");

Check(SessionHud.CompactNotice(" ") == "", "Suppress blank notices");
var compact = SessionHud.CompactNotice(new string('x', 171) + "💡" + new string('y', 40));
Check(compact.Length == 174 && compact.EndsWith("x...", StringComparison.Ordinal), "Truncate without splitting surrogate pairs");
Console.WriteLine("Shared HUD checks passed.");
