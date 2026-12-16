using System.Collections.Concurrent;
using DataFeed.Infrastructure.Providers.Tastytrade;
using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using MediatR;
using Microsoft.Extensions.Configuration;

namespace DataFeed.Application.Data.Tastytrade.AccountTransactions
{
    /// <summary>
    /// Transacciones de Tastytrade con la credencial y la cuenta del usuario (mismas reglas que los balances: sin cuenta
    /// vinculada se lanza, nunca se cae a la cuenta de sistema). Se guardan unos minutos por cuenta y fecha de inicio:
    /// la vista de evolución y la del harness piden lo mismo seguido.
    /// </summary>
    public class AccountTransactionsHandler : IRequestHandler<AccountTransactionsRequest, List<AccountTransactionModel>>
    {
        private static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);
        private static readonly ConcurrentDictionary<string, (DateTime At, List<AccountTransactionModel> Items)> Cache = new();

        private readonly IConfiguration _config;
        private readonly ITastytradeOAuth _auth;
        private readonly IHttpClientFactory _client;
        private readonly ICurrentUser _currentUser;
        private readonly ITastytradeCredentialStore _credentials;

        public AccountTransactionsHandler(IConfiguration config, ITastytradeOAuth auth, IHttpClientFactory client,
            ICurrentUser currentUser, ITastytradeCredentialStore credentials)
        {
            _config = config;
            _auth = auth;
            _client = client;
            _currentUser = currentUser;
            _credentials = credentials;
        }

        public async Task<List<AccountTransactionModel>> Handle(AccountTransactionsRequest request, CancellationToken cancellationToken)
        {
            TastytradeCredential? credential = null;
            if (_currentUser.UserId is { } userId)
                credential = await _credentials.GetForUserAsync(userId, cancellationToken) ?? throw new BrokerAccountNotLinkedException();
            var accountNumber = credential?.AccountNumber
                ?? (string.IsNullOrWhiteSpace(_config["Tastytrade:AccountNumber"]) ? null : _config["Tastytrade:AccountNumber"])
                ?? throw new Exception("Falta el número de cuenta: no hay usuario con cuenta vinculada y Tastytrade:AccountNumber no está configurado.");

            var key = $"{accountNumber}|{request.StartDate:yyyy-MM-dd}";
            if (Cache.TryGetValue(key, out var hit) && DateTime.UtcNow - hit.At < Ttl) return hit.Items;
            var items = await new TastytradeApiProvider(_config, _auth, _client)
                .GetTransactionsAsync(accountNumber, request.StartDate, cancellationToken, credential);
            Cache[key] = (DateTime.UtcNow, items);
            return items;
        }
    }
}
