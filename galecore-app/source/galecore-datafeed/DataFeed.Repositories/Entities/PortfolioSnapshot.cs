namespace DataFeed.Repositories.Entities
{
    /// <summary>
    /// Foto diaria de la cartera de un usuario en un broker (WS-0120): lo que devolvió el consolidado, una fila por usuario,
    /// día (fecha de Nueva York) y broker. Con estas filas se calculan operaciones aproximadas, efectivo ocioso e historia del
    /// total. Repetir el día reemplaza la fila. Sin FK a propósito, como <see cref="UserBroker"/>.
    /// </summary>
    public class PortfolioSnapshot
    {
        public Guid UserId { get; set; }

        /// <summary>Día de la foto, en la fecha de Nueva York.</summary>
        public DateOnly Date { get; set; }

        /// <summary>"tastytrade" | "ibkr" | "iol".</summary>
        public string BrokerId { get; set; } = "";

        /// <summary>Cuándo se leyeron los datos del broker (UTC), si el broker lo informa.</summary>
        public DateTime? AsOf { get; set; }

        /// <summary>Fecha de cierre que cubre el dato (IBKR, yyyy-MM-dd).</summary>
        public string? ReportDate { get; set; }

        /// <summary>ok | partial | error | invalid.</summary>
        public string Status { get; set; } = "";

        /// <summary>JSON (jsonb): total en USD, posiciones y efectivo de ese broker tal como salen del consolidado, y el MEP usado.</summary>
        public string Payload { get; set; } = "{}";

        public DateTime CreatedAt { get; set; }
    }
}
