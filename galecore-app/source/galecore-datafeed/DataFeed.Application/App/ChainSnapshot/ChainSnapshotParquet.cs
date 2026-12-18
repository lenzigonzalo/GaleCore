using Parquet.Serialization;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Escribe/lee la foto en Parquet (Parquet.Net, MIT, mantenida; sin dependencias nativas).
    /// Una fila por contrato; los faltantes son null (no cero). Las columnas salen de los
    /// atributos [JsonPropertyName] de <see cref="ContractRow"/>.
    /// </summary>
    public static class ChainSnapshotParquet
    {
        public static async Task WriteAsync(string path, IReadOnlyList<ContractRow> rows, CancellationToken ct = default)
        {
            await using var fs = File.Create(path);
            await ParquetSerializer.SerializeAsync(rows, fs, cancellationToken: ct);
        }

        public static async Task<IList<ContractRow>> ReadAsync(string path, CancellationToken ct = default)
        {
            await using var fs = File.OpenRead(path);
            return (await ParquetSerializer.DeserializeAsync<ContractRow>(fs, cancellationToken: ct)).Data;
        }
    }
}
