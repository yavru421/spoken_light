using SpokenLightWizard.Models;

namespace SpokenLightWizard.Services;

public sealed class WizardState
{
    public static readonly IReadOnlyList<LanguageOption> Languages = new[]
    {
        new LanguageOption { Code = "es", Name = "Spanish", NativeName = "Español", Flag = "🇪🇸" },
        new LanguageOption { Code = "en", Name = "English", NativeName = "English", Flag = "🇺🇸" },
        new LanguageOption { Code = "fr", Name = "French", NativeName = "Français", Flag = "🇫🇷" },
        new LanguageOption { Code = "de", Name = "German", NativeName = "Deutsch", Flag = "🇩🇪" },
        new LanguageOption { Code = "pt", Name = "Portuguese", NativeName = "Português", Flag = "🇧🇷" },
        new LanguageOption { Code = "zh", Name = "Chinese", NativeName = "中文", Flag = "🇨🇳" },
        new LanguageOption { Code = "ko", Name = "Korean", NativeName = "한국어", Flag = "🇰🇷" },
        new LanguageOption { Code = "vi", Name = "Vietnamese", NativeName = "Tiếng Việt", Flag = "🇻🇳" }
    };

    public string RoomSlug { get; set; } = "calvary";
    public WizardRole SelectedRole { get; set; } = WizardRole.None;
    public int CurrentStep { get; set; } = 0;

    public string SelectedLanguage { get; set; } = "es";
    public string ObsStyle { get; set; } = "broadcast";
    public bool ObsLockLanguage { get; set; } = true;
    public bool UseProdDomainForQr { get; set; } = true;

    public List<TenantDto> Tenants { get; set; } = new();
    public RoomStatsDto? RoomStats { get; set; }
    public TgAuthStatusDto? TgAuthStatus { get; set; }
    public UsageSummaryDto? UsageSummary { get; set; }

    public bool IsCheckingEdge { get; set; }
    public string BoothLabel { get; set; } = "Main Sound Booth";
    public string? PendingRequestId { get; set; }
    public string? PendingPollSecret { get; set; }
    public string? AuthFeedback { get; set; }

    public List<AudioDeviceDto> AudioDevices { get; set; } = new();
    public string SelectedAudioDeviceId { get; set; } = "";
    public bool IsVuRunning { get; set; }
    public bool AudioProbePassed { get; set; }
    public bool AudioProbeBypassed { get; set; }
    public double CurrentRms { get; set; }
    public double CurrentPeak { get; set; }
    public double PeakHoldRms { get; set; }
    public string? AudioError { get; set; }

    public WsProbeResultDto? WsProbeResult { get; set; }
    public bool IsWsProbing { get; set; }

    public string ProdOrigin => "https://spokenlight.dondlingergc.com";

    public string GetCleanRoomSlug()
    {
        if (string.IsNullOrWhiteSpace(RoomSlug)) return "calvary";
        var cleaned = new string(RoomSlug.Trim().ToLowerInvariant().Where(c => char.IsLetterOrDigit(c) || c == '-').ToArray());
        return string.IsNullOrEmpty(cleaned) ? "calvary" : cleaned;
    }

    public string BuildViewerUrl(string currentOrigin)
    {
        var origin = UseProdDomainForQr ? ProdOrigin : currentOrigin.TrimEnd('/');
        return $"{origin}/live?room={Uri.EscapeDataString(GetCleanRoomSlug())}&lang={Uri.EscapeDataString(SelectedLanguage)}";
    }

    public string BuildRelativeViewerPath() =>
        $"/live?room={Uri.EscapeDataString(GetCleanRoomSlug())}&lang={Uri.EscapeDataString(SelectedLanguage)}";

    public string BuildBoothPath() =>
        $"/booth?room={Uri.EscapeDataString(GetCleanRoomSlug())}";

    public string BuildObsOverlayUrl(string currentOrigin)
    {
        var origin = currentOrigin.TrimEnd('/');
        var url = $"{origin}/overlay?room={Uri.EscapeDataString(GetCleanRoomSlug())}&style={Uri.EscapeDataString(ObsStyle)}";
        if (ObsLockLanguage)
        {
            url += $"&lang={Uri.EscapeDataString(SelectedLanguage)}";
        }
        return url;
    }

    public LanguageOption GetLanguageOption(string code) =>
        Languages.FirstOrDefault(l => string.Equals(l.Code, code, StringComparison.OrdinalIgnoreCase)) ?? Languages[0];

    public List<PipelineNode> GetPipelineNodes()
    {
        var room = GetCleanRoomSlug();
        var edgeOk = RoomStats is not null;
        var wsOk = WsProbeResult?.Ok == true;
        var authOk = TgAuthStatus?.Authenticated == true;
        var killed = TgAuthStatus?.Killed == true;
        var liveStreams = RoomStats?.ActiveAudioStreams ?? 0;
        var viewers = RoomStats?.ActiveViewers ?? 0;
        var overlays = RoomStats?.ActiveOverlays ?? 0;

        if (SelectedRole == WizardRole.Viewer)
        {
            return new List<PipelineNode>
            {
                new()
                {
                    Id = "room",
                    StepNumber = 1,
                    Title = "Room",
                    SubTitle = room,
                    Status = edgeOk ? NodeStatus.Ready : NodeStatus.Checking,
                    MetricText = edgeOk ? "Ready" : "Checking",
                    TargetStep = 1
                },
                new()
                {
                    Id = "stream",
                    StepNumber = 2,
                    Title = "Audio Feed",
                    SubTitle = liveStreams > 0 ? "Service is live" : "Waiting for booth",
                    Status = killed ? NodeStatus.Failed : (liveStreams > 0 ? NodeStatus.Ready : NodeStatus.Warning),
                    MetricText = killed ? "Locked" : (liveStreams > 0 ? "Live" : "Standby"),
                    TargetStep = 1
                },
                new()
                {
                    Id = "lang",
                    StepNumber = 3,
                    Title = "Language",
                    SubTitle = GetLanguageOption(SelectedLanguage).NativeName,
                    Status = NodeStatus.Ready,
                    MetricText = SelectedLanguage.ToUpperInvariant(),
                    TargetStep = 1
                },
                new()
                {
                    Id = "reader",
                    StepNumber = 4,
                    Title = "Captions",
                    SubTitle = "Phone reader",
                    Status = killed ? NodeStatus.Failed : NodeStatus.Ready,
                    MetricText = $"{viewers} watching",
                    TargetStep = 1
                }
            };
        }

        if (SelectedRole == WizardRole.ObsSetup)
        {
            return new List<PipelineNode>
            {
                new()
                {
                    Id = "room",
                    StepNumber = 1,
                    Title = "Room",
                    SubTitle = room,
                    Status = edgeOk ? NodeStatus.Ready : NodeStatus.Checking,
                    MetricText = edgeOk ? "Ready" : "Checking",
                    TargetStep = 1
                },
                new()
                {
                    Id = "overlay_cfg",
                    StepNumber = 2,
                    Title = "Style",
                    SubTitle = $"{ObsStyle} • {(ObsLockLanguage ? SelectedLanguage.ToUpperInvariant() : "Auto")}",
                    Status = NodeStatus.Ready,
                    MetricText = "1920x250",
                    TargetStep = 1
                },
                new()
                {
                    Id = "ws",
                    StepNumber = 3,
                    Title = "Connection",
                    SubTitle = "Live caption feed",
                    Status = IsWsProbing ? NodeStatus.Checking : (wsOk ? NodeStatus.Ready : (WsProbeResult is not null ? NodeStatus.Failed : NodeStatus.Pending)),
                    MetricText = wsOk ? $"{WsProbeResult!.LatencyMs} ms" : "Test",
                    TargetStep = 1
                },
                new()
                {
                    Id = "obs",
                    StepNumber = 4,
                    Title = "OBS Link",
                    SubTitle = "Browser source",
                    Status = wsOk ? NodeStatus.Ready : NodeStatus.Pending,
                    MetricText = $"{overlays} active",
                    TargetStep = 1
                }
            };
        }

        if (SelectedRole == WizardRole.QrStation)
        {
            return new List<PipelineNode>
            {
                new()
                {
                    Id = "room",
                    StepNumber = 1,
                    Title = "Room",
                    SubTitle = room,
                    Status = edgeOk ? NodeStatus.Ready : NodeStatus.Checking,
                    MetricText = UseProdDomainForQr ? "Main site" : "Staging",
                    TargetStep = 1
                },
                new()
                {
                    Id = "lang",
                    StepNumber = 2,
                    Title = "Language",
                    SubTitle = GetLanguageOption(SelectedLanguage).Name,
                    Status = NodeStatus.Ready,
                    MetricText = SelectedLanguage.ToUpperInvariant(),
                    TargetStep = 1
                },
                new()
                {
                    Id = "qr",
                    StepNumber = 3,
                    Title = "QR Code",
                    SubTitle = "Ready to print",
                    Status = NodeStatus.Ready,
                    MetricText = "Ready",
                    TargetStep = 1
                },
                new()
                {
                    Id = "pew",
                    StepNumber = 4,
                    Title = "Phone View",
                    SubTitle = "Opens live captions",
                    Status = NodeStatus.Ready,
                    MetricText = $"{viewers} live",
                    TargetStep = 1
                }
            };
        }

        // Default & SoundBooth 5-node flow
        var authNodeStatus = killed
            ? NodeStatus.Failed
            : (authOk ? NodeStatus.Ready : (PendingRequestId is not null ? NodeStatus.Checking : NodeStatus.Warning));

        var micNodeStatus = AudioProbePassed
            ? NodeStatus.Ready
            : (AudioProbeBypassed ? NodeStatus.Warning : (IsVuRunning ? NodeStatus.Checking : NodeStatus.Pending));

        var wsNodeStatus = IsWsProbing
            ? NodeStatus.Checking
            : (wsOk ? NodeStatus.Ready : (WsProbeResult is not null ? NodeStatus.Failed : NodeStatus.Pending));

        var goLiveReady = !killed && authOk && (AudioProbePassed || AudioProbeBypassed) && wsOk;

        return new List<PipelineNode>
        {
            new()
            {
                Id = "auth",
                StepNumber = 1,
                Title = "Booth Access",
                SubTitle = killed ? "Locked" : (authOk ? (TgAuthStatus?.Label ?? "Approved") : "Needs approval"),
                Status = authNodeStatus,
                MetricText = killed ? "Locked" : (authOk ? "Approved" : "Pending"),
                TargetStep = 1
            },
            new()
            {
                Id = "mic",
                StepNumber = 2,
                Title = "Pastor Mic",
                SubTitle = AudioProbePassed ? "Signal OK" : (AudioProbeBypassed ? "Skipped" : "Soundboard input"),
                Status = micNodeStatus,
                MetricText = AudioProbePassed ? "Signal OK" : (IsVuRunning ? "Listening" : "Test mic"),
                TargetStep = 2
            },
            new()
            {
                Id = "do",
                StepNumber = 3,
                Title = "Connection",
                SubTitle = $"Room: {room}",
                Status = wsNodeStatus,
                MetricText = wsOk ? $"{WsProbeResult!.LatencyMs} ms" : "Test",
                TargetStep = 3
            },
            new()
            {
                Id = "ai",
                StepNumber = 4,
                Title = "Translation",
                SubTitle = edgeOk ? $"{GetLanguageOption(RoomStats!.TargetLanguage).Name}" : "Captions",
                Status = edgeOk ? NodeStatus.Ready : NodeStatus.Pending,
                MetricText = edgeOk ? "Ready" : "Standby",
                TargetStep = 3
            },
            new()
            {
                Id = "out",
                StepNumber = 5,
                Title = "Ready",
                SubTitle = $"{overlays} OBS • {viewers} Viewers",
                Status = goLiveReady ? NodeStatus.Ready : NodeStatus.Pending,
                MetricText = goLiveReady ? "Go Live" : "Step 4",
                TargetStep = 4
            }
        };
    }
}
