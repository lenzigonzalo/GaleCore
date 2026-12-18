using DataFeed.Application.Shared;
using DataFeed.Infrastructure.Providers.Bls;
using MediatR;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Application.Data.Bls.ReleaseDates
{
    public class BlsReleaseDatesRequest : IRequest<SourcedResponse<List<BlsReleaseDateDto>>>
    {
        /// <summary>Desde (YYYY-MM-DD).</summary>
        public DateTime From { get; set; }

        /// <summary>Hasta (YYYY-MM-DD), como mucho 180 días después de From.</summary>
        public DateTime To { get; set; }

        /// <summary>Publicaciones, separadas por coma: cpi, empsit, ppi. Vacío = las tres.</summary>
        public string? Releases { get; set; }
    }

    /// <summary>Time = hora de Nueva York «HH:mm» (null si el BLS no la informa); ReferenceMonth = «yyyy-MM».</summary>
    public record BlsReleaseDateDto(string Release, string Name, string Date, string? Time, string ReferenceMonth);

    public class BlsReleaseDatesHandler : IRequestHandler<BlsReleaseDatesRequest, SourcedResponse<List<BlsReleaseDateDto>>>
    {
        public const int MaxDays = 180;

        private readonly IConfiguration _config;
        private readonly IHttpClientFactory _client;

        public BlsReleaseDatesHandler(IConfiguration config, IHttpClientFactory client)
        {
            _config = config;
            _client = client;
        }

        public async Task<SourcedResponse<List<BlsReleaseDateDto>>> Handle(BlsReleaseDatesRequest request, CancellationToken cancellationToken)
        {
            var from = DateOnly.FromDateTime(request.From);
            var to = DateOnly.FromDateTime(request.To);
            if (request.From == default || request.To == default || to < from || to.DayNumber - from.DayNumber > MaxDays)
                throw new ValidationException($"Rango inválido: From <= To y como mucho {MaxDays} días.");
            var releases = ParseReleases(request.Releases);
            // El calendario del BLS cambia a lo sumo una vez por día: una lectura diaria por rango y publicaciones.
            var key = $"bls-release-dates:{from:yyyy-MM-dd}:{to:yyyy-MM-dd}:{string.Join(',', releases)}";
            return await DailyCache.GetAsync(key, token => Read(from, to, releases, token), cancellationToken);
        }

        private async Task<SourcedResponse<List<BlsReleaseDateDto>>> Read(DateOnly from, DateOnly to, List<string> releases, CancellationToken cancellationToken)
        {
            var provider = new BlsCalendarProvider(_config, _client.CreateClient());
            var (rows, sha, upstreamUrl) = await provider.GetReleaseDatesAsync(releases, cancellationToken);
            var data = rows
                .Where(r => DateOnly.ParseExact(r.Date, "yyyy-MM-dd") >= from && DateOnly.ParseExact(r.Date, "yyyy-MM-dd") <= to)
                .Select(r => new BlsReleaseDateDto(r.Release, r.Name, r.Date, r.Time, r.ReferenceMonth))
                .OrderBy(r => r.Date, StringComparer.Ordinal).ThenBy(r => r.Time, StringComparer.Ordinal).ThenBy(r => r.Release, StringComparer.Ordinal)
                .ToList();
            return new SourcedResponse<List<BlsReleaseDateDto>>
            {
                Source = "bls",
                UpstreamUrl = upstreamUrl,
                RetrievedAt = DateTime.UtcNow,
                AsOf = DateTime.UtcNow.ToString("yyyy-MM-dd"),
                Sha256 = sha,
                Notes = new()
                {
                    "Calendario oficial del BLS (páginas schedule/news_release/<publicación>.htm). Hora en Nueva York (ET). Las páginas cubren unos 13 meses hacia adelante y no traen los meses ya publicados.",
                    "Las fechas se pueden mover (cierre de gobierno, reprogramación): el BLS actualiza la página y esta lectura se renueva una vez por día.",
                    "Una lista vacía dentro de la cobertura de la página significa que no hay publicación esos días; fuera de ella (más allá del último mes publicado o antes del primero) no se sabe.",
                },
                Data = data,
            };
        }

        public static List<string> ParseReleases(string? text)
        {
            var releases = new List<string>();
            foreach (var part in (text ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var code = part.ToLowerInvariant();
                if (!BlsCalendarProvider.Releases.ContainsKey(code))
                    throw new ValidationException($"Releases inválido: '{part}' (válidos: {string.Join(", ", BlsCalendarProvider.Releases.Keys)})");
                if (!releases.Contains(code))
                    releases.Add(code);
            }
            if (releases.Count == 0)
                releases.AddRange(BlsCalendarProvider.Releases.Keys);
            releases.Sort(StringComparer.Ordinal);
            return releases;
        }
    }
}
