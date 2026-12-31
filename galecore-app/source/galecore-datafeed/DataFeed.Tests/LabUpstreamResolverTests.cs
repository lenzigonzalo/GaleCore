using System.Globalization;
using System.Net;
using DataFeed.Api.Infrastructure;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Tests;

public class LabUpstreamResolverTests
{
    private static readonly Guid FirstUser = Guid.Parse("00000000-0000-4000-8000-000000000001");
    private static readonly Guid SecondUser = Guid.Parse("00000000-0000-4000-8000-000000000002");
    private static readonly int FirstPort = IPEndPoint.MaxPort - 7;
    private static readonly int SecondPort = IPEndPoint.MaxPort - 8;

    [Fact]
    public void ResolvesDistinctLoopbackAuthoritiesByUserId()
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [$"Lab:UpstreamPorts:{FirstUser:N}"] = FirstPort.ToString(CultureInfo.InvariantCulture),
            [$"Lab:UpstreamPorts:{SecondUser:N}"] = SecondPort.ToString(CultureInfo.InvariantCulture),
        }).Build();

        AssertOrigin(configuration, FirstUser, FirstPort);
        AssertOrigin(configuration, SecondUser, SecondPort);
    }

    [Fact]
    public void RejectsUnassignedOrEmptyUserId()
    {
        var configuration = ForUser(FirstUser, FirstPort.ToString(CultureInfo.InvariantCulture));

        Assert.Null(LabUpstreamResolver.Resolve(configuration, SecondUser));
        Assert.Null(LabUpstreamResolver.Resolve(ForUser(Guid.Empty, FirstPort.ToString(CultureInfo.InvariantCulture)), Guid.Empty));
    }

    [Fact]
    public void PreservesTheExplicitDefaultHttpPort()
    {
        var port = new Uri(Uri.UriSchemeHttp + "://example.invalid").Port;
        AssertOrigin(ForUser(FirstUser, port.ToString(CultureInfo.InvariantCulture)), FirstUser, port);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("https://example.invalid")]
    [InlineData("example.invalid")]
    public void RejectsMissingOrInvalidPort(string? value)
    {
        Assert.Null(LabUpstreamResolver.Resolve(ForUser(FirstUser, value), FirstUser));
    }

    [Fact]
    public void RejectsPortAboveRange()
    {
        var beyondRange = (IPEndPoint.MaxPort + 1).ToString(CultureInfo.InvariantCulture);

        Assert.Null(LabUpstreamResolver.Resolve(ForUser(FirstUser, beyondRange), FirstUser));
    }

    private static IConfiguration ForUser(Guid userId, string? port) =>
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [$"Lab:UpstreamPorts:{userId:N}"] = port,
        }).Build();

    private static void AssertOrigin(IConfiguration configuration, Guid userId, int port)
    {
        var origin = LabUpstreamResolver.Resolve(configuration, userId);

        Assert.NotNull(origin);
        // Mismo contrato que deploy/nginx-galecore-lab.conf: nginx agrega http://.
        var uri = new Uri("http://" + origin);
        Assert.Equal(Uri.UriSchemeHttp, uri.Scheme);
        Assert.Equal(IPAddress.Loopback.ToString(), uri.Host);
        Assert.Equal(port, uri.Port);
        Assert.Equal($"{IPAddress.Loopback}:{port.ToString(CultureInfo.InvariantCulture)}", origin);
    }
}
