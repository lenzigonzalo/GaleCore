namespace DataFeed.Application.App.Trade;

/// <summary>El libro y la cuenta de Paper, para decir qué se podría enviar. <c>Book</c> o <c>Broker</c> null: no se pudieron leer. <c>Capital</c> null: sin sesión de una persona.</summary>
public record PaperReading(CapitalView? Capital, BrokerBalances? Balances, PaperBook? Book, BrokerStatus? Broker, AccountCheck? Account, List<string> Missing)
{
    /// <summary>Quien pregunta no es el dueño de la cuenta: qué se le dice. No es una falla de lectura.</summary>
    public string? Unconnected { get; init; }
}

/// <summary>
/// Por qué Paper no dejaría enviar hoy una estructura, con los mismos controles que una orden (WS-0157). Lo usan el buscador y los escenarios: no agrega reglas ni límites.
/// Lo que no se puede controlar figura «sin verificar» y no es operable.
/// </summary>
public static class PaperEntry
{
    /// <param name="photo">Las puntas de estas patas: si alguna es vieja o no tiene hora, no se opera aunque la lectura sea de recién.</param>
    public static List<string> Blocks(StructureView v, TradeChain chain, ReviewSnapshot photo, PaperReading? paper, DateTime now)
    {
        var why = new List<string>();
        if (paper?.Unconnected is { } no) why.Add(no);
        else if (paper is not { Book: { } book, Broker: { } broker }) why.Add("Sin verificar: no se pudo leer el libro de Paper, no se sabe si se puede enviar.");
        else
        {
            why.AddRange(PaperCycle.Risk(v, chain, book, broker, now).Where(k => !k.Ok).Select(k => $"{k.Name}: {k.Detail}."));
            if (paper.Capital is { } cap) why.AddRange(TradeCapital.Checks(v, cap.Mandate, cap).Where(k => !k.Ok).Select(k => $"{k.Name}: {k.Detail}."));
            if (paper.Account is { Ok: false } off) why.Add($"Cuenta: {off.Detail.TrimEnd('.')}.");
        }
        // El control de las patas ya lo dice cuando se pudo leer el libro.
        if (!PositionReview.Current(photo) && !why.Any(w => w.StartsWith(PaperAccount.LegsCheck))) why.Add(PositionReview.OldNote(photo));
        return why;
    }
}
