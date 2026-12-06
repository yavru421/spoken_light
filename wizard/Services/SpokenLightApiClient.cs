using System.Net.Http.Json;
using SpokenLightWizard.Models;

namespace SpokenLightWizard.Services;

public sealed class SpokenLightApiClient
{
    private readonly HttpClient _http;

    public SpokenLightApiClient(HttpClient http)
    {
        _http = http;
    }

    public async Task<List<TenantDto>> GetTenantsAsync()
    {
        try
        {
            var result = await _http.GetFromJsonAsync<List<TenantDto>>("/api/tenants");
            return result ?? new List<TenantDto>();
        }
        catch
        {
            return new List<TenantDto>();
        }
    }

    public async Task<RoomStatsDto?> GetRoomStatsAsync(string roomSlug)
    {
        try
        {
            var cleanRoom = Uri.EscapeDataString(string.IsNullOrWhiteSpace(roomSlug) ? "calvary" : roomSlug.Trim().ToLowerInvariant());
            return await _http.GetFromJsonAsync<RoomStatsDto>($"/api/stats?room={cleanRoom}");
        }
        catch
        {
            return null;
        }
    }

    public async Task<TgAuthStatusDto?> GetTgAuthStatusAsync()
    {
        try
        {
            return await _http.GetFromJsonAsync<TgAuthStatusDto>("/api/tg-auth/status");
        }
        catch
        {
            return null;
        }
    }

    public async Task<TgRequestResponseDto> RequestTgApprovalAsync(string label, string roomSlug)
    {
        try
        {
            var response = await _http.PostAsJsonAsync("/api/tg-auth/request", new
            {
                label = string.IsNullOrWhiteSpace(label) ? "Sound Booth" : label.Trim(),
                room = string.IsNullOrWhiteSpace(roomSlug) ? "calvary" : roomSlug.Trim().ToLowerInvariant()
            });
            var parsed = await response.Content.ReadFromJsonAsync<TgRequestResponseDto>();
            if (parsed is not null)
            {
                return parsed;
            }
            return new TgRequestResponseDto { Ok = false, Error = $"HTTP {(int)response.StatusCode}" };
        }
        catch (Exception ex)
        {
            return new TgRequestResponseDto { Ok = false, Error = ex.Message };
        }
    }

    public async Task<TgPollResponseDto> PollTgApprovalAsync(string requestId, string pollSecret)
    {
        try
        {
            var url = $"/api/tg-auth/poll?id={Uri.EscapeDataString(requestId)}&secret={Uri.EscapeDataString(pollSecret)}";
            var parsed = await _http.GetFromJsonAsync<TgPollResponseDto>(url);
            return parsed ?? new TgPollResponseDto { Ok = false, Status = "error", Error = "Empty poll response" };
        }
        catch (Exception ex)
        {
            return new TgPollResponseDto { Ok = false, Status = "error", Error = ex.Message };
        }
    }

    public async Task<UsageSummaryDto?> GetUsageSummaryAsync(string roomSlug, int days = 7)
    {
        try
        {
            var cleanRoom = Uri.EscapeDataString(string.IsNullOrWhiteSpace(roomSlug) ? "calvary" : roomSlug.Trim().ToLowerInvariant());
            var parsed = await _http.GetFromJsonAsync<UsageSummaryResponseDto>($"/api/usage?room={cleanRoom}&days={days}");
            return parsed?.Ok == true ? parsed.Summary : null;
        }
        catch
        {
            return null;
        }
    }
}
