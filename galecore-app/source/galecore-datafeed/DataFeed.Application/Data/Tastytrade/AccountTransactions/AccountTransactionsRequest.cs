using DataFeed.Infrastructure.Providers.Tastytrade.Models;
using MediatR;

namespace DataFeed.Application.Data.Tastytrade.AccountTransactions
{
    /// <summary>Transacciones de la cuenta de Tastytrade del usuario actual desde una fecha (WS-0130 tramo B).</summary>
    public class AccountTransactionsRequest : IRequest<List<AccountTransactionModel>>
    {
        public DateOnly StartDate { get; set; }
    }
}
