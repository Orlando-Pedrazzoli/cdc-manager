// 📄 scripts/migracao/23-datas-nascimento.ts
// =============================================================================
// Passo 23 — datas de nascimento na forma canónica (pedidos de 04/12, ponto 09)
//
// A migração gravou o nascimento à MEIA-NOITE DE LISBOA (lisbonDate); a app
// grava 00:00Z do dia (validations/patient). Nos dias de hora de verão (e no
// inverno de 1992–1996) a forma da migração é 22:00Z/23:00Z do dia anterior:
// a ficha mostrava um dia a menos e a pesquisa por data falhava.
// Ver src/lib/birth-date.ts. A ficha e a pesquisa já foram corrigidas no
// código; este passo acerta os DADOS para todos os ecrãs e exportações.
//
// O que faz (SIMULAÇÃO por omissão — só conta):
//  A. Todas as fichas: nascimento fora de 00:00Z → 00:00Z do mesmo dia civil
//     em Lisboa. Não muda o dia; para as que já estão certas não faz nada.
//  B. Fichas do Colombo vindas do Dentoral: compara o dia com o PNascim do
//     Dentoral (cópia de 01/12) e lista as que diferem — p.ex. alguém gravou
//     a ficha com o dia a menos que o ecrã mostrava. Só com --corrigir-dentoral
//     é que essas passam a ter o dia do Dentoral (apenas quando a diferença é
//     exatamente 1 dia a menos, o sinal deste erro); o resto fica no CSV para
//     a receção ver.
// --apply grava. --out <ficheiro> grava o CSV (só n.º de processo, sem nomes).
//
// Correr (MySQL do Colombo na porta 3308):
//   npx tsx --env-file=.env.local scripts/migracao/23-datas-nascimento.ts --out C:\cdc\datas-nascimento.csv
// =============================================================================

import { writeFileSync } from 'node:fs';
import { runScript, q, log, isValidDateStr } from './lib/common';
import { birthDateInput, canonicalBirthDate, isCanonicalBirthDate } from '../../src/lib/birth-date';
import { compareWithDentoral } from './lib/datas-nascimento';

void runScript('23-datas-nascimento', async args => {
  const { Patient } = await import('@/models');
  const apply = args.flags['apply'] === true && !args.dryRun;
  const fixDentoral = args.flags['corrigir-dentoral'] === true;
  const out = typeof args.flags['out'] === 'string' ? args.flags['out'] : null;

  // Dentoral (Colombo): PMecano → 'AAAA-MM-DD'
  const dentoral = new Map<number, string>();
  for (const r of await q<{ PMecano: number; PNascim: string | null }>('SELECT PMecano, PNascim FROM paciente')) {
    if (isValidDateStr(r.PNascim)) dentoral.set(Number(r.PMecano), String(r.PNascim).slice(0, 10));
  }

  const counts = { comData: 0, jaCanonicas: 0, aNormalizar: 0, iguaisAoDentoral: 0, diferemDoDentoral: 0, menosUmDia: 0, aCorrigirDoDentoral: 0 };
  const csv = ['processo;nascimento_cdc;nascimento_dentoral;situacao'];
  const ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[] = [];
  const cursor = Patient.find({ birthDate: { $type: 'date' } }, { birthDate: 1, legacyId: 1, processNumber: 1 }).lean().cursor({ batchSize: 5000 });
  for await (const p of cursor) {
    counts.comData++;
    const current = p.birthDate as Date;
    let target = canonicalBirthDate(current);
    if (isCanonicalBirthDate(current)) counts.jaCanonicas++;

    const legacy = typeof p.legacyId === 'string' ? /^dentoral:(\d+)$/.exec(p.legacyId) : null;
    const dDay = legacy ? dentoral.get(Number(legacy[1])) ?? null : null;
    if (dDay) {
      const cmp = compareWithDentoral(birthDateInput(current), dDay);
      if (cmp === 'igual') counts.iguaisAoDentoral++;
      else {
        counts.diferemDoDentoral++;
        if (cmp === 'menos-um-dia') counts.menosUmDia++;
        csv.push([p.processNumber ?? '', birthDateInput(current), dDay, cmp === 'menos-um-dia' ? 'CDC com 1 dia a menos que o Dentoral' : 'diferente do Dentoral (ver com a receção)'].join(';'));
        if (cmp === 'menos-um-dia' && fixDentoral) {
          target = new Date(`${dDay}T00:00:00.000Z`);
          counts.aCorrigirDoDentoral++;
        }
      }
    }
    if (target.getTime() !== current.getTime()) {
      if (isCanonicalBirthDate(current) === false) counts.aNormalizar++;
      // condição com o valor atual: nunca sobrepõe uma alteração feita entretanto
      ops.push({ updateOne: { filter: { _id: p._id, birthDate: current }, update: { $set: { birthDate: target } } } });
    }
  }

  log(apply ? 'A gravar' : 'SIMULAÇÃO (nada foi gravado — usar --apply)', { ...counts, operacoes: ops.length });
  if (out) {
    writeFileSync(out, '\uFEFF' + csv.join('\n'), 'utf8');
    log(`CSV: ${out} (${csv.length - 1} fichas que diferem do Dentoral, sem nomes)`);
  }
  if (apply) {
    let modified = 0;
    for (let i = 0; i < ops.length; i += 1000) {
      const res = await Patient.bulkWrite(ops.slice(i, i + 1000), { ordered: false, timestamps: false });
      modified += res.modifiedCount;
    }
    log('datas acertadas', { alteradas: modified });
  }
});
