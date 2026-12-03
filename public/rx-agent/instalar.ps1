# CDC-RX-INSTALAR v5
# =============================================================================
# CDC Clinicas - Raio-X: instala ou atualiza o lancador cdcrx:// neste posto,
# para o utilizador do Windows que esta com sessao aberta. SEM administrador.
#
# Num PowerShell normal (Windows + R, powershell, Enter), colar UMA linha:
#
#   [Net.ServicePointManager]::SecurityProtocol='Tls12'; iex (New-Object Net.WebClient).DownloadString('https://www.cdcclinicas.com/rx-agent/instalar.ps1')
#
# O que faz:
#   1. Descarrega o lancador para %LOCALAPPDATA%\CDC-RX
#   2. Le C:\DENTORAL6\DR4-RX.INI para saber onde estao o Kodak e o iRYS
#      NESTE posto (os caminhos mudam de posto para posto) e grava o config
#   3. Regista o protocolo cdcrx em HKCU (so este utilizador)
#   4. Mostra o resumo: o que encontrou e o que falta
#
# Opcoes (definir ANTES de colar a linha):
#   $env:CDC_RX_SIMULAR = '1'   mostra o comando em vez de abrir o programa
#   $env:CDC_RX_CLINICA = 'buraca' (ou 'colombo') clinica do posto. Sem isto,
#                               descobre-se pela rede: 192.168.10.x = Buraca,
#                               192.30.20.x = Colombo; se nao der, para e pede.
#   $env:CDC_RX_CRIAR   = '0'   NAO deixa abrir o Kodak numa pasta que ainda
#                               nao existe. Por omissao (desde 02/12/2026) e
#                               permitido: as fichas novas do CDC Clinicas tem
#                               pasta nova e e o Kodak que a cria na 1.a vez.
#
# Ficheiro so com ASCII, sem BOM.
# =============================================================================
& {
  $ErrorActionPreference = 'Stop'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $base = 'https://www.cdcclinicas.com/rx-agent'
    $dir = Join-Path $env:LOCALAPPDATA 'CDC-RX'
    New-Item $dir -ItemType Directory -Force | Out-Null

    # 1. Lancador
    $src = (New-Object Net.WebClient).DownloadString("$base/cdc-rx-launcher.ps1")
    if ($src -notmatch 'CDC-RX-LAUNCHER v(\d+)') { throw 'O download do lancador falhou (conteudo inesperado).' }
    $versao = $Matches[1]
    Set-Content (Join-Path $dir 'cdc-rx-launcher.ps1') $src -Encoding UTF8

    # 2a. Clinica do posto (03/12/2026): a Buraca tem iRYS e arquivo Kodak
    # proprios; o lancador tem de saber onde esta para nao abrir o paciente
    # errado (codigos do Colombo podem ser de outra pessoa na Buraca).
    $clinica = ([string]$env:CDC_RX_CLINICA).Trim().ToLower()
    if (-not $clinica) {
      $ips = @()
      try { $ips = @([Net.Dns]::GetHostAddresses($env:COMPUTERNAME) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() }) } catch { }
      $naBuraca = @($ips | Where-Object { $_ -like '192.168.10.*' }).Count -gt 0
      $noColombo = @($ips | Where-Object { $_ -like '192.30.20.*' }).Count -gt 0
      if ($naBuraca -and -not $noColombo) { $clinica = 'buraca' }
      elseif ($noColombo -and -not $naBuraca) { $clinica = 'colombo' }
    }
    if ($clinica -ne 'colombo' -and $clinica -ne 'buraca') {
      throw ("Nao foi possivel saber a clinica deste posto (IP: " + ($ips -join ', ') + "). Colar antes: `$env:CDC_RX_CLINICA='buraca' (ou 'colombo') e voltar a colar a linha.")
    }

    # 2. Configuracao do posto, a partir do DR4-RX.INI do Dentoral
    $ini = 'C:\DENTORAL6\DR4-RX.INI'; $sec = ''; $v = @{}
    if (Test-Path $ini) {
      foreach ($l in Get-Content $ini) {
        if ($l -match '^\s*\[(.+)\]') { $sec = $Matches[1].Trim().ToUpper() }
        elseif ($l -match '^\s*(\w+)\s*=\s*(.*)$') { $v["$sec.$($Matches[1].ToUpper())"] = $Matches[2].Trim() }
      }
    }
    # 02/12/2026 (noite, gabinetes 3 e 5): Test-Path num caminho de uma
    # unidade que nao existe (Z: nao mapeada nesta conta) pode dar erro com
    # ErrorActionPreference=Stop e o instalador parava a meio. Todas as
    # procuras passam a ser protegidas.
    function Existe([string]$p) {
      if (-not $p) { return $false }
      try { return (Test-Path -LiteralPath $p) } catch { return $false }
    }
    $kodakExe = ''
    $candK = @($v['TROPHY.PROGRAM'],
      'C:\Program Files (x86)\Carestream\CSImaging\TW.exe',
      'C:\Program Files (x86)\Carestream\Dental Imaging Software\TW.exe',
      'C:\Program Files\Kodak\KODAK Dental Imaging Software\TW.exe')
    foreach ($c in $candK) { if (Existe $c) { $kodakExe = $c; break } }
    # Raiz do arquivo: a primeira que tiver o PATIENTS.DBF. Sem Join-Path: no
    # Windows PowerShell 5.1 o Join-Path da erro ("Cannot find drive") quando a
    # unidade nao existe (ex.: Z: no PC RAIOX ou numa conta sem a unidade mapeada).
    function TemDbf([string]$r) {
      if (-not $r) { return $false }
      try { return (Test-Path -LiteralPath ($r.TrimEnd('\') + '\PATIENTS.DBF')) } catch { return $false }
    }
    $kodakRaiz = ''
    # Buraca: o Dentoral abria o Kodak no arquivo LOCAL do gabinete
    # (C:\Users\Public\Documents\Carestream\DB, captura de 30/11/2026). O Z:
    # da Buraca (nntburaca\raiox) e um arquivo antigo parado: nunca se usa.
    $raizesB = @($v['TROPHY.DATA'], 'C:\Users\Public\Documents\Carestream\DB')
    $raizesC = @($v['TROPHY.DATA'], 'Z:\', 'E:\BaseDadosCarestream')
    $raizes = $(if ($clinica -eq 'buraca') { $raizesB } else { $raizesC })
    foreach ($c in $raizes) { if (TemDbf $c) { $kodakRaiz = $c; break } }
    if (-not $kodakRaiz) {
      $kodakRaiz = $(if ($v['TROPHY.DATA']) { $v['TROPHY.DATA'] } elseif ($clinica -eq 'buraca') { 'C:\Users\Public\Documents\Carestream\DB' } else { 'Z:\' })
    }
    $irys = ''
    foreach ($c in @($v['MYRAY.PROGRAM'], 'C:\NNT\NNTBridge.exe')) { if (Existe $c) { $irys = $c; break } }

    $cfg = [ordered]@{
      clinica    = $clinica
      simular    = ($env:CDC_RX_SIMULAR -eq '1')
      irysBridge = $irys
      kodakExe   = $kodakExe
      kodakRaiz  = $kodakRaiz
      kodakCriar = ($env:CDC_RX_CRIAR -ne '0')
    }
    $cfg | ConvertTo-Json | Set-Content (Join-Path $dir 'cdc-rx.config.json') -Encoding UTF8

    # 3. Protocolo cdcrx:// (so este utilizador)
    $k = 'HKCU:\Software\Classes\cdcrx'
    New-Item "$k\shell\open\command" -Force | Out-Null
    Set-ItemProperty $k -Name '(default)' -Value 'URL:CDC Clinicas Raio-X'
    New-ItemProperty $k -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Set-ItemProperty "$k\shell\open\command" -Name '(default)' -Value ('"{0}" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}" "%1"' -f $ps, (Join-Path $dir 'cdc-rx-launcher.ps1'))

    # 4. Resumo
    $dbf = TemDbf $kodakRaiz
    "=== CDC RX v$versao (instalador 5) | POSTO: $env:COMPUTERNAME | $env:USERDOMAIN\$env:USERNAME ==="
    "Clinica: " + $clinica.ToUpper()
    "Kodak : " + $(if ($kodakExe) { $kodakExe } else { 'NAO ENCONTRADO' })
    "Raiz  : $kodakRaiz | arquivo acessivel: $dbf"
    "iRYS  : " + $(if ($irys) { $irys } else { 'nao tem' })
    "Modo  : " + $(if ($cfg.simular) { 'SIMULADO' } else { 'real' }) + $(if ($cfg.kodakCriar) { ' | pastas novas PERMITIDAS' } else { '' })
    if (-not $dbf) { "AVISO: a pasta dos pacientes do Kodak ($kodakRaiz) nao esta acessivel nesta conta do Windows. Ligar a unidade (ex.: Z:) e voltar a correr esta linha." }
    if ($kodakExe -and $dbf) { 'INSTALADO - Kodak pronto neste posto. Teste: no CDC, ficha de um paciente -> Abrir no Kodak (um antigo e um de 1.a vez).' }
    elseif ($irys) { 'INSTALADO - so o iRYS; o Kodak NAO esta pronto neste posto (ver linhas acima).' }
    else { 'INSTALADO, mas este posto nao tem Kodak nem iRYS acessiveis.' }
  } catch { 'ERRO: ' + $_.Exception.Message }
}
