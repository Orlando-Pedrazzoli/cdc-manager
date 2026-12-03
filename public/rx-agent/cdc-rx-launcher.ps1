# CDC-RX-LAUNCHER v4
# =============================================================================
# CDC Clinicas - Raio-X: lancador do posto (protocolo cdcrx://)
# -----------------------------------------------------------------------------
# Recebe o endereco que os botoes "Abrir no iRYS" / "Abrir no Kodak" do CDC
# Clinicas enviam, VALIDA cada parametro e chama o programa de imagem com a
# mesma linha de comandos que o Dentoral usa (capturada a 19/11/2026):
#
#   cdcrx://irys/?patid=P0069163&name=APELIDO&surname=NOME
#     -> NNTBridge.exe /PATID P0069163 /NAME "APELIDO" /SURNAME "NOME"
#   cdcrx://kodak/?dir=J.RVG%5CJ0002369&name=NOME%20COMPLETO
#     -> TW.exe -P<kodakRaiz>\J.RVG\J0002369 -NNOME COMPLETO
#
# Seguranca: so aceita os dois destinos acima; o PATID tem de ser P + 7
# digitos; os nomes so letras, espacos, ponto, apostrofo e hifen (sem aspas);
# a pasta tem de ser <inicial>.RVG\<inicial + 7 digitos>. Os executaveis e a
# raiz do arquivo vem do cdc-rx.config.json do posto, nunca do endereco.
#
# Pastas novas: so com "kodakCriar": true no config do posto (ligado por
# omissao desde o instalador 4, 02/12/2026) E novo=1 no endereco e que o
# Kodak e chamado para uma pasta que ainda nao existe (e o Kodak que a cria,
# como acontecia com o Dentoral na 1.a radiografia de um paciente novo).
#
# Clinica do posto (v3, 03/12/2026): "clinica" no config ("colombo" por
# omissao, "buraca"). A Buraca tem iRYS e arquivo Kodak PROPRIOS: os codigos
# do Colombo podem ser de OUTRA pessoa la. Num posto da Buraca o lancador usa
# SO os codigos da Buraca que o endereco traz (bpatid / bdir) e recusa se nao
# vierem; o Kodak e chamado como o Dentoral da Buraca o chamava
# (-P<pasta> -N<nome proprio> -F<apelido> -B01011900). No Colombo nada muda.
#
# v4 (ensaio na Buraca, 03/12/2026, Dental Imaging Software 6.14.7): para um
# paciente novo o Kodak so cria a pasta e o registo se receber -B (data de
# nascimento; o Dentoral da Buraca mandava sempre 01011900) e se a pasta da
# inicial (<raiz>\O.RVG) ja existir - sem ela da "Nao e possivel criar
# directorio do paciente". Na Buraca o lancador cria a pasta da inicial
# quando falta (so com pastas novas permitidas e novo=1).
#
# Ficheiro so com ASCII, sem BOM: e servido em /rx-agent/ e descarregado
# pelo instalar.ps1.
# =============================================================================
param([string]$Url)
Add-Type -AssemblyName System.Windows.Forms
function Aviso([string]$t) {
  $f = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
  [void][System.Windows.Forms.MessageBox]::Show($f, $t, 'CDC Clinicas - Raio-X')
}
try {
  $cfg = Get-Content (Join-Path $PSScriptRoot 'cdc-rx.config.json') -Raw | ConvertFrom-Json
  if ($Url -notmatch '^cdcrx://(irys|kodak)/?\?(.+)$') { throw 'Pedido invalido.' }
  $alvo = $Matches[1].ToLower(); $qs = $Matches[2]; $q = @{}
  foreach ($par in $qs.Split('&')) { $kv = $par.Split('=', 2); if ($kv.Count -eq 2) { $q[$kv[0].ToLower()] = [Uri]::UnescapeDataString($kv[1].Replace('+', ' ')) } }
  $reNome = '^[\p{L}\p{M} .''\-]{1,60}$'
  $clinica = 'colombo'; if ($cfg.clinica) { $clinica = ([string]$cfg.clinica).ToLower() }
  if ($clinica -ne 'colombo' -and $clinica -ne 'buraca') { throw ('Clinica desconhecida no config deste posto: ' + $clinica) }
  $buraca = ($clinica -eq 'buraca')
  $semCodigo = 'Este endereco nao traz o codigo da Buraca. Recarregar a pagina do CDC (Ctrl+F5) e tentar de novo.'
  if ($alvo -eq 'irys') {
    $patid = $q['patid']
    if ($buraca) { if (-not $q['bpatid']) { throw $semCodigo }; $patid = $q['bpatid'] }
    if ($patid -cnotmatch '^P\d{7}$') { throw 'Codigo de paciente invalido.' }
    if ($q['name'] -notmatch $reNome -or $q['surname'] -notmatch $reNome) { throw 'Nome invalido.' }
    $exe = $cfg.irysBridge
    if (-not $exe) { throw 'Este posto nao tem o iRYS (MyRay) configurado.' }
    $arg = ' /PATID {0} /NAME "{1}" /SURNAME "{2}"' -f $patid, $q['name'], $q['surname']
  } else {
    $dir = $q['dir']
    if ($buraca) { if (-not $q['bdir']) { throw $semCodigo }; $dir = $q['bdir'] }
    if ($dir -notmatch '^([\p{L}\d(])\.RVG\\([\p{L}\d(])\d{7}$' -or $Matches[1] -ne $Matches[2]) { throw 'Pasta invalida.' }
    if ($q['name'] -notmatch $reNome) { throw 'Nome invalido.' }
    $exe = $cfg.kodakExe
    if (-not $exe) { throw 'Este posto nao tem o Kodak (CS Imaging) configurado.' }
    if (-not $cfg.kodakRaiz -or -not (Test-Path -LiteralPath $cfg.kodakRaiz)) { throw ('O arquivo de imagens do Kodak nao esta acessivel neste posto: ' + $cfg.kodakRaiz) }
    $pasta = Join-Path $cfg.kodakRaiz $dir
    $criarInicial = $null
    if (-not (Test-Path -LiteralPath $pasta)) {
      if (-not ($q['novo'] -eq '1' -and $cfg.kodakCriar -eq $true)) { throw ('A pasta de imagens deste paciente nao existe: ' + $dir) }
      $inicial = Join-Path $cfg.kodakRaiz ($dir.Split('\')[0])
      if ($buraca -and -not (Test-Path -LiteralPath $inicial)) { $criarInicial = $inicial }
    }
    if ($buraca) {
      # Dentoral da Buraca (captura de 30/11/2026): -N nome proprio, -F apelido
      $p = @($q['name'].Split(' ') | Where-Object { $_ })
      $arg = '-P{0} -N{1} -F{2} -B01011900' -f $pasta, $p[0], $p[$p.Count - 1]
    } else {
      $arg = '-P{0} -N{1}' -f $pasta, $q['name']
    }
  }
  if (-not (Test-Path -LiteralPath $exe)) { throw ('Programa nao encontrado neste posto: ' + $exe) }
  if ($cfg.simular -eq $true) { Aviso ("SIMULACAO (" + $clinica + ") - nada foi aberto.`n`n" + $exe + "`n" + $arg); return }
  if ($criarInicial) { New-Item -ItemType Directory -Path $criarInicial -Force | Out-Null }
  Start-Process -FilePath $exe -ArgumentList $arg
} catch { Aviso ("Nao foi possivel abrir o programa de imagem.`n`n" + $_.Exception.Message) }
