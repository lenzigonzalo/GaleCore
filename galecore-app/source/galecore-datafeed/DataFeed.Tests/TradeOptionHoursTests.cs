using System.Globalization;
using DataFeed.Application.App.Shared;
using DataFeed.Application.App.Trade;
using Xunit;

namespace DataFeed.Tests;

/// <summary>
/// Lo que el código supone contra el horario oficial de las opciones de SPY (WS-0157, A9; consultado el 28/12/2026). NYSE Arca lista SPY entre las que cierran 16:15
/// y Cboe dice que las de ETF que cierran 16:15 también lo hacen el día que vencen; en ruedas cortas, 13:15. Estas pruebas fijan la diferencia: si se cambia
/// el horario, tienen que cambiar.
/// </summary>
public class TradeOptionHoursTests
{
    private static DateTime Ny(string day, int h, int m) => TradeMarket.Utc(DateOnly.ParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture), new(h, m, 0));

    /// <summary>Prototipo: las sesiones de <c>liquidHours</c> de IBKR, «20261224:0930-20261224:1315;20261225:CLOSED», en UTC.</summary>
    private static List<(DateTime Open, DateTime Close)> Sessions(string hours) => hours.Split(';', StringSplitOptions.RemoveEmptyEntries).Where(d => !d.EndsWith("CLOSED")).SelectMany(d => d.Split(','))
        .Select(s => s.Split('-')).Select(p => (At(p[0]), At(p[1]))).ToList();
    private static DateTime At(string s) { var d = DateTime.ParseExact(s, "yyyyMMdd:HHmm", CultureInfo.InvariantCulture); return TradeMarket.Utc(DateOnly.FromDateTime(d), d.TimeOfDay); }

    [Theory]
    [InlineData("2026-12-29", 16, 5)]    // rueda normal: las opciones siguen hasta las 16:15
    [InlineData("2027-01-29", 16, 5)]    // el día que vencen, también
    [InlineData("2027-11-26", 13, 5)]    // rueda corta: hasta las 13:15
    public void GaleCore_da_por_cerrado_quince_minutos_antes(string day, int h, int m)
    {
        Assert.Equal("después", TradeMarket.Phase(Ny(day, h, m)));
        Assert.Equal(TimeSpan.FromMinutes(15), new TimeSpan(h, 15, 0) - TradeMarket.CloseNy(DateOnly.Parse(day, CultureInfo.InvariantCulture)));
    }

    [Fact]
    public void Un_cierre_preparado_cerca_de_las_16_vale_menos_de_lo_que_dice()
    {
        var at = Ny("2026-12-29", 15, 56); var t = new PaperTicket("a", "close", at, at.AddMinutes(20), new StructureView { Structure = "put_credit_spread", Expiration = "2027-01-29" }, new("t", "", 0, 0, "", new(), new(), ""), new(), "ibkr-paper", "STOP_LOSS", new());
        var state = PaperAccount.TicketState(t, new(), new("ibkr-paper", "IBKR", true, ""), new("igual", "", at), TradeMarket.Phase(at.AddMinutes(5)), at.AddMinutes(5));
        Assert.False(state.CanConfirm); Assert.False(state.Expired); Assert.Equal("El mercado está cerrado.", state.Blocked);
    }

    /// <summary>Con una posición, después de las 16:00 no hay otra revisión hasta el día siguiente. Una orden viva sí se consulta, cada 5 minutos: una ejecución a las 16:10 se ve.</summary>
    [Fact]
    public void Entre_las_16_y_las_16_15_sigue_la_orden_pero_no_la_posicion()
    {
        var at = Ny("2026-12-29", 16, 2); var view = new StructureView { Structure = "x", Expiration = "2027-01-29" }; var thesis = new PaperThesis("t", "", 0, 0, "", new(), new(), "");
        var order = new PaperOrder("r", "close", at.AddMinutes(-8), view, thesis, null, "working", null);
        Assert.Equal(at.AddMinutes(5), PaperCycle.NextWake(new() { Pending = order }, at, at));
        var held = new PaperPosition(TradeStructures.Open(view with { Legs = new() { new() { Side = "SELL", Type = "PUT", Strike = 700, Expiration = "2027-01-29", Quantity = 1, Bid = 1, Ask = 1.02 } } }, at, "t"), thesis, "ibkr-paper", null, new(), new());
        Assert.Equal(Ny("2026-12-30", 9, 30), PaperCycle.NextWake(new() { Open = held }, at, at));
    }

    /// <summary>Con el dato por contrato de IBKR no haría falta tabla propia. Los textos son sintéticos, con el formato documentado: falta leer los de una opción de SPY.</summary>
    [Fact]
    public void Las_horas_por_contrato_de_IBKR_alcanzan_para_resolverlo()
    {
        var s = Sessions("20261124:0930-20261124:1615;20261126:CLOSED;20261127:0930-20261127:1315");
        Assert.Equal(2, s.Count); Assert.Equal(Ny("2026-11-24", 16, 15), s[0].Close); Assert.Equal(Ny("2026-11-27", 13, 15), s[1].Close);
        Assert.Equal(NyseDay.EarlyClose, NyseCalendar.Kind(new(2026, 11, 27))); Assert.True(TradeMarket.Phase(s[1].Close.AddMinutes(-1)) == "después");
        var march = Sessions("20270312:0930-20270312:1615;20270315:0930-20270315:1615"); Assert.Equal((21, 20), (march[0].Close.Hour, march[1].Close.Hour));
    }
}
