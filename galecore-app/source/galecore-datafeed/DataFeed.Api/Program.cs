using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;
using MediatR;
using DataFeed.Infrastructure;
using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Api.Hubs;
using DataFeed.Api.Infrastructure;
using DataFeed.Repositories;
using Microsoft.EntityFrameworkCore;
using ModelContextProtocol.AspNetCore;

namespace DataFeed
{
    public class Program
    {
        public static void Main(string[] args)
        {
            var builder = WebApplication.CreateBuilder(args);

            // Claves de conexión cargadas desde la plataforma (WS-0080): fuente en memoria agregada ÚLTIMA, así gana
            // sobre datafeed.env cuando hay valor en la base y no cambia nada cuando no lo hay.
            var platformSecrets = new DataFeed.Application.App.Connections.PlatformSecretsConfigurationSource();
            ((Microsoft.Extensions.Configuration.IConfigurationBuilder)builder.Configuration).Add(platformSecrets);

            // Controllers + Newtonsoft
            builder.Services.AddControllers()
                .AddNewtonsoftJson(options =>
                {
                    options.SerializerSettings.ReferenceLoopHandling = ReferenceLoopHandling.Ignore;
                });

            // Swagger
            builder.Services.AddEndpointsApiExplorer();
            builder.Services.AddSwaggerGen();

            // MediatR
            builder.Services.AddMediatR(cfg => cfg.RegisterServicesFromAssemblies(Assembly.Load("DataFeed.Application")));

            // AutoMapper
            builder.Services.AddAutoMapper(cfg => { }, Assembly.Load("DataFeed.Application"));

            // CORS
            builder.Services.AddCors(options =>
            {
                options.AddPolicy("ReactAppPolicy", policy =>
                {
                    // Los 3 de Vercel = PRODUCTION_HOSTS de galecore-monitor/src/auth/supabase.ts (BF-0035): se cambian juntos.
                    string[] origins = { "http://localhost:3039", "https://localhost:3039",
                                         "http://localhost:5173", "https://localhost:5173",
                                         "https://galecore-monitor.vercel.app",
                                         "https://gale-core-monitor.vercel.app",
                                         "https://galecore.vercel.app" };
                    // En Dev, cualquier puerto de localhost: cada pieza en paralelo levanta su monitor en otro puerto (WS-0095).
                    policy.SetIsOriginAllowed(o => origins.Contains(o) || (builder.Environment.IsDevelopment()
                              && Uri.TryCreate(o, UriKind.Absolute, out var u) && u.IsLoopback))
                          .AllowAnyHeader()
                          .AllowAnyMethod()
                          .AllowCredentials();
                });
            });

            // HttpClient + OAuth
            builder.Services.AddHttpClient();
            // Credenciales de Tastytrade: sistema para mercado, usuario para cuenta (§5.4 del doc de
            // arquitectura). Mientras no haya filas en `accounts`, el store cae a appsettings y la
            // plataforma se comporta igual que antes de existir la base.
            builder.Services.AddHttpContextAccessor();
            builder.Services.AddScoped<ICurrentUser, HttpContextCurrentUser>();
            builder.Services.AddSingleton<ITokenProtector, DataFeed.Infrastructure.Security.AesGcmTokenProtector>();
            builder.Services.AddSingleton<ITastytradeCredentialStore, TastytradeCredentialStore>();
            builder.Services.AddSingleton<ITastytradeOAuth, TastytradeOAuth>();

            // Base de datos de dominio: usuarios, cuentas de bróker, catálogo de estrategias.
            // (PostgreSQL en Supabase. Ver docs/GaleCore-arquitectura-datos.md §5.)
            //
            // OPCIONAL A PROPÓSITO: si no hay cadena configurada, la API arranca igual y sin base.
            // Registrarla siempre haría que un entorno sin el secreto configurado no levante — y
            // TODO lo que la API hace hoy (mercado, GEX, RPF, el hub) es independiente de la base.
            // Que la falta de un secreto tire abajo el feed sería un acoplamiento inventado.
            //
            // La cadena NUNCA va en appsettings: user-secrets en local, variable de entorno en Azure.
            // Y va contra el pooler (puerto 6543), no contra el puerto directo: App Service abre y
            // cierra conexiones, y por el 5432 se agota el límite del proyecto.
            var galeCoreDb = builder.Configuration.GetConnectionString("GaleCore");
            var dbConfigured = !string.IsNullOrWhiteSpace(galeCoreDb);
            if (dbConfigured)
            {
                builder.Services.AddDbContext<GaleCoreDbContext>(o => o
                    .UseNpgsql(galeCoreDb)
                    .UseSnakeCaseNamingConvention());
            }

            // ── Autenticación con Supabase Auth (JWT) ──────────────────────────────────────────
            //
            // El proyecto firma los tokens de forma ASIMÉTRICA (ES256) y publica sus claves en
            // /auth/v1/.well-known/jwks.json, así que NO hay ningún secreto que guardar: la API baja
            // las claves públicas del emisor y las refresca sola cuando Supabase las rota. El
            // Authority alcanza porque Supabase expone el documento de descubrimiento OIDC.
            //
            // AGREGA una forma de autenticar; todavía no OBLIGA a ninguna. ApiKeyMiddleware sigue
            // igual y el front sigue entrando con X-API-KEY: si acá se exigiera JWT de una, el
            // tablero dejaría de funcionar en el mismo commit que agrega el login. La migración de
            // endpoint por endpoint viene después, y recién ahí se decide qué pasa con la API key.
            //
            // El issuer NO es un secreto (el JWKS es público), por eso vive en appsettings.
            var supabaseIssuer = builder.Configuration["Supabase:Issuer"];
            if (!string.IsNullOrWhiteSpace(supabaseIssuer))
            {
                builder.Services
                    .AddAuthentication(Microsoft.AspNetCore.Authentication.JwtBearer.JwtBearerDefaults.AuthenticationScheme)
                    .AddJwtBearer(options =>
                    {
                        options.Authority = supabaseIssuer;

                        // Los claims conservan el nombre que les puso Supabase. Por defecto ASP.NET
                        // los renombra a URIs XML heredadas de WS-Federation (sub -> nameidentifier,
                        // email -> .../claims/emailaddress), así que buscar "sub" o "email" devuelve
                        // null aunque el token los traiga. Se verificó en vivo: el token llegaba con
                        // el mail y /Me lo reportaba vacío.
                        options.MapInboundClaims = false;

                        options.TokenValidationParameters = new Microsoft.IdentityModel.Tokens.TokenValidationParameters
                        {
                            ValidateIssuer = true,
                            ValidIssuer = supabaseIssuer,
                            ValidateAudience = true,
                            // Supabase emite aud="authenticated" para cualquier usuario logueado.
                            ValidAudience = builder.Configuration["Supabase:Audience"] ?? "authenticated",
                            ValidateLifetime = true,
                            ValidateIssuerSigningKey = true,
                            // Sin tolerancia: los access tokens de Supabase duran una hora y el front
                            // los renueva solo. Los 5 minutos por defecto son una ventana regalada.
                            ClockSkew = TimeSpan.Zero,

                            // Con el renombrado apagado hay que decirle explícitamente de qué claim
                            // sale la identidad y de cuál el rol, o User.Identity.Name queda vacío y
                            // [Authorize(Roles=...)] no encontraría nada.
                            NameClaimType = "sub",
                            RoleClaimType = "role",
                        };

                        // Un 401 sin motivo es indepurable: el cliente solo ve "invalid_token" y el
                        // servidor no deja rastro. Acá queda la excepción real (IDX…), que distingue
                        // firma inválida de metadata inalcanzable, de audiencia equivocada.
                        options.Events = new Microsoft.AspNetCore.Authentication.JwtBearer.JwtBearerEvents
                        {
                            // SignalR sobre WebSocket no puede mandar headers propios: el navegador
                            // no lo permite en el upgrade. Por eso la convención es el token en la
                            // query string, que es lo que pone accessTokenFactory del cliente.
                            // Se acepta SOLO para /hubs — en el resto de la API el token va donde
                            // corresponde, en el header, y no queriendo quedar en logs de acceso.
                            OnMessageReceived = ctx =>
                            {
                                var token = ctx.Request.Query["access_token"];
                                if (!string.IsNullOrEmpty(token) &&
                                    ctx.HttpContext.Request.Path.StartsWithSegments("/hubs"))
                                {
                                    ctx.Token = token;
                                }
                                return Task.CompletedTask;
                            },

                            OnAuthenticationFailed = ctx =>
                            {
                                ctx.HttpContext.RequestServices
                                    .GetRequiredService<ILogger<Program>>()
                                    .LogWarning(ctx.Exception, "JWT rechazado: {Message}", ctx.Exception.Message);
                                return Task.CompletedTask;
                            },
                        };
                    });
            }

            // La política del hub se arma UNA vez al arrancar, desde configuración. Se registra
            // siempre —incluso sin Supabase configurado— porque el atributo [Authorize(Policy=...)]
            // del hub tiene que poder resolverse igual; si no hay autenticación armada, la política
            // deja pasar y el hub se comporta como hasta hoy.
            //
            // Se hace con política y no con Context.Abort() adentro del hub porque abortar actúa
            // DESPUÉS del handshake: el cliente conecta, lo cortan, y con withAutomaticReconnect
            // entra en un ciclo de reconexión. Con política, el negotiate devuelve 401 y el cliente
            // sabe desde el principio que no tiene permiso.
            var requireAuthOnHub = !string.IsNullOrWhiteSpace(supabaseIssuer)
                                   && builder.Configuration.GetValue<bool>("Supabase:RequireAuthOnHub");

            builder.Services.AddAuthorization(options =>
            {
                options.AddPolicy("HubAccess", policy =>
                {
                    if (requireAuthOnHub) policy.RequireAuthenticatedUser();
                    else policy.RequireAssertion(_ => true);
                });
            });

            // SignalR
            //
            // El provider de identidad es propio porque el switch de estrategia tiene un nivel por
            // usuario: al apagarla, el aviso va a los tableros de ESE usuario y no al grupo entero.
            // El de fábrica busca ClaimTypes.NameIdentifier, que acá no existe (MapInboundClaims
            // está en false y el uuid llega en `sub`). Ver SubUserIdProvider.
            builder.Services.AddSingleton<Microsoft.AspNetCore.SignalR.IUserIdProvider, SubUserIdProvider>();

            builder.Services.AddSignalR()
                .AddNewtonsoftJsonProtocol(options =>
                {
                    options.PayloadSerializerSettings.ReferenceLoopHandling = ReferenceLoopHandling.Ignore;
                    options.PayloadSerializerSettings.ContractResolver = new CamelCasePropertyNamesContractResolver();
                });

            // Streaming: DxLink persistente + broadcaster SignalR
            builder.Services.AddSingleton<IMarketDataBroadcaster, MarketDataBroadcaster>();
            builder.Services.AddSingleton<DxLinkStreamingService>();
            builder.Services.AddSingleton<IDxLinkStreamingService>(sp => sp.GetRequiredService<DxLinkStreamingService>());
            builder.Services.AddSingleton(_ => new DataFeed.Application.App.Market.PremarketCache());
            builder.Services.AddHostedService(sp => sp.GetRequiredService<DxLinkStreamingService>());
            builder.Services.AddHostedService<SkewSnapshotService>();
            builder.Services.AddHostedService<PortfolioSnapshotService>();
            builder.Services.AddHostedService<GexWarmService>();
            builder.Services.AddHostedService<ArgentinaWarmService>();

            // Orquestación RPF (Fase 6a) — store in-memory + loop. El loop arranca INERTE:
            // no corre la cascada ni emite hasta state_machine.enabled=true en galecore_rules_rpf.json.
            builder.Services.AddSingleton<DataFeed.Application.App.Rpf.RpfStateStore>();
            // Switch de estrategia: el operador puede cortar el loop desde el front sin reiniciar.
            builder.Services.AddSingleton<RpfStrategySwitch>();
            builder.Services.AddHostedService<RpfLoopService>();

            // GEX no tiene BackgroundService: su switch corta el barrido de la cadena, que es lo
            // único que esa estrategia corre por su cuenta (y lo que compite por el feed DXLink).
            builder.Services.AddSingleton<GexStrategySwitch>();

            // GaleCore Trade (WS-0157): el tablero lee a pedido; la práctica y el ciclo en paper existen sólo con Trade:DataDirectory (Dev).
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeFiles>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeMarket>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeStateService>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradePractice>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.IPaperBroker, DataFeed.Application.App.Trade.SimulatedBroker>();
            if (!string.IsNullOrWhiteSpace(builder.Configuration["Trade:IbkrBridgeUrl"]))
                builder.Services.AddSingleton<DataFeed.Application.App.Trade.IPaperBroker, DataFeed.Application.App.Trade.IbkrPaperBroker>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.PaperCycle>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.UserFiles>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeDesk>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeSearchService>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeRadarService>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.TradeLayers>();
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.ChainPhotos>();
            if (!string.IsNullOrWhiteSpace(builder.Configuration["Trade:DataDirectory"]))
                builder.Services.AddHostedService<PaperCycleService>();
            // Avisos de Trade: apagados salvo que se elija un canal. Hoy sólo existe «local», que escribe en un archivo y no manda nada afuera.
            builder.Services.AddSingleton<DataFeed.Application.App.Trade.PaperNotices>();
            if (!string.IsNullOrWhiteSpace(builder.Configuration["Trade:DataDirectory"]) && builder.Configuration["Trade:Notices:Channel"] == "local")
            {
                builder.Services.AddSingleton<DataFeed.Application.App.Trade.LocalNoticeChannel>();
                builder.Services.AddSingleton<DataFeed.Application.App.Trade.INoticeChannel>(s => s.GetRequiredService<DataFeed.Application.App.Trade.LocalNoticeChannel>());
                builder.Services.AddSingleton<DataFeed.Application.App.Trade.ILifeSignal>(s => s.GetRequiredService<DataFeed.Application.App.Trade.LocalNoticeChannel>());
                builder.Services.AddHostedService<PaperNoticeService>();
            }

            // Trading Runtime SHADOW (Phase 1) — store in-memory + loops. Arranca INERTE (switch OFF).
            // Namespace separado (App.Runtime), switches independientes, sin FK a users/accounts.
            builder.Services.AddSingleton<DataFeed.Application.App.Runtime.ShadowRuntimeStore>();
            // Runtime:OwnerUserId (opcional): esta API sólo corre las estrategias SHADOW de ese usuario (dos APIs, una base).
            // Runtime:OwnerUsername es lo mismo dicho con el username (lo usa el script de desarrollo y el instalador, que no
            // conocen el id): se resuelve contra la tabla de usuarios. Si no se puede resolver la API NO arranca: sin
            // dueño correría todas las instancias y duplicaría las del otro.
            var runtimeOwnerId = builder.Configuration.GetValue<Guid?>(DataFeed.Application.App.Runtime.ShadowRuntimeOwner.ConfigKey);
            var runtimeOwnerName = builder.Configuration["Runtime:OwnerUsername"];
            if (runtimeOwnerId == null && !string.IsNullOrWhiteSpace(runtimeOwnerName))
            {
                if (!dbConfigured) throw new InvalidOperationException("Runtime:OwnerUsername requiere ConnectionStrings:GaleCore");
                using var ownerDb = new GaleCoreDbContext(new DbContextOptionsBuilder<GaleCoreDbContext>()
                    .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options);
                var wanted = runtimeOwnerName.Trim().ToLower();
                runtimeOwnerId = ownerDb.Users.AsNoTracking().Where(u => u.Username.ToLower() == wanted).Select(u => (Guid?)u.Id).FirstOrDefault()
                    ?? throw new InvalidOperationException($"Runtime:OwnerUsername: no existe el usuario '{runtimeOwnerName}' en la base");
            }
            builder.Services.AddSingleton(new DataFeed.Application.App.Runtime.ShadowRuntimeOwner(runtimeOwnerId));
            builder.Services.AddSingleton<RuntimeStrategySwitch>();
            builder.Services.AddSingleton<ShadowRuntimePersistenceStatus>();
            builder.Services.AddHostedService<ShadowEntryLoopService>();
            builder.Services.AddHostedService<ShadowPositionMonitorService>();

            // Quién es quién (tabla `users`): hoy resuelve si quien llama es admin, que es el
            // permiso para tocar los kill switch. Se registra siempre, incluso sin base: adentro
            // resuelve el DbContext por scope y, si no está registrado, no hay permisos que
            // consultar y la API se comporta como antes de que la base existiera.
            builder.Services.AddSingleton<UserStore>();

            // Claves de FRED/BLS/SEC cifradas en `platform_connections` (WS-0080). Sin base el servicio igual existe
            // (store null) y la API sigue leyendo la configuración del servidor.
            builder.Services.AddSingleton(platformSecrets);
            builder.Services.AddSingleton<DataFeed.Application.App.Connections.PlatformConnectionsService>(sp =>
            {
                DataFeed.Application.App.Connections.IPlatformConnectionStore? store = null;
                if (dbConfigured)
                {
                    var dbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                        .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                    store = new DataFeed.Application.App.Connections.EfPlatformConnectionStore(() => new GaleCoreDbContext(dbOptions));
                }
                return new DataFeed.Application.App.Connections.PlatformConnectionsService(
                    sp.GetRequiredService<IConfiguration>(), platformSecrets, store,
                    sp.GetRequiredService<ITokenProtector>(), sp.GetRequiredService<IHttpClientFactory>(),
                    sp.GetRequiredService<ILogger<DataFeed.Application.App.Connections.PlatformConnectionsService>>());
            });

            // Brokers del usuario y cartera de IOL (WS-0108). Sin base el servicio igual existe (store null): la lista sale
            // con todo «missing» y las escrituras contestan 503. Tastytrade se prueba con el handler de balances.
            builder.Services.AddSingleton<DataFeed.Infrastructure.Providers.Iol.IIolClient>(sp =>
                new DataFeed.Infrastructure.Providers.Iol.IolClient(sp.GetRequiredService<IHttpClientFactory>(),
                    sp.GetRequiredService<IConfiguration>(),
                    sp.GetRequiredService<ILogger<DataFeed.Infrastructure.Providers.Iol.IolClient>>()));
            // Finnhub (WS-0117): la clave viaja en la query string, así que el cliente HTTP no loguea URIs.
            builder.Services.AddHttpClient(DataFeed.Infrastructure.Providers.News.FinnhubNewsProvider.HttpClientName).RemoveAllLoggers();
            // IBKR Flex (WS-0108): el token viaja en la query string, así que el cliente HTTP no loguea URIs.
            builder.Services.AddHttpClient(DataFeed.Infrastructure.Providers.Ibkr.IbkrFlexClient.HttpClientName).RemoveAllLoggers();
            builder.Services.AddSingleton<DataFeed.Infrastructure.Providers.Ibkr.IIbkrFlexClient>(sp =>
                new DataFeed.Infrastructure.Providers.Ibkr.IbkrFlexClient(sp.GetRequiredService<IHttpClientFactory>(),
                    sp.GetRequiredService<ILogger<DataFeed.Infrastructure.Providers.Ibkr.IbkrFlexClient>>()));
            // Foto diaria de la cartera y sus consultas (WS-0120): operaciones aproximadas, efectivo ocioso, historia y exposición.
            // Sin base no hay fotos: el servicio de fondo no hace nada y las consultas con fotos salen vacías.
            DataFeed.Application.App.Brokers.IPortfolioSnapshotStore? snapshotStore = null;
            if (dbConfigured)
            {
                var snapshotDbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                    .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                snapshotStore = new DataFeed.Application.App.Brokers.EfPortfolioSnapshotStore(() => new GaleCoreDbContext(snapshotDbOptions));
            }
            builder.Services.AddSingleton<DataFeed.Application.App.Brokers.BrokersService>(sp =>
            {
                DataFeed.Application.App.Brokers.IBrokerStore? store = null;
                if (dbConfigured)
                {
                    var dbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                        .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                    store = new DataFeed.Application.App.Brokers.EfBrokerStore(() => new GaleCoreDbContext(dbOptions));
                }
                return new DataFeed.Application.App.Brokers.BrokersService(
                    store, sp.GetRequiredService<ITokenProtector>(),
                    sp.GetRequiredService<DataFeed.Infrastructure.Providers.Iol.IIolClient>(),
                    sp.GetRequiredService<DataFeed.Infrastructure.Providers.Ibkr.IIbkrFlexClient>(),
                    async ct =>
                    {
                        using var scope = sp.CreateScope();
                        await scope.ServiceProvider.GetRequiredService<IMediator>()
                            .Send(new DataFeed.Application.Data.Tastytrade.AccountBalances.AccountBalancesRequest(), ct);
                    },
                    sp.GetRequiredService<ILogger<DataFeed.Application.App.Brokers.BrokersService>>(),
                    tastytradePortfolio: async ct =>
                    {
                        using var scope = sp.CreateScope();
                        var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();
                        var balances = await mediator.Send(new DataFeed.Application.Data.Tastytrade.AccountBalances.AccountBalancesRequest(), ct);
                        var positions = await mediator.Send(new DataFeed.Application.Data.Tastytrade.AccountPositions.AccountPositionsRequest(), ct);
                        return (balances, positions);
                    },
                    mep: async ct =>
                    {
                        using var scope = sp.CreateScope();
                        var quotes = await scope.ServiceProvider.GetRequiredService<IMediator>()
                            .Send(new DataFeed.Application.Data.Argentina.ArgentinaDolaresRequest(), ct);
                        return quotes.Data.FirstOrDefault(q => q.Casa == "bolsa");
                    },
                    // Operaciones y rendimiento (WS-0130 tramo B): transacciones desde una fecha e historia del valor de la cuenta.
                    tastytradeActivity: async (from, ct) =>
                    {
                        using var scope = sp.CreateScope();
                        var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();
                        var transactions = await mediator.Send(new DataFeed.Application.Data.Tastytrade.AccountTransactions.AccountTransactionsRequest { StartDate = from }, ct);
                        var balances = await mediator.Send(new DataFeed.Application.Data.Tastytrade.AccountBalances.AccountBalancesRequest { WithHistory = true }, ct);
                        return (transactions, balances.NetLiqHistory);
                    },
                    // Sólo lectura de las fotos: último valor bueno de un broker que falta y el efecto del MEP.
                    // Contraste del MEP: CCL del momento y la serie diaria del MEP (último mes). Sin serie, se contrasta sólo con el CCL.
                    mepContext: async ct =>
                    {
                        using var scope = sp.CreateScope();
                        var mediator = scope.ServiceProvider.GetRequiredService<IMediator>();
                        var quotes = await mediator.Send(new DataFeed.Application.Data.Argentina.ArgentinaDolaresRequest(), ct);
                        var points = new List<DataFeed.Application.App.Brokers.MepPoint>();
                        try
                        {
                            var series = await mediator.Send(new DataFeed.Application.Data.Argentina.ArgentinaSeriesRequest
                                { Serie = "dolar", Casa = "bolsa", Desde = DateTime.UtcNow.AddDays(-30).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture) }, ct);
                            foreach (var r in series.Data as Newtonsoft.Json.Linq.JArray ?? new Newtonsoft.Json.Linq.JArray())
                                if ((string?)r["fecha"] is { } date && (decimal?)r["venta"] is { } venta)
                                    points.Add(new DataFeed.Application.App.Brokers.MepPoint(date, (decimal?)r["compra"], venta));
                        }
                        catch (DataFeed.Infrastructure.Providers.UpstreamSourceException) { }
                        return new DataFeed.Application.App.Brokers.MepContext(quotes.Data.FirstOrDefault(q => q.Casa == "contadoconliqui"), points);
                    },
                    snapshots: snapshotStore == null ? null : (userId, from, ct) => snapshotStore.LoadAsync(userId, from, null, ct),
                    // SPY para comparar el rendimiento: las mismas velas de Trade. Si tardan, la comparación se omite con motivo.
                    spy: async ct =>
                    {
                        var (bars, _, _) = await sp.GetRequiredService<DataFeed.Application.App.Trade.TradeMarket>()
                            .BarsAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(15), ct);
                        return bars.GetValueOrDefault("SPY");
                    });
            });

            builder.Services.AddSingleton<DataFeed.Application.App.Brokers.PortfolioSnapshotRunner>(sp =>
                new DataFeed.Application.App.Brokers.PortfolioSnapshotRunner(
                    sp.GetRequiredService<DataFeed.Application.App.Brokers.BrokersService>(),
                    snapshotStore,
                    sp.GetRequiredService<ILogger<DataFeed.Application.App.Brokers.PortfolioSnapshotRunner>>()));
            builder.Services.AddSingleton<DataFeed.Application.App.Brokers.PortfolioInsightsService>(sp =>
                new DataFeed.Application.App.Brokers.PortfolioInsightsService(
                    sp.GetRequiredService<DataFeed.Application.App.Brokers.BrokersService>(),
                    snapshotStore,
                    // Delta de GaleCore (cadena DXLink), nunca el del broker. 0 es un delta válido; sin evento, null.
                    async (occ, ct) =>
                    {
                        using var scope = sp.CreateScope();
                        var greeks = await scope.ServiceProvider.GetRequiredService<IMediator>()
                            .Send(new DataFeed.Application.Data.Tastytrade.MarketDataGreeks.MarketDataGreeksRequest { Symbol = occ }, ct);
                        var delta = greeks?.Data?.FirstOrDefault()?.Delta;
                        return delta is { } d && double.IsFinite(d) ? (decimal)d : (decimal?)null;
                    },
                    // Precio del subyacente: el medio entre bid y ask de GaleCore.
                    async (symbol, ct) =>
                    {
                        using var scope = sp.CreateScope();
                        var quote = await scope.ServiceProvider.GetRequiredService<IMediator>()
                            .Send(new DataFeed.Application.Data.Tastytrade.MarketDataQuote.MarketDataQuoteRequest { Symbol = symbol }, ct);
                        var q = quote?.Data?.FirstOrDefault();
                        return q is { BidPrice: > 0, AskPrice: > 0 } ? (decimal)q.MidPrice : (decimal?)null;
                    },
                    sp.GetRequiredService<ILogger<DataFeed.Application.App.Brokers.PortfolioInsightsService>>()));

            // Noticias del usuario por relevancia (WS-0117, fase 2): reusa NewsHandler por MediatR y lee las posiciones de cada
            // broker, sus estrategias SHADOW en RUNNING, su watchlist y sus intereses. Nada periódico; cada pedido lee lo suyo.
            builder.Services.AddSingleton<DataFeed.Application.App.News.UserNewsService>(sp =>
            {
                DataFeed.Application.App.News.INewsSignalStore? store = null;
                if (dbConfigured)
                {
                    var dbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                        .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                    store = new DataFeed.Application.App.News.EfNewsSignalStore(() => new GaleCoreDbContext(dbOptions));
                }
                var brokers = sp.GetRequiredService<DataFeed.Application.App.Brokers.BrokersService>();
                return new DataFeed.Application.App.News.UserNewsService(
                    store,
                    new[]
                    {
                        new DataFeed.Application.App.News.BrokerPositionsReader("tastytrade", "Tastytrade", async (_, ct) =>
                        {
                            using var scope = sp.CreateScope();
                            var response = await scope.ServiceProvider.GetRequiredService<IMediator>()
                                .Send(new DataFeed.Application.Data.Tastytrade.AccountPositions.AccountPositionsRequest(), ct);
                            return (IReadOnlyList<DataFeed.Application.App.News.HeldTicker>)(response.Positions ?? new())
                                .Select(p => new DataFeed.Application.App.News.HeldTicker(DataFeed.Application.App.News.UserNewsService.UnderlyingOf(p.Symbol, p.UnderlyingSymbol) ?? "")).ToList();
                        }, async (userId, ct) => (await brokers.GetAsync(userId, "tastytrade", ct))?.Include ?? true),
                        new DataFeed.Application.App.News.BrokerPositionsReader("ibkr", "IBKR", async (userId, ct) =>
                            (IReadOnlyList<DataFeed.Application.App.News.HeldTicker>)(await brokers.GetIbkrPortfolioAsync(userId, ct)).Positions
                                .Select(p => new DataFeed.Application.App.News.HeldTicker(DataFeed.Application.App.News.UserNewsService.UnderlyingOf(p.Symbol, p.Underlying) ?? "")).ToList(),
                            async (userId, ct) => (await brokers.GetAsync(userId, "ibkr", ct))?.Include ?? true),
                        // IOL: las acciones argentinas van por su ADR y los CEDEAR por su ticker de EE.UU.; lo demás queda afuera.
                        new DataFeed.Application.App.News.BrokerPositionsReader("iol", "IOL", async (userId, ct) =>
                            (IReadOnlyList<DataFeed.Application.App.News.HeldTicker>)(await brokers.GetIolPortfolioAsync(userId, ct)).Positions
                                .Select(p => DataFeed.Application.App.News.UserNewsService.IolTickerOf(p.Symbol, p.Type)).OfType<DataFeed.Application.App.News.HeldTicker>().ToList(),
                            async (userId, ct) => (await brokers.GetAsync(userId, "iol", ct))?.Include ?? true),
                    },
                    userId => DataFeed.Application.App.News.UserNewsService.ShadowTickersOf(
                        sp.GetRequiredService<DataFeed.Application.App.Runtime.ShadowRuntimeStore>(), userId),
                    async (ticker, ct) =>
                    {
                        var sec = new DataFeed.Infrastructure.Providers.Sec.SecEdgarProvider(
                            sp.GetRequiredService<IConfiguration>(), sp.GetRequiredService<IHttpClientFactory>().CreateClient());
                        return await sec.FindTickerAsync(ticker, ct) != null;
                    },
                    async (request, ct) =>
                    {
                        using var scope = sp.CreateScope();
                        return await scope.ServiceProvider.GetRequiredService<IMediator>().Send(request, ct);
                    });
            });

            // Agentes que corren solos (WS-0079): clave de agentes, reporte de corridas, token de disparo y ejecución sin PC.
            // Sin base no se registra y AgentsController contesta 503.
            if (dbConfigured)
            {
                builder.Services.AddSingleton<DataFeed.Application.App.Agents.IRoutineFireClient, DataFeed.Application.App.Agents.AnthropicRoutineFireClient>();
                builder.Services.AddSingleton<DataFeed.Application.App.Agents.AgentsService>(sp =>
                {
                    var dbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                        .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                    return new DataFeed.Application.App.Agents.AgentsService(
                        new DataFeed.Application.App.Agents.EfAgentStore(() => new GaleCoreDbContext(dbOptions)),
                        sp.GetRequiredService<ITokenProtector>(),
                        sp.GetRequiredService<DataFeed.Application.App.Agents.IRoutineFireClient>());
                });
            }

            // SkillRunner (WS-0093): corre skills Python del VPS para las rutinas cloud. PythonPath
            // apunta al venv del VPS; en desarrollo no existe y el endpoint da 503.
            builder.Services.AddSingleton<DataFeed.Api.Infrastructure.SkillRunnerService>(sp =>
            {
                var opts = new DataFeed.Api.Infrastructure.SkillRunnerService.Options();
                builder.Configuration.GetSection("SkillRunner").Bind(opts);
                return new DataFeed.Api.Infrastructure.SkillRunnerService(opts,
                    builder.Configuration.GetValue<string>("ApiKey") ?? "",
                    sp.GetRequiredService<ILogger<DataFeed.Api.Infrastructure.SkillRunnerService>>());
            });

            // ABM de operadores desde Administrator: crea, edita y borra usuarios en Supabase Auth.
            // Se registra siempre; adentro comprueba si tiene la service_role key y, si no, los
            // endpoints contestan 503 con el motivo. Que falte un secreto no puede tumbar el feed.
            builder.Services.AddSingleton<DataFeed.Api.Infrastructure.SupabaseAdminClient>();

            // Login por username: resuelve username → mail contra `users` y autentica ese mail
            // contra Supabase con la ANON key (la service_role hace falta para crear usuarios, no
            // para loguearlos).
            builder.Services.AddSingleton<DataFeed.Api.Infrastructure.SupabaseAuthClient>();

            // Rate limit del login, que es el ÚNICO endpoint sin JWT. Sin esto, la única defensa
            // contra probar contraseñas en bucle sería la de Supabase, que no conoce nuestros
            // usernames — y cada intento nuestro le cuesta a la base una consulta antes de llegar
            // hasta allá.
            //
            // Ventana fija por IP: 10 intentos cada 5 minutos, sin cola (el 11 se rechaza en el
            // acto en vez de esperar turno, que para un login es lo correcto: quien se equivocó
            // quiere saber ya). Es holgado para alguien que tipea mal su contraseña y ridículo para
            // una fuerza bruta.
            builder.Services.AddRateLimiter(options =>
            {
                options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

                options.AddPolicy("login", http =>
                    System.Threading.RateLimiting.RateLimitPartition.GetFixedWindowLimiter(
                        // Detrás de un proxy la IP remota es la del proxy: X-Forwarded-For es lo que
                        // distingue a los clientes de verdad. Sin ninguna de las dos, todos caen en
                        // la misma partición, que es el lado seguro (limita de más, no de menos).
                        partitionKey: http.Request.Headers["X-Forwarded-For"].FirstOrDefault()
                                      ?? http.Connection.RemoteIpAddress?.ToString()
                                      ?? "sin-ip",
                        factory: _ => new System.Threading.RateLimiting.FixedWindowRateLimiterOptions
                        {
                            PermitLimit = 10,
                            Window = TimeSpan.FromMinutes(5),
                            QueueLimit = 0,
                        }));
            });

            // Switch de los servicios de plataforma (services[] de galecore_rules_core.json): los
            // procesos que corren solos y no son de ninguna estrategia. Va ANTES de los
            // AddHostedService de arriba en el orden de lectura, pero el contenedor no depende del
            // orden de registro: los servicios lo reciben por constructor igual.
            builder.Services.AddSingleton<PlatformServiceSwitch>();

            // MCP Server
            builder.Services
                .AddMcpServer()
                .WithHttpTransport()
                .WithToolsFromAssembly();

            builder.Host.UseDefaultServiceProvider(options =>
                options.ValidateScopes = false);

            var app = builder.Build();

            // Carga las claves guardadas en la base antes de atender pedidos; no tira si falta algo (WS-0080).
            app.Services.GetRequiredService<DataFeed.Application.App.Connections.PlatformConnectionsService>()
                .LoadAsync().GetAwaiter().GetResult();

            // Se loguea el estado de la base al arrancar: sin esto, "la base no está configurada"
            // y "la base está configurada pero no responde" se ven igual desde afuera.
            app.Services.GetRequiredService<ILogger<Program>>().LogInformation(
                dbConfigured
                    ? "GaleCore DB: configurada (ConnectionStrings:GaleCore)."
                    : "GaleCore DB: NO configurada — la API corre sin base. Configurar " +
                      "ConnectionStrings:GaleCore en user-secrets (local) o variable de entorno (Azure).");

            app.Services.GetRequiredService<ILogger<Program>>().LogInformation(
                string.IsNullOrWhiteSpace(supabaseIssuer)
                    ? "Supabase Auth: NO configurada — no se validan JWT. Configurar Supabase:Issuer."
                    : "Supabase Auth: validando JWT contra {Issuer}", supabaseIssuer);


            // WS-0087: la ApiKey de producción fue un valor de 4 dígitos. Fuera de Development la API no arranca con una
            // clave corta: mejor un deploy rojo que una API pública con una clave adivinable. Generarla: openssl rand -base64 32.
            if (!app.Environment.IsDevelopment() && (app.Configuration.GetValue<string>("ApiKey")?.Trim().Length ?? 0) < 32)
                throw new InvalidOperationException("ApiKey: falta o tiene menos de 32 caracteres (openssl rand -base64 32)");

            // Pipeline (orden corregido)
            app.UseMiddleware<ExceptionHandlerMiddleware>();

            if (app.Environment.IsDevelopment())
            {
                app.UseDeveloperExceptionPage();
                // Swagger sólo en Development (WS-0048): en otros entornos no se publica el mapa de la API.
                app.UseSwagger();
                app.UseSwaggerUI(c =>
                {
                    c.SwaggerEndpoint("/swagger/v1/swagger.json", "DataFeed v1");
                });
            }

            app.UseStaticFiles();
            app.UseCors("ReactAppPolicy");

            // ANTES de la API key: así ApiKeyMiddleware puede ver si el request ya viene
            // autenticado con un JWT válido y dejarlo pasar sin exigir además la clave. Sin esto,
            // el tablero tendría que seguir cargando una API key en el bundle —o sea pública— solo
            // para satisfacer una capa que el login ya reemplaza.
            if (!string.IsNullOrWhiteSpace(supabaseIssuer))
            {
                app.UseAuthentication();
            }

            // La credencial de la IA (WS-0157): sólo lectura y cuentas. Inerte mientras no haya AiAccess:Keys.
            app.UseMiddleware<AiAccessMiddleware>();
            app.UseMiddleware<ApiKeyMiddleware>();

            // La política del hub se evalúa aunque no haya autenticación configurada (en ese caso
            // deja pasar, ver arriba).
            app.UseAuthorization();

            // Después de la autorización: solo tiene efecto sobre las rutas que declaran una
            // política ([EnableRateLimiting]), o sea hoy el login y nada más.
            app.UseRateLimiter();

            // Trading Runtime: cargar specs de Files/Runtime/ al arrancar.
            {
                var runtimeStore = app.Services.GetRequiredService<DataFeed.Application.App.Runtime.ShadowRuntimeStore>();
                var runtimeDir = Path.Combine(builder.Environment.ContentRootPath, "Files", "Runtime");
                var specResults = DataFeed.Application.App.Runtime.StrategySpecLoader.LoadAll(runtimeDir);
                foreach (var (name, result) in specResults)
                {
                    if (result.Success && result.Spec != null)
                    {
                        // Se registra más abajo: con persistencia, recién después de guardarla (GC-0004).
                        app.Services.GetRequiredService<ILogger<Program>>().LogInformation(
                            "Runtime: spec '{Name}' cargado (hash={Hash})", name, result.ContentHash);
                    }
                    else
                    {
                        app.Services.GetRequiredService<ILogger<Program>>().LogWarning(
                            "Runtime: spec '{Name}' falló validación: {Errors}", name, string.Join("; ", result.Errors));
                    }
                }

                // GC-0004: persistencia y recuperación, sólo donde el entorno la prende explícitamente
                // (Runtime:Persistence:Enabled). Si no, el runtime no despliega nada y la API sigue
                // sirviendo todo lo demás.
                var persistence = app.Services.GetRequiredService<ShadowRuntimePersistenceStatus>();
                var runtimeLog = app.Services.GetRequiredService<ILogger<Program>>();
                var rejected = DataFeed.Application.App.Runtime.ShadowPersistenceGuard.RejectReason(
                    builder.Configuration.GetValue<bool>(DataFeed.Application.App.Runtime.ShadowPersistenceGuard.EnabledKey), galeCoreDb);
                if (rejected != null)
                {
                    persistence.MarkUnavailable(rejected);
                    // Sin persistencia las specs se muestran (sólo lectura); no se puede desplegar ninguna.
                    foreach (var (name, result) in specResults)
                        if (result.Success && result.Spec != null) runtimeStore.RegisterSpec(name, result.Spec);
                    runtimeLog.LogWarning("Runtime SHADOW sin persistencia: {Reason}. No se puede desplegar.", rejected);
                }
                else
                {
                    try
                    {
                        var dbOptions = new DbContextOptionsBuilder<GaleCoreDbContext>()
                            .UseNpgsql(galeCoreDb).UseSnakeCaseNamingConvention().Options;
                        var repository = new DataFeed.Application.App.Runtime.EfShadowRuntimeRepository(
                            () => new GaleCoreDbContext(dbOptions),
                            app.Services.GetRequiredService<DataFeed.Application.App.Runtime.ShadowRuntimeOwner>());
                        if (app.Services.GetRequiredService<DataFeed.Application.App.Runtime.ShadowRuntimeOwner>().IsScoped)
                            runtimeLog.LogInformation("Runtime SHADOW de un solo usuario ({Key}): sólo se recuperan y corren sus estrategias", DataFeed.Application.App.Runtime.ShadowRuntimeOwner.ConfigKey);
                        var report = DataFeed.Application.App.Runtime.ShadowRuntimeRecovery.Recover(runtimeStore, repository, specResults);
                        persistence.MarkAvailable(report, repository);
                        runtimeLog.LogInformation(
                            "Runtime SHADOW persistente: recuperadas {Instances} instancias, {Open} posiciones abiertas, " +
                            "{Closed} cerradas, {Evaluations} evaluaciones, {Events} eventos; specs reconstruidas: {Rebuilt}; problemas: {Problems}",
                            report.Instances, report.OpenPositions, report.ClosedPositions, report.Evaluations, report.Events,
                            report.SpecsRebuilt.Count, string.Join("; ", report.Problems));
                    }
                    catch (Exception ex)
                    {
                        persistence.MarkUnavailable($"no se pudo recuperar el estado guardado: {ex.GetBaseException().Message}");
                        runtimeLog.LogError(ex, "Runtime SHADOW sin persistencia: falló la recuperación. No se puede desplegar.");
                    }
                }
            }

            //app.MapGet("/health", () => "DataFeed OK");
            app.MapControllers();
            app.MapHub<MarketDataHub>("/hubs/marketdata");
            app.MapMcp("/mcp");

            // El calendario del monitor (FRED y Fed) se lee una vez por día: se precalienta al arrancar para que
            // la primera apertura no espere a las fuentes (WS-0038). Si falla, el primer pedido vuelve a intentar.
            app.Lifetime.ApplicationStarted.Register(() => _ = Task.Run(async () =>
            {
                using var scope = app.Services.CreateScope();
                var sender = scope.ServiceProvider.GetRequiredService<IMediator>();
                var today = DataFeed.Application.Shared.DailyCache.Today.ToDateTime(TimeOnly.MinValue);
                await Task.WhenAll(
                    sender.Send(new DataFeed.Application.Data.Fred.ReleaseDates.FredReleaseDatesRequest { From = today, To = today.AddDays(45), ReleaseIds = DataFeed.Application.App.Shared.EventCatalog.FredReleaseIdsCsv }),
                    sender.Send(new DataFeed.Application.Data.Fed.FomcMeetings.FomcMeetingsRequest()));
            }).ContinueWith(t => app.Logger.LogWarning(t.Exception?.GetBaseException(), "Calendario: no se pudo precalentar"), TaskContinuationOptions.OnlyOnFaulted));

            app.Run();
        }
    }
}
