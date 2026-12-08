using DataFeed.Application.App.Profile;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>WS-0128: instrumentos y mercados del perfil ordenan, no cortan.</summary>
    public class TraderUniverseTests
    {
        [Fact]
        public void Sin_perfil_o_sin_marcas_todo_es_suyo()
        {
            Assert.True(TraderUniverse.Parse(null).Matches("Future", "XCME"));
            Assert.True(TraderUniverse.Parse("{\"risk_limits\":[\"2 % por operación\"]}").Matches("Cryptocurrency", null));
            Assert.True(TraderUniverse.Parse("no es json").IsEmpty);
        }

        [Fact]
        public void Lee_ids_conocidos_y_descarta_el_resto()
        {
            var u = TraderUniverse.Parse("{\"instruments\":[\"Opciones\",\"etf\",\"inventado\",\"etf\"],\"markets\":[\"nyse\",3]}");
            Assert.Equal(new[] { "opciones", "etf" }, u.Instruments);
            Assert.Equal(new[] { "nyse" }, u.Markets);
        }

        [Fact]
        public void Opciones_en_EEUU_pone_primero_acciones_y_baja_futuros_y_cripto()
        {
            var u = TraderUniverse.Parse("{\"instruments\":[\"opciones\",\"acciones\",\"etf\"],\"markets\":[\"nyse\",\"nasdaq\",\"cboe\"]}");
            Assert.True(u.Matches("Equity", "ARCX"));   // SPY
            Assert.True(u.Matches("Equity", "XNAS"));
            Assert.True(u.Matches("Equity", "BATS"));
            Assert.False(u.Matches("Future", "XCME"));  // /ES
            Assert.False(u.Matches("Cryptocurrency", null));
        }

        [Fact]
        public void Un_dato_que_falta_no_lo_baja()
        {
            var u = TraderUniverse.Parse("{\"instruments\":[\"acciones\"],\"markets\":[\"nasdaq\"]}");
            Assert.True(u.Matches(null, null));
            Assert.True(u.Matches("Equity", ""));
            Assert.False(u.Matches("Equity", "XNYS"));
        }

        [Fact]
        public void Treasuries_es_el_bono_de_Tastytrade()
        {
            Assert.True(TraderUniverse.Parse("{\"instruments\":[\"treasuries\"]}").Matches("Bond", null));
            Assert.False(TraderUniverse.Parse("{\"instruments\":[\"bonos-ar\"]}").Matches("Bond", null));
        }

        [Fact]
        public void Cripto_como_mercado_o_instrumento()
        {
            Assert.True(TraderUniverse.Parse("{\"markets\":[\"cripto\"]}").Matches("Cryptocurrency", null));
            Assert.True(TraderUniverse.Parse("{\"instruments\":[\"cripto\"]}").Matches("Cryptocurrency", null));
            Assert.False(TraderUniverse.Parse("{\"markets\":[\"byma\"]}").Matches("Cryptocurrency", null));
        }
    }
}
