using System;
using System.Net;
using BepInEx;
using BepInEx.Configuration;
using Tandem.Hud;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Tandem.MonoAdapter
{
    internal abstract class SessionWorld : IDisposable
    {
        public abstract int ProtocolOffset { get; }
        public abstract void Reset();
        public virtual string Notice { get { return null; } }
        public virtual bool Synchronized { get { return false; } }
        public virtual string Metrics { get { return ""; } }
        public abstract void Update(ref Pose local, Pose peer, Scene scene);
        public abstract void Stop();
        public abstract void Dispose();
    }

    [BepInPlugin("org.tandem.pose", "Tandem Pose", "1.9.0")]
    public sealed class TandemPose : BaseUnityPlugin
    {
        PoseLink link;
        int displayedTicket;
        readonly PoseAvatar avatar = new PoseAvatar();
        Transform player;
        bool reusable;
        bool playerTagAvailable = true;
        AvatarKind fallback;
        bool forceAvatar;
        ushort outfit;
        SceneState sceneMatch;
        Scene activeScene;
        bool sceneKnown;
        ulong sceneId;
        float nextModelSearch;
        bool host;
        bool online, ready, peerReady;
        byte emote, peerEmote;
        uint emoteId, peerEmoteId;
        float emoteUntil, peerEmoteUntil;
        byte ping, peerPing;
        uint pingId, peerPingId;
        Vector3 pingPoint, peerPingPoint;
        float pingUntil, peerPingUntil, nextPing;
        SessionWorld world;
        bool worldStopped, disposable;
        void StopWorld()
        {
            if (worldStopped) return;
            worldStopped = true;
            try { world.Stop(); }
            catch (Exception) { Application.Quit(1); }
        }
        float nextLog;
        ConfigEntry<HudCorner> corner;
        ConfigEntry<HudPalette> palette;
        ConfigEntry<HudSize> size;
        ConfigEntry<HudLanguage> language;

        void Awake()
        {
            var args = Environment.GetCommandLineArgs();
            foreach (var argument in args)
            {
                const string custom = "--tandem-outfit=";
                ushort code;
                if (argument.StartsWith(custom, StringComparison.Ordinal)
                    && ushort.TryParse(argument.Substring(custom.Length), out code) && code >= 1 && code <= 1536)
                {
                    outfit = code;
                    forceAvatar = true;
                }
                if (argument == "--tandem-avatar=robot") fallback = AvatarKind.Robot;
                if (argument == "--tandem-avatar=orb") fallback = AvatarKind.Orb;
                if (argument == "--tandem-avatar=archaeologist") fallback = AvatarKind.Archaeologist;
                if (argument == "--tandem-avatar-mode=forced") forceAvatar = true;
            }
            foreach (var argument in args)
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
                string token = Environment.GetEnvironmentVariable("TANDEM_SESSION_PROOF");
                Environment.SetEnvironmentVariable("TANDEM_SESSION_PROOF", null);
                long expires;
                var fields = (token ?? "").Split('.');
                if (fields.Length != 2 || fields[0].Length != 44 || !long.TryParse(fields[1], out expires)
                    || expires <= DateTime.UtcNow.Ticks || expires > DateTime.UtcNow.AddHours(5).Ticks)
                {
                    Logger.LogError("Tandem invitation missing or expired");
                    Application.Quit(1);
                    return;
                }
                byte[] secret;
                try { secret = Convert.FromBase64String(fields[0]); }
                catch (FormatException) { Application.Quit(1); return; }
                if (secret.Length != 32) { Application.Quit(1); return; }
                disposable = !host || Array.IndexOf(Environment.GetCommandLineArgs(), "--tandem-disposable-save") >= 0;
                try { world = Recipe.OpenWorld(host, message => Logger.LogInfo(message)); }
                catch (Exception error)
                {
                    Logger.LogError("Tandem world setup failed: " + error.GetType().Name);
                    Application.Quit(1);
                    return;
                }
                link = new PoseLink(new IPEndPoint(ip, port), Recipe.Build, host, Recipe.Hz,
                    world != null ? world.ProtocolOffset : 0, true, true, true, secret, expires);
                Array.Clear(secret, 0, secret.Length);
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
            var scene = SceneManager.GetActiveScene();
            if (!sceneKnown || !scene.Equals(activeScene))
            {
                activeScene = scene;
                sceneKnown = true;
                sceneId = SceneId(scene);
                player = null;
                reusable = false;
                nextModelSearch = 0;
                ping = peerPing = 0;
                emote = peerEmote = 0;
                peerEmoteId = 0;
                peerPingId = 0;
                avatar.Dispose();
                if (world != null && !worldStopped) world.Reset();
            }
            var camera = Camera.main;
            if (Time.realtimeSinceStartup >= nextModelSearch)
            {
                nextModelSearch = Time.realtimeSinceStartup + 1f;
                if (player == null && playerTagAvailable)
                {
                    try
                    {
                        var found = GameObject.FindWithTag("Player");
                        if (found != null) player = found.transform;
                    }
                    catch (UnityException) { playerTagAvailable = false; }
                }
                if (player == null && camera != null)
                {
                    var controller = camera.GetComponentInParent<CharacterController>();
                    if (controller != null) player = controller.transform;
                }
                reusable = player != null && PoseAvatar.CanReuse(player);
            }
            var modelAvailable = player != null && reusable;
            var actor = player != null && (Recipe.PlayerTag || modelAvailable) ? player : null;
            var local = default(Pose);
            if (sceneId != 0 && (actor != null || camera != null))
            {
                var point = actor != null ? actor : camera.transform;
                bool useVisual = modelAvailable && !forceAvatar;
                var p = useVisual ? point.position : AvatarFeet(point, actor != null);
                float yaw = point.eulerAngles.y;
                if (Pose.Valid(p.x) && Pose.Valid(p.y) && Pose.Valid(p.z) && Pose.Valid(yaw))
                    local = new Pose { Available = true, X = p.x, Y = p.y, Z = p.z, Yaw = yaw, Scene = sceneId,
                        Avatar = fallback, Outfit = outfit, UsesGameModel = useVisual };
            }
            if (world != null && local.Available && !worldStopped)
            {
                try
                {
                    var peer = link.ReadWorld();
                    if (peer.WorldStopped) StopWorld();
                    else world.Update(ref local, peer.Scene == local.Scene ? peer : default(Pose), scene);
                }
                catch (Exception error)
                {
                    Logger.LogError("Tandem world interaction failed: " + error.GetType().Name);
                    StopWorld();
                }
            }
            local.WorldStopped = worldStopped;
            if (worldStopped) { local.WorldRequest = 0; local.WorldEpoch = 0; }
            local.Ready = ready;
            if (Time.unscaledTime < emoteUntil)
            {
                local.Emote = emote;
                local.EmoteId = emoteId;
            }
            if (local.Available && Time.unscaledTime < pingUntil)
            {
                local.Ping = ping; local.PingId = pingId;
                local.PingX = pingPoint.x; local.PingY = pingPoint.y; local.PingZ = pingPoint.z;
            }
            link.Publish(local);
            var signals = link.ReadSignals();
            peerReady = signals.Ready;
            if (signals.Emote != 0 && signals.EmoteId != peerEmoteId)
            {
                peerEmote = signals.Emote;
                peerEmoteId = signals.EmoteId;
                peerEmoteUntil = Time.unscaledTime + 2f;
            }
            if (signals.Emote == 0) peerEmote = 0;
            if (signals.Ping != 0 && signals.PingId != peerPingId)
            {
                peerPing = signals.Ping;
                peerPingId = signals.PingId;
                peerPingPoint = new Vector3(signals.PingX, signals.PingY, signals.PingZ);
                peerPingUntil = Time.unscaledTime + 5f;
            }
            if (signals.Ping == 0) peerPing = 0;
            bool movement;
            int sent, received;
            var remote = link.Read(out online, out movement, out sceneMatch, out sent, out received);
            if (!online) peerPingId = 0;
            if (!online) peerEmoteId = 0;
            avatar.Show(remote, modelAvailable ? player : null, Time.unscaledTime < peerEmoteUntil ? peerEmote : (byte)0);
            if (Time.realtimeSinceStartup < nextLog) return;
            nextLog = Time.realtimeSinceStartup + 1f;
            Logger.LogInfo("[STATE] role=" + (host ? "Host" : "Client") + " transport=Direct players=" + (online ? "2" : "1")
                + " peers=" + (online ? "Anfitriao#0,Convidado#1" : host ? "Anfitriao#0" : "")
                + " sent=" + sent + " recv=" + received + link.Metrics()
                + (online && world != null ? world.Metrics : "") + " | proof: movementRx=" + (movement ? "1" : "0")
                + " scene=" + (sceneMatch == SceneState.Same ? "same" : sceneMatch == SceneState.Different ? "different" : "unknown")
                + " world=" + (world == null ? "none" : worldStopped ? "paused" : sceneMatch != SceneState.Same
                    || !world.Synchronized ? "syncing" : "ready")
                + " save=" + (world == null ? "unknown" : disposable ? "isolated" : "host")
                + " access=" + (link.Closed ? "closed" : "open"));
        }

        static Vector3 AvatarFeet(Transform point, bool actorAnchor)
        {
            var controller = point.GetComponentInParent<CharacterController>();
            if (controller != null && controller.enabled)
            {
                var bounds = controller.bounds;
                return new Vector3(bounds.center.x, bounds.min.y, bounds.center.z);
            }
            var feet = point.position - (actorAnchor ? Vector3.zero : Vector3.up * 1.55f);
            RaycastHit hit;
            if (Physics.Raycast(feet + Vector3.up * .28f, Vector3.down, out hit, .56f,
                Physics.DefaultRaycastLayers, QueryTriggerInteraction.Ignore)
                && hit.normal.y >= .55f && !hit.transform.IsChildOf(point))
                feet.y = hit.point.y;
            return feet;
        }

        static ulong SceneId(Scene scene)
        {
            if (!scene.IsValid() || !scene.isLoaded) return 0;
            var path = scene.path;
            if (string.IsNullOrEmpty(path) && scene.buildIndex >= 0) path = scene.buildIndex + ":" + scene.name;
            if (string.IsNullOrEmpty(path)) return 0;
            ulong key = 14695981039346656037UL;
            foreach (char character in path) key = unchecked((key ^ character) * 1099511628211UL);
            return key == 0 ? 1UL : key;
        }

        void OnGUI()
        {
            if (link == null) return;
            if (Event.current.type == EventType.KeyDown)
            {
                var key = Event.current.keyCode;
                if (host && Event.current.shift && key == KeyCode.F2 && displayedTicket != 0)
                {
                    link.Approve(displayedTicket);
                    displayedTicket = 0;
                    Event.current.Use();
                }
                else if (host && Event.current.shift && key == KeyCode.F3 && !link.Closed)
                {
                    link.Revoke();
                    Event.current.Use();
                }

                else if (key == KeyCode.F5 || key == KeyCode.F6)
                {
                    if (!Event.current.shift || !online || sceneId == 0 || Time.unscaledTime < emoteUntil) return;
                    emote = key == KeyCode.F5 ? (byte)1 : (byte)2;
                    if (++emoteId == 0) ++emoteId;
                    emoteUntil = Time.unscaledTime + 2f;
                    Event.current.Use();
                }
                else if (key == KeyCode.F7) { ready = !ready; Event.current.Use(); }
                else if ((int)key >= (int)KeyCode.F8 && (int)key <= (int)KeyCode.F10 && Time.unscaledTime >= nextPing)
                {
                    var camera = Camera.main;
                    if (camera == null || sceneId == 0) return;
                    var ray = camera.ViewportPointToRay(new Vector3(.5f, .5f));
                    RaycastHit hit;
                    var target = Physics.Raycast(ray, out hit, 35f, Physics.DefaultRaycastLayers,
                        QueryTriggerInteraction.Ignore) ? hit.point : ray.GetPoint(10f);
                    if (!Pose.Valid(target.x) || !Pose.Valid(target.y) || !Pose.Valid(target.z)) return;
                    pingPoint = target;
                    ping = (byte)(1 + (int)key - (int)KeyCode.F8);
                    if (++pingId == 0) ++pingId;
                    nextPing = Time.unscaledTime + 1f;
                    pingUntil = Time.unscaledTime + 5f;
                    Event.current.Use();
                }
                return;
            }
            if (Event.current.type != EventType.Repaint) return;
            DrawStatus();
            int id;
            string address = link.Pending(out id);
            displayedTicket = address == null ? 0 : id;
            bool english = language.Value == HudLanguage.English;
            string notice = address != null ? address + (english ? "   Shift+F2 Allow   Shift+F3 Deny" : "   Shift+F2 Aceitar   Shift+F3 Recusar")
                : link.Closed ? (english ? "Invitation revoked · Restart session" : "Convite revogado · Reinicie a sessão")
                : worldStopped ? (english ? "World paused · Reconnect both players" : "Mundo pausado · Reconecte os dois jogadores")
                : world == null || !online || corner.Value == HudCorner.Off ? null : world.Notice;
            if (notice != null) GUI.Box(new Rect((Screen.width - 400) / 2, 12, 400, 28), notice);
            if (corner.Value == HudCorner.Off || peerPing == 0 || Time.unscaledTime >= peerPingUntil) return;
            var view = Camera.main;
            if (view == null) return;
            var point = view.WorldToScreenPoint(peerPingPoint);
            if (point.z <= 0 || point.x < 0 || point.x > Screen.width || point.y < 0 || point.y > Screen.height) return;
            string caption = language.Value == HudLanguage.English
                ? peerPing == 1 ? "Come here" : peerPing == 2 ? "Look here" : "Need help"
                : peerPing == 1 ? "Vem aqui" : peerPing == 2 ? "Olha isso" : "Preciso de ajuda";
            GUI.Box(new Rect(Mathf.Clamp(point.x - 72, 0, Screen.width - 144),
                Mathf.Clamp(Screen.height - point.y - 32, 0, Screen.height - 28), 144, 28), caption);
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
                string detail = sceneMatch == SceneState.Different
                    ? (language.Value == HudLanguage.English ? "Player in another scene" : "Jogador em outra cena")
                    : online ? (language.Value == HudLanguage.English ? "Ready " : "Prontos ")
                        + ((ready ? 1 : 0) + (peerReady ? 1 : 0)) + "/2 · F7" : status.Detail;
                GUI.Label(new Rect(bounds.X + 10, bounds.Y + 24, bounds.Width - 20, 22), detail);
            }
            finally { GUI.matrix = savedMatrix; GUI.contentColor = savedColor; GUI.backgroundColor = savedBackground; }
        }

        static Color Rgb(uint value) => new Color(((value >> 16) & 255) / 255f, ((value >> 8) & 255) / 255f, (value & 255) / 255f);

        void OnDestroy()
        {
            if (link != null) link.Dispose();
            if (world != null) world.Dispose();
            avatar.Dispose();
        }
    }

}
