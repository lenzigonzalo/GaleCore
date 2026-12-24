using System.Security.Cryptography;
using Parquet.Serialization;

namespace DataFeed.Application.App.ChainSnapshot
{
    /// <summary>
    /// Escribe/lee la foto en Parquet (Parquet.Net, MIT, sin dependencias nativas). Una fila por contrato; los faltantes son
    /// null. Las columnas salen de los [JsonPropertyName] de <see cref="ContractRow"/>.
    /// </summary>
    public static class ChainSnapshotParquet
    {
        /// <summary>
        /// Completo o nada: escribe aparte, relee, y recién entonces renombra. Nunca pisa una foto que ya existe.
        /// Devuelve el sha256 del archivo.
        /// </summary>
        public static async Task<string> WriteAsync(string path, IReadOnlyList<ContractRow> rows, CancellationToken ct = default)
        {
            var temp = $"{path}.{Guid.NewGuid():N}.tmp";
            try
            {
                await using (var fs = File.Create(temp))
                    await ParquetSerializer.SerializeAsync(rows, fs, cancellationToken: ct);
                var back = await ReadAsync(temp, ct);
                if (back.Count != rows.Count)
                    throw new IOException($"La foto se escribió con {back.Count} filas de {rows.Count}.");
                string hash;
                await using (var fs = File.OpenRead(temp))
                    hash = Convert.ToHexString(await SHA256.HashDataAsync(fs, ct)).ToLowerInvariant();
                File.Move(temp, path, overwrite: false);
                return hash;
            }
            finally { File.Delete(temp); }
        }

        public static async Task<IList<ContractRow>> ReadAsync(string path, CancellationToken ct = default)
        {
            await using var fs = File.OpenRead(path);
            return (await ParquetSerializer.DeserializeAsync<ContractRow>(fs, cancellationToken: ct)).Data;
        }
    }
}
