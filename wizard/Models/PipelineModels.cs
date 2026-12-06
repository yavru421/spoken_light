using System.Text.Json.Serialization;

namespace SpokenLightWizard.Models;

public enum WizardRole
{
    None,
    Viewer,
    SoundBooth,
    ObsSetup,
    QrStation
}

public enum NodeStatus
{
    Pending,
    Checking,
    Ready,
    Warning,
    Failed
}

public sealed class PipelineNode
{
    public string Id { get; set; } = "";
    public int StepNumber { get; set; }
    public string Title { get; set; } = "";
    public string SubTitle { get; set; } = "";
    public NodeStatus Status { get; set; } = NodeStatus.Pending;
    public string MetricText { get; set; } = "";
    public int TargetStep { get; set; }
}

public sealed class LanguageOption
{
    public string Code { get; init; } = "";
    public string Name { get; init; } = "";
    public string NativeName { get; init; } = "";
    public string Flag { get; init; } = "";
}

public sealed class TenantDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("subdomain")]
    public string? Subdomain { get; set; }

    [JsonPropertyName("custom_domain")]
    public string? CustomDomain { get; set; }
}

public sealed class RoomStatsDto
{
    [JsonPropertyName("tenantId")]
    public string TenantId { get; set; } = "";

    [JsonPropertyName("mode")]
    public string Mode { get; set; } = "sermon";

    [JsonPropertyName("sttEngine")]
    public string SttEngine { get; set; } = "idle";

    [JsonPropertyName("sttPreferredMode")]
    public string SttPreferredMode { get; set; } = "nova-3";

    [JsonPropertyName("contextPreset")]
    public string ContextPreset { get; set; } = "church";

    [JsonPropertyName("activeKeytermCount")]
    public int ActiveKeytermCount { get; set; }

    [JsonPropertyName("roomTermCount")]
    public int RoomTermCount { get; set; }

    [JsonPropertyName("d1ContextLoaded")]
    public bool D1ContextLoaded { get; set; }

    [JsonPropertyName("activeAudioStreams")]
    public int ActiveAudioStreams { get; set; }

    [JsonPropertyName("lastTranslateMs")]
    public int LastTranslateMs { get; set; }

    [JsonPropertyName("sourceLanguage")]
    public string SourceLanguage { get; set; } = "en";

    [JsonPropertyName("targetLanguage")]
    public string TargetLanguage { get; set; } = "es";

    [JsonPropertyName("activeSockets")]
    public int ActiveSockets { get; set; }

    [JsonPropertyName("activeViewers")]
    public int ActiveViewers { get; set; }

    [JsonPropertyName("activeOverlays")]
    public int ActiveOverlays { get; set; }

    [JsonPropertyName("isRecording")]
    public bool IsRecording { get; set; }
}

public sealed class TgAuthStatusDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("authenticated")]
    public bool Authenticated { get; set; }

    [JsonPropertyName("killed")]
    public bool Killed { get; set; }

    [JsonPropertyName("label")]
    public string? Label { get; set; }
}

public sealed class TgRequestResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("requestId")]
    public string? RequestId { get; set; }

    [JsonPropertyName("pollSecret")]
    public string? PollSecret { get; set; }

    [JsonPropertyName("error")]
    public string? Error { get; set; }
}

public sealed class TgPollResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("status")]
    public string? Status { get; set; }

    [JsonPropertyName("label")]
    public string? Label { get; set; }

    [JsonPropertyName("error")]
    public string? Error { get; set; }
}

public sealed class UsageSummaryResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("summary")]
    public UsageSummaryDto? Summary { get; set; }
}

public sealed class UsageSummaryDto
{
    [JsonPropertyName("sessions")]
    public int Sessions { get; set; }

    [JsonPropertyName("activeAudioMinutes")]
    public double ActiveAudioMinutes { get; set; }

    [JsonPropertyName("captionsCount")]
    public int CaptionsCount { get; set; }

    [JsonPropertyName("avgTranslateMs")]
    public int AvgTranslateMs { get; set; }
}

public sealed class AudioDeviceDto
{
    [JsonPropertyName("deviceId")]
    public string DeviceId { get; set; } = "";

    [JsonPropertyName("label")]
    public string Label { get; set; } = "";
}

public sealed class WsProbeResultDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("latencyMs")]
    public int LatencyMs { get; set; }

    [JsonPropertyName("tenantId")]
    public string? TenantId { get; set; }

    [JsonPropertyName("mode")]
    public string? Mode { get; set; }

    [JsonPropertyName("sttEngine")]
    public string? SttEngine { get; set; }

    [JsonPropertyName("targetLanguage")]
    public string? TargetLanguage { get; set; }

    [JsonPropertyName("error")]
    public string? Error { get; set; }
}
