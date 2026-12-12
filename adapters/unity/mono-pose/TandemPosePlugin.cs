using System;
using System.Net;
using BepInEx;
using BepInEx.Configuration;
using Tandem.Hud;
using UnityEngine;

namespace Tandem.MonoAdapter
{
    [BepInPlugin("org.tandem.pose", "Tandem Pose", "1.0.0")]
    public sealed class TandemPose : BaseUnityPlugin
    {
        PoseLink link;
        Pose remote;
        bool host;
        bool online;
        float nextLog;
        ConfigEntry<HudCorner> corner;
        ConfigEntry<HudPalette> palette;
        ConfigEntry<HudSize> size;
        ConfigEntry<HudLanguage> language;

        void Awake()
        {
            foreach (var argument in Environment.GetCommandLineArgs())
            {
                const string hostFlag = "--tandem-pose-host=";
                const string joinFlag = "--tandem-pose-join=";
                host = argument.StartsWith(hostFlag, StringComparison.Ordinal);
                if (!host && !argument.StartsWith(joinFlag, StringComparison.Ordinal)) continue;
                var address = argument.Substring(host ? hostFlag.Length : joinFlag.Length).Split(':');
                IPAddress ip;
                int port;
                if (address.Length != 2 || !IPAddress.TryParse(address[0], out ip) || !PoseLink.PrivateAddress(ip)
                    || !int.TryParse(address[1], out port) || port != 27887) break;
                link = new PoseLink(new IPEndPoint(ip, port), Recipe.Build, host, Recipe.Hz);
                corner = Config.Bind("Interface", "SessionBadgeCorner", HudCorner.BottomRight);
                palette = Config.Bind("Interface", "SessionBadgePalette", HudPalette.Neon);
                size = Config.Bind("Interface", "SessionBadgeSize", HudSize.Normal);
                language = Config.Bind("Interface", "SessionBadgeLanguage", HudLanguage.Portuguese);
                link.Start();
                Logger.LogInfo("Tandem Pose loaded");
                break;
            }
        }

        void Update()
        {
            if (link == null) return;
            Camera camera = Camera.main;
            if (camera != null)
            {
                Transform point = camera.transform;
                if (Recipe.PlayerTag)
                {
                    try
                    {
                        GameObject player = GameObject.FindWithTag("Player");
                        if (player != null) point = player.transform;
                    }
                    catch (UnityException) { }
                }
                Vector3 p = point.position;
                link.Publish(new Pose { Available = Pose.Valid(p.x) && Pose.Valid(p.y) && Pose.Valid(p.z), X = p.x, Y = p.y, Z = p.z });
            }
            else link.Publish(default(Pose));
            bool movement;
            int sent, received;
            remote = link.Read(out online, out movement, out sent, out received);
            if (Time.realtimeSinceStartup < nextLog) return;
            nextLog = Time.realtimeSinceStartup + 2f;
            Logger.LogInfo("[STATE] role=" + (host ? "Host" : "Client") + " transport=Direct players=" + (online ? "2" : "1")
                + " peers=" + (online ? "Anfitriao#0,Convidado#1" : host ? "Anfitriao#0" : "")
                + " sent=" + sent + " recv=" + received + " | proof: movementRx=" + (movement ? "1" : "0"));
        }

        void OnGUI()
        {
            if (link == null || Event.current.type != EventType.Repaint) return;
            DrawStatus();
            if (!remote.Available) return;
            var camera = Camera.main;
            if (camera == null) return;
            var point = camera.WorldToScreenPoint(new Vector3(remote.X, remote.Y + 0.18f, remote.Z));
            if (point.z <= 0 || point.x < 54 || point.x > Screen.width - 54 || point.y < 18 || point.y > Screen.height - 18) return;
            var color = GUI.contentColor;
            try
            {
                GUI.contentColor = Recipe.Amber ? new Color(1f, .82f, .42f) : new Color(.46f, 1f, .87f);
                GUI.Box(new Rect(point.x - 52, Screen.height - point.y - 11, 104, 22),
                    language.Value == HudLanguage.English ? "Other player" : "Outra pessoa");
            }
            finally { GUI.contentColor = color; }
        }

        void DrawStatus()
        {
            var phase = online ? SessionPhase.Connected : host ? SessionPhase.Hosting : SessionPhase.Connecting;
            var content = SessionHud.Present(phase, online ? 2 : 1, null, language.Value);
            float scale = Mathf.Max(.75f, Screen.height / 1080f) * SessionHud.SizeScale(size.Value);
            var safe = Screen.safeArea;
            var insets = new HudInsets(safe.xMin / scale, (Screen.height - safe.yMax) / scale,
                (Screen.width - safe.xMax) / scale, safe.yMin / scale);
            var placement = SessionHud.Place(corner.Value, Screen.width / scale, Screen.height / scale,
                SessionHud.BadgeWidth, SessionHud.BadgeHeight, insets);
            if (!content.HasValue || !placement.HasValue) return;
            var status = content.Value;
            var bounds = placement.Value;
            var colors = SessionHud.Colors(palette.Value);
            var savedMatrix = GUI.matrix;
            var savedColor = GUI.contentColor;
            var savedBackground = GUI.backgroundColor;
            try
            {
                GUI.matrix = Matrix4x4.Scale(new Vector3(scale, scale, 1f));
                GUI.backgroundColor = Rgb(colors.Background);
                GUI.Box(new Rect(bounds.X, bounds.Y, bounds.Width, bounds.Height), "");
                GUI.contentColor = Rgb(status.Tone == HudTone.Waiting ? colors.Waiting : colors.Connected);
                GUI.Label(new Rect(bounds.X + 10, bounds.Y + 4, bounds.Width - 20, 22), status.Title);
                GUI.contentColor = Color.white;
                GUI.Label(new Rect(bounds.X + 10, bounds.Y + 24, bounds.Width - 20, 22), status.Detail);
            }
            finally { GUI.matrix = savedMatrix; GUI.contentColor = savedColor; GUI.backgroundColor = savedBackground; }
        }

        static Color Rgb(uint value) => new Color(((value >> 16) & 255) / 255f, ((value >> 8) & 255) / 255f, (value & 255) / 255f);

        void OnDestroy() { if (link != null) link.Dispose(); }
    }
}
