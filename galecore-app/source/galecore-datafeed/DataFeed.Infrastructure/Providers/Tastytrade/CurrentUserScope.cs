namespace DataFeed.Infrastructure.Providers.Tastytrade
{
    /// <summary>
    /// Fija el usuario de un proceso de fondo (WS-0120): dentro de <see cref="RunAs"/> el <see cref="ICurrentUser"/>
    /// devuelve ese usuario aunque no haya request, y los handlers de Tastytrade usan SU credencial en vez de la de sistema.
    /// Va en un <see cref="AsyncLocal{T}"/>: fluye a las tareas y a los scopes de DI que se crean dentro, y no se filtra a
    /// otros hilos ni a otros procesos de fondo. Fuera del bloque no cambia nada.
    /// </summary>
    public static class CurrentUserScope
    {
        private static readonly AsyncLocal<Guid?> Pinned = new();

        /// <summary>Usuario fijado por el proceso de fondo en curso; null fuera de un <see cref="RunAs"/>.</summary>
        public static Guid? Current => Pinned.Value;

        /// <summary>Corre «como» ese usuario hasta el <c>Dispose</c>; al cerrar vuelve al valor anterior.</summary>
        public static IDisposable RunAs(Guid userId)
        {
            var previous = Pinned.Value;
            Pinned.Value = userId;
            return new Restore(previous);
        }

        private sealed class Restore : IDisposable
        {
            private readonly Guid? _previous;
            private bool _done;

            public Restore(Guid? previous) => _previous = previous;

            public void Dispose()
            {
                if (_done) return;
                _done = true;
                Pinned.Value = _previous;
            }
        }
    }
}
