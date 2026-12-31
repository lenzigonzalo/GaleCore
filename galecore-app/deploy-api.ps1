#Requires -Version 5.1
<#
.SYNOPSIS
    Publica DataFeed.Api en el VPS Linux: publish, empaquetado, transferencia y reinicio.

.DESCRIPTION
    Reemplaza los ocho comandos manuales del despliegue. Deliberadamente NO cuelga de un target
    de MSBuild: un target atado a `Publish` dispararia en todo publish -- incluido el de un CI --
    y dejaria la operacion que puede tumbar la API escondida dentro del .csproj.

    Lo que este script cuida y a mano se olvida:

    * Los EXCLUDES del empaquetado. `Files/` tiene archivos que la API escribe en runtime -- los
      switches de estrategia y skew25_history.json -- y extraer encima los pisa con los de esta
      maquina: las estrategias vuelven al estado del entorno local y la serie de skew se reemplaza
      por una que arrastra huecos. Lo que no viaja es lo que no se pisa.
    * Parar el servicio ANTES de extraer, para que el proceso no lea DLLs a medio escribir.
    * Sacar web.config (es de IIS, inerte en Linux) y appsettings.Development.json.
    * El tarball va a $env:TEMP y no al repo, para no dejar un artefacto de build sin trackear.

    Copia deploy-api.example.json a deploy-api.local.json y completa los datos de conexión.
    Los parámetros explícitos tienen prioridad sobre el archivo local.

.PARAMETER Server
    Destino SSH con formato usuario@host.

.PARAMETER Port
    Puerto SSH del destino.

.PARAMETER HealthUrl
    URL del endpoint que devuelve 200 o 405 si la API está disponible.

.PARAMETER SkipPublish
    Usa lo que ya haya en .\publish en vez de volver a compilar. Sirve cuando publicaste desde
    Visual Studio con FolderProfile, que escribe en esa misma carpeta.

.EXAMPLE
    .\deploy-api.ps1
    Despliega con los valores de deploy-api.local.json.

.EXAMPLE
    .\deploy-api.ps1 -SkipPublish
    Despues de darle "Publicar" en Visual Studio.

.NOTES
    Los pasos remotos (parar, extraer, arrancar) viven en deploy/remote-deploy.sh, instalado en el
    VPS. El workflow usa el mismo ejecutable al mergear a
    main (WS-0081). Con la regla de sudoers NOPASSWD de ese comando no pide contrasena; sin ella,
    ssh -t deja que sudo la pregunte. Este script queda como respaldo manual.
#>
[CmdletBinding()]
param(
    [string] $Server,
    [string] $Port,
    [string] $RemoteApp = '/srv/galecore/app',
    [string] $HealthUrl,
    [switch] $SkipPublish,
    [switch] $AllowNonMain
)

$ErrorActionPreference = 'Stop'

$project    = Join-Path $PSScriptRoot 'source\galecore-datafeed\DataFeed.Api\DataFeed.Api.csproj'
$publishDir = Join-Path $PSScriptRoot 'publish'
$tarball    = Join-Path $env:TEMP 'galecore-publish.tar.gz'
$remoteTar  = '~/galecore-publish.tar.gz'

function Step { param([string] $Text) Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Fail { param([string] $Text) Write-Host "`nFALLO: $Text" -ForegroundColor Red; exit 1 }

# Validar la configuración antes de compilar o preparar el paquete.
$configPath = Join-Path $PSScriptRoot 'deploy-api.local.json'
$required = @('Server', 'Port', 'HealthUrl')
if (Test-Path -LiteralPath $configPath) {
    $missingParameters = $required | Where-Object { -not $PSBoundParameters.ContainsKey($_) }
    if ($missingParameters) {
        try {
            $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
            foreach ($name in $missingParameters) {
                $value = $config.$name
                if ($value -is [string] -or $value -is [int] -or $value -is [long]) {
                    Set-Variable -Name $name -Value ([string] $value)
                }
            }
        } catch {
            Fail 'No se pudo leer deploy-api.local.json. Revisá el formato del archivo.'
        }
    }
}
if ([string]::IsNullOrWhiteSpace($Server) -or [string]::IsNullOrWhiteSpace($Port) -or
    [string]::IsNullOrWhiteSpace($HealthUrl)) {
    Fail 'Configurá Server, Port y HealthUrl por parámetros o en deploy-api.local.json.'
}
if ($Server -notmatch '\A[a-zA-Z0-9_][a-zA-Z0-9_.-]*@(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|\[[a-fA-F0-9:]+\])\z') {
    Fail 'Server debe tener formato usuario@host.'
}
$sshPort = 0
if (-not [int]::TryParse($Port, [ref] $sshPort) -or $sshPort -lt 1 -or $sshPort -gt 65535) {
    Fail 'Port debe ser un puerto SSH válido.'
}
$healthUri = $null
if (-not [uri]::TryCreate($HealthUrl, [UriKind]::Absolute, [ref] $healthUri) -or
    $healthUri.Scheme -notin @('http', 'https')) {
    Fail 'HealthUrl debe ser una URL HTTP o HTTPS absoluta.'
}
if ($RemoteApp -notmatch '\A/[-a-zA-Z0-9._ /]+\z') {
    Fail 'RemoteApp debe ser una ruta absoluta válida.'
}

# ── 0. Solo se despliega main ─────────────────────────────────────────────────
# main es produccion (D-0016): lo que corre en el VPS tiene que ser un commit de main, sin cambios
# locales encima. -AllowNonMain es para la vuelta atras desde un commit anterior.
$branch = (git -C $PSScriptRoot rev-parse --abbrev-ref HEAD).Trim()
$dirty  = git -C $PSScriptRoot status --porcelain
if (-not $AllowNonMain) {
    if ($branch -ne 'main') { Fail "El checkout esta en '$branch'. Se despliega desde main (o -AllowNonMain para una vuelta atras)." }
    if ($dirty)             { Fail 'Hay cambios sin commitear: lo desplegado no seria un commit de main.' }
}
Write-Host "    commit: $(git -C $PSScriptRoot log -1 --format='%h %s')"

# ── 1. Publish ────────────────────────────────────────────────────────────────
if ($SkipPublish) {
    Step 'Publish omitido (-SkipPublish): se usa lo que ya hay en .\publish'
    if (-not (Test-Path (Join-Path $publishDir 'DataFeed.Api.dll'))) {
        Fail "No hay DataFeed.Api.dll en $publishDir. Publica primero, o corre sin -SkipPublish."
    }
} else {
    Step 'Compilando (Release, dependiente del framework)'
    dotnet publish $project -c Release -o $publishDir
    if ($LASTEXITCODE -ne 0) { Fail 'dotnet publish devolvio error.' }
}

# ── 2. Limpiar lo que no va al servidor ───────────────────────────────────────
Step 'Sacando web.config y appsettings.Development.json'
foreach ($f in @('web.config', 'appsettings.Development.json')) {
    $p = Join-Path $publishDir $f
    if (Test-Path $p) { Remove-Item $p -Force; Write-Host "    borrado: $f" }
}

# ── 3. Empaquetar preservando el estado del servidor ──────────────────────────
Step 'Empaquetando (sin los archivos de estado de runtime)'
if (Test-Path $tarball) { Remove-Item $tarball -Force }
tar -czf $tarball -C $publishDir `
    --exclude='./Files/*_switch_state.json' `
    --exclude='./Files/*/*_switch_state.json' `
    --exclude='./Files/skew25_history.json' `
    .
if ($LASTEXITCODE -ne 0) { Fail 'tar devolvio error.' }

# Si algun archivo de estado se colo, el deploy pisaria los switches del operador. Se para aca:
# es mas barato que descubrirlo cuando una estrategia amanecio apagada.
$colados = (tar -tzf $tarball) | Where-Object { $_ -match 'switch_state\.json|skew25_history\.json' }
if ($colados) { Fail "Los excludes no funcionaron. Se colaron:`n  $($colados -join "`n  ")" }

$mb = [math]::Round((Get-Item $tarball).Length / 1MB, 1)
Write-Host "    $tarball ($mb MB)"
Write-Host '    Files incluidos:'
(tar -tzf $tarball) | Where-Object { $_ -like '*Files/*json' } | ForEach-Object { Write-Host "      $_" }

# ── 4. Transferir ─────────────────────────────────────────────────────────────
Step 'Transfiriendo el paquete de despliegue'
& {
    $ErrorActionPreference = 'Continue'
    scp -P $sshPort $tarball "${Server}:$remoteTar" *> $null
}
if ($LASTEXITCODE -ne 0) { Fail 'Falló la transferencia del paquete. Revisá el acceso SSH.' }

# ── 5. Reemplazar y reiniciar ─────────────────────────────────────────────────
# El script remoto para el servicio, extrae, arranca y muestra el estado. -t abre TTY por si sudo
# todavia pide contrasena (sin la regla de sudoers NOPASSWD).
Step 'Parando el servicio, extrayendo y volviendo a arrancar'
& {
    $ErrorActionPreference = 'Continue'
    # Una nueva línea permite mostrar el prompt mientras se espera la contraseña.
    $deployCommand = "sudo -p 'Contrasena para desplegar:`n' /usr/local/bin/galecore-deploy >/dev/null 2>&1"
    ssh -t -p $sshPort $Server $deployCommand 2>$null | ForEach-Object {
        if ($_.Trim() -eq 'Contrasena para desplegar:') {
            Write-Host 'Contrasena para desplegar:'
        }
    }
}
if ($LASTEXITCODE -ne 0) { Fail 'Falló el comando remoto de despliegue. Revisá el estado del servicio.' }

# ── 6. Verificar ──────────────────────────────────────────────────────────────
Step 'Verificando que responda'
$ok = $false
for ($i = 1; $i -le 8; $i++) {
    $code = $null
    try {
        $code = [int](Invoke-WebRequest -Uri $healthUri -UseBasicParsing -TimeoutSec 10 -Verbose:$false -Debug:$false).StatusCode
    } catch {
        if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    }
    if ($code -eq 200 -or $code -eq 405) { $ok = $true; break }
    Write-Host "    intento $i sin respuesta de la app todavia ($code)..."
    Start-Sleep -Seconds 5
}
if (-not $ok) {
    Fail 'La app no respondió después de 8 intentos. Revisá el estado del servicio en el servidor de despliegue.'
}

Step 'Estado de runtime en el servidor (las fechas tienen que ser ANTERIORES a este deploy)'
$runtimeDates = & {
    $ErrorActionPreference = 'Continue'
    ssh -p $sshPort $Server "stat -c '%y' -- '$RemoteApp/Files/Gex/gex_switch_state.json' '$RemoteApp/Files/skew25_history.json'" 2>$null
}
if ($LASTEXITCODE -eq 0 -and $runtimeDates.Count -eq 2 -and
    ($runtimeDates -notmatch '\A\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{9} [+-]\d{4}\z').Count -eq 0) {
    Write-Host "    gex_switch_state.json: $($runtimeDates[0])"
    Write-Host "    skew25_history.json: $($runtimeDates[1])"
} else {
    Write-Warning 'No se pudieron comprobar las fechas de los archivos de estado.'
}

Write-Host "`nDeploy OK. La app responde." -ForegroundColor Green
