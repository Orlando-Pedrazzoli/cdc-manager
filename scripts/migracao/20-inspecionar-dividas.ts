// 📄 scripts/migracao/20-inspecionar-dividas.ts
// =============================================================================
// Passo 20 — onde é que o Dentoral guarda "quem deve"? (02/12/2026). SÓ LÊ.
// -----------------------------------------------------------------------------
// O resumo de 02/12 (scripts/dividas-dentoral-resumo.ts) deu 12,9 M€ em 19 mil
// pacientes contando os atos com SitFac 0: não é dívida real (o Dentoral não
// marcava todos os atos pagos como faturados). Este script procura no MySQL
// do Dentoral o saldo que o próprio Dentoral mostra, sem alterar nada:
//   1. colunas com nomes de saldo / dívida / débito / crédito / adiantamento;
//   2. a tabela acumpac (acumulados do paciente) — estrutura e exemplos;
//   3. a conta-corrente (ccorrentes) por tipo de documento e direção de caixa;
//   4. três pacientes do topo do resumo, lado a lado: atos por SitFac,
//      documentos da conta-corrente e linha do acumpac.
// Correr com o MySQL local do Colombo a correr (porta 3308):
//   npx tsx --env-file=.env.local scripts/migracao/20-inspecionar-dividas.ts
//   … --pac 69957,40279,33492   (outros n.ºs de processo, opcional)
// =============================================================================

import { runScript, q } from './lib/common';

const show = (title: string, rows: unknown[]) => {
  console.log(`\n── ${title} (${rows.length})`);
  if (rows.length) console.table(rows);
};

void runScript('20-inspecionar-dividas', async () => {
  const pacArg = process.argv.indexOf('--pac');
  const pacs = (pacArg > 0 ? process.argv[pacArg + 1] : '69957,40279,33492')
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isFinite(n) && n > 0);

  // 1. Colunas com cara de saldo
  show(
    'Colunas com nome de saldo/dívida/débito/crédito/adiantamento/pago',
    await q(
      `SELECT TABLE_NAME AS tabela, COLUMN_NAME AS coluna, COLUMN_TYPE AS tipo
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND (COLUMN_NAME LIKE '%saldo%' OR COLUMN_NAME LIKE '%divid%' OR COLUMN_NAME LIKE '%deve%'
            OR COLUMN_NAME LIKE '%debit%' OR COLUMN_NAME LIKE '%credit%' OR COLUMN_NAME LIKE '%adiant%'
            OR COLUMN_NAME LIKE '%pago%' OR COLUMN_NAME LIKE '%receb%' OR COLUMN_NAME LIKE '%acum%')
        ORDER BY TABLE_NAME, COLUMN_NAME`,
    ),
  );
  show(
    'Tabelas com nome de conta/saldo/acumulado/adiantamento/devedores',
    await q(
      `SELECT TABLE_NAME AS tabela, TABLE_ROWS AS linhas
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND (TABLE_NAME LIKE '%acum%' OR TABLE_NAME LIKE '%saldo%' OR TABLE_NAME LIKE '%cc%'
            OR TABLE_NAME LIKE '%conta%' OR TABLE_NAME LIKE '%adiant%' OR TABLE_NAME LIKE '%deved%'
            OR TABLE_NAME LIKE '%divid%' OR TABLE_NAME LIKE '%pag%' OR TABLE_NAME LIKE '%receb%')
        ORDER BY TABLE_NAME`,
    ),
  );

  // 2. acumpac
  const acumCols = await q<{ Field: string; Type: string }>(`SHOW COLUMNS FROM acumpac`).catch(() => []);
  show('Estrutura de acumpac', acumCols.map(c => ({ coluna: c.Field, tipo: c.Type })));
  const pacCol = acumCols.map(c => c.Field).find(f => /^(pac|mecano|pmecano|paciente|terc)$/i.test(f));
  if (acumCols.length) {
    show('acumpac — 5 linhas quaisquer', await q(`SELECT * FROM acumpac LIMIT 5`));
    if (pacCol) show(`acumpac — pacientes ${pacs.join(', ')} (coluna ${pacCol})`, await q(`SELECT * FROM acumpac WHERE \`${pacCol}\` IN (?)`, [pacs]));
  }

  // 3. Conta-corrente, global
  show(
    'ccorrentes por tipo de documento e direção de caixa (não anulados)',
    await q(
      `SELECT c.TipDoc, d.Nome, c.DCCaixa, COUNT(*) AS n, ROUND(SUM(c.Valor), 2) AS valor, ROUND(SUM(c.ValorPago), 2) AS pago
         FROM ccorrentes c LEFT JOIN defdocs d ON d.Codigo = c.TipDoc
        WHERE c.Anulado <> 'Sim'
        GROUP BY c.TipDoc, d.Nome, c.DCCaixa
        ORDER BY c.TipDoc, c.DCCaixa`,
    ).catch(async () =>
      q(
        `SELECT TipDoc, DCCaixa, COUNT(*) AS n, ROUND(SUM(Valor), 2) AS valor, ROUND(SUM(ValorPago), 2) AS pago
           FROM ccorrentes WHERE Anulado <> 'Sim' GROUP BY TipDoc, DCCaixa ORDER BY TipDoc, DCCaixa`,
      ),
    ),
  );

  // 4. Pacientes de exemplo
  for (const pac of pacs) {
    console.log(`\n================ Paciente ${pac} ================`);
    show(
      'atos (tratexec) por ano e SitFac, executados',
      await q(
        `SELECT YEAR(Dia) AS ano, SitFac, COUNT(*) AS n, ROUND(SUM(ValuePac), 2) AS paciente, ROUND(SUM(ValueEnt), 2) AS entidade
           FROM tratexec WHERE Pac = ? AND Inicial <> 'Sim' AND Dia < '9000-01-01'
          GROUP BY YEAR(Dia), SitFac ORDER BY ano, SitFac`,
        [pac],
      ),
    );
    show(
      'conta-corrente (ccorrentes)',
      await q(
        `SELECT TipDoc, DocPri, DATE(Dia) AS dia, DCCaixa, Anulado, Valor, ValorPago, ValorRelacao
           FROM ccorrentes WHERE Terc = ? ORDER BY Dia`,
        [pac],
      ),
    );
  }
  console.log('\nNada foi gravado.');
});
