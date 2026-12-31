using System.Globalization;
using System.Net;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Api.Infrastructure;

internal static class LabUpstreamResolver
{
    internal static string? Resolve(IConfiguration configuration, Guid userId)
    {
        if (userId == Guid.Empty) return null;

        var configuredPort = configuration[$"Lab:UpstreamPorts:{userId:N}"];
        if (!int.TryParse(configuredPort, NumberStyles.None, CultureInfo.InvariantCulture, out var port)
            || port <= IPEndPoint.MinPort || port > IPEndPoint.MaxPort)
        {
            return null;
        }

        // nginx agrega el esquema en `proxy_pass http://$lab_upstream`.
        return $"{IPAddress.Loopback}:{port.ToString(CultureInfo.InvariantCulture)}";
    }
}
