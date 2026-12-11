using System;

namespace Tandem.Hud
{
    public enum SessionPhase { Offline, Connecting, Hosting, Connected, Reconnecting }
    public enum HudCorner { BottomRight, BottomLeft, TopRight, TopLeft, Off }
    public enum HudTone { Waiting, Connected }
    public enum HudLanguage { Portuguese, English }
    public enum HudPalette { Neon, Amber, Mono }
    public enum HudSize { Compact, Normal, Large }

    public readonly struct HudColors
    {
        internal HudColors(uint background, uint waiting, uint connected, uint notice)
        {
            Background = background;
            Waiting = waiting;
            Connected = connected;
            Notice = notice;
        }

        public uint Background { get; }
        public uint Waiting { get; }
        public uint Connected { get; }
        public uint Notice { get; }
    }

    public readonly struct HudStatus
    {
        internal HudStatus(string title, string detail, HudTone tone)
        {
            Title = title;
            Detail = detail;
            Tone = tone;
        }

        public string Title { get; }
        public string Detail { get; }
        public HudTone Tone { get; }
    }

    public readonly struct HudInsets
    {
        public HudInsets(float left, float top, float right, float bottom)
        {
            Left = left;
            Top = top;
            Right = right;
            Bottom = bottom;
        }

        public float Left { get; }
        public float Top { get; }
        public float Right { get; }
        public float Bottom { get; }
    }

    public readonly struct HudRect
    {
        internal HudRect(float x, float y, float width, float height)
        {
            X = x;
            Y = y;
            Width = width;
            Height = height;
        }

        public float X { get; }
        public float Y { get; }
        public float Width { get; }
        public float Height { get; }
    }

    public static class SessionHud
    {
        public const float BadgeWidth = 258f;
        public const float BadgeHeight = 50f;
        public const float NoticeGap = 6f;
        public const float MinimumWidth = 120f;
        const float Margin = 16f;

        public static HudColors Colors(HudPalette palette)
        {
            if (palette == HudPalette.Amber) return new HudColors(0x302110, 0xFFE4A3, 0xFFD06B, 0xFFCCB5);
            if (palette == HudPalette.Mono) return new HudColors(0x151515, 0xFFFFFF, 0xFFFFFF, 0xFFFFFF);
            return new HudColors(0x1C192F, 0xFFDA94, 0x76FFDE, 0xFFC7DC);
        }

        public static float SizeScale(HudSize size)
        {
            if (size == HudSize.Compact) return 0.85f;
            if (size == HudSize.Large) return 1.2f;
            return 1f;
        }

        public static HudStatus? Present(SessionPhase phase, int connectedPlayers, int? roundTripMs,
            HudLanguage language = HudLanguage.Portuguese)
        {
            if (phase == SessionPhase.Offline) return null;

            bool portuguese = language == HudLanguage.Portuguese;
            if (phase == SessionPhase.Connecting)
                return new HudStatus(portuguese ? "Conectando ao anfitrião" : "Connecting to host", "Tandem · Co-op", HudTone.Waiting);
            if (phase == SessionPhase.Reconnecting)
                return new HudStatus(portuguese ? "Tentando reconectar" : "Reconnecting", "Tandem · Co-op", HudTone.Waiting);

            int count = Math.Max(0, connectedPlayers);
            bool waiting = count < 2;
            string title = portuguese
                ? (waiting ? "Aguardando jogador" : "Sessão conectada")
                : (waiting ? "Waiting for players" : "Session connected");
            string detail = count + (portuguese
                ? (count == 1 ? " jogador conectado" : " jogadores conectados")
                : (count == 1 ? " player connected" : " players connected"));
            if (roundTripMs.HasValue && roundTripMs.Value >= 0) detail += " · " + roundTripMs.Value + " ms";
            return new HudStatus(title, detail, waiting ? HudTone.Waiting : HudTone.Connected);
        }

        public static string CompactNotice(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return string.Empty;
            text = text.Trim();
            const int limit = 175;
            if (text.Length <= limit) return text;
            int end = limit - 3;
            if (char.IsHighSurrogate(text[end - 1])) end--;
            return text.Substring(0, end).TrimEnd() + "...";
        }

        // Insets reserve space already occupied by the game's HUD or platform safe area.
        public static HudRect? Place(HudCorner corner, float viewportWidth, float viewportHeight,
            float desiredWidth, float height, HudInsets insets = default, float offset = 0f)
        {
            if (corner == HudCorner.Off || height <= 0f) return null;
            float left = Margin + Math.Max(0f, insets.Left);
            float right = viewportWidth - Margin - Math.Max(0f, insets.Right);
            float top = Margin + Math.Max(0f, insets.Top);
            float bottom = viewportHeight - Margin - Math.Max(0f, insets.Bottom);
            float width = Math.Min(desiredWidth, right - left);
            float gap = Math.Max(0f, offset);
            if (!(width >= MinimumWidth && bottom - top >= height + gap)) return null;

            bool onLeft = corner == HudCorner.BottomLeft || corner == HudCorner.TopLeft;
            bool onBottom = corner == HudCorner.BottomLeft || corner == HudCorner.BottomRight;
            return new HudRect(onLeft ? left : right - width,
                onBottom ? bottom - height - gap : top + gap, width, height);
        }
    }
}
