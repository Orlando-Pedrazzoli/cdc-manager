// 📄 scripts/migracao/03-patients.ts
// =============================================================================
// Passo 3 — paciente (+ segsoc, autoriza) → Patient
//
// · processNumber = PMecano (continuidade do nº de processo)
// · legacyId      = `dentoral:${PMecano}`
// · Fotos (PFoto) NÃO são lidas aqui (6,4 GB) — ver 10-photos.ts
// · Campos sem lugar no modelo vão para legacyData (nº beneficiário, titular,
//   BI/CC, flags de pagamento, autorizações de contacto, etc.)
// · Consentimentos: o Dentoral regista autorizações SEM data → não se inventa
//   uma data de consentimento; ficam em legacyData.autoriza para a clínica
//   confirmar no fluxo RGPD do CDC (P10).
// · Estado civil: 'Solteiro' é o default do Dentoral (99,8 %) → só se migra
//   quando é outro valor.
//
// --origem buraca (30/11/2026):
// · processNumber = 500000 + PMecano (o n.º antigo fica em legacyData.buraca.processo
//   e a pesquisa por "1234" encontra o 501234) · legacyId = buraca:dentoral:<PMecano>
// · Quem já tem ficha no Colombo NÃO é duplicado (regra em lib/buraca.ts →
//   decideMerge): a ficha do Colombo recebe legacyData.buraca e só se
//   preenchem os contactos que lá estiverem vazios. Os casos duvidosos entram
//   como ficha nova e vão para C:\cdc\inventario\buraca-pacientes-revisao.csv
//   (para o Victor juntar à mão, se forem a mesma pessoa).
// =============================================================================

import { mkdirSync, writeFileSync } from 'node:fs';
import { runScript, q, pageByKey, str, yn, nif, postalCode, phoneE164, email, lisbonDate, log, progress, upsertByLegacyId, loadDoctorMap, dk, IS_BURACA, BURACA_PROCESS_OFFSET, type UpsertStats } from './lib/common';
import { safeCols } from './lib/dyn';
import { decideMerge, normName, dayKey, csvLine, type MergeCandidate } from './lib/buraca';

const REVIEW_DIR = 'C:\\cdc\\inventario';
const REVIEW_CSV = `${REVIEW_DIR}\\buraca-pacientes-revisao.csv`;

type Pac = Record<string, any>;

const MARITAL: Record<string, string> = { Casado: 'casado', Divorciado: 'divorciado', Viuvo: 'viuvo' };

void runScript('03-patients', async args => {
  const { Patient } = await import('@/models');

  const doctorMap = await loadDoctorMap();
  const merger = IS_BURACA ? await buracaMerger(Patient) : null;
  const profissa = new Map((await q<{ PFCod: number; PFNome: string }>('SELECT PFCod, PFNome FROM profissa')).map(r => [Number(r.PFCod), str(r.PFNome, 80)]));
  const nac = new Map((await q<{ NacCod: number; NacDesc: string }>('SELECT NacCod, NacDesc FROM nacionalidade')).map(r => [Number(r.NacCod), str(r.NacDesc, 60)]));
  const segsoc = new Map<number, { NumSSoc: string | null; CentroSaude: string | null; CodCartao: string | null }>();
  for (const r of await q<any>('SELECT Pac, CodCartao, NumSSoc, CentroSaude FROM segsoc')) segsoc.set(Number(r.Pac), r);
  const autoriza = new Map<number, any>();
  for (const r of await q<any>('SELECT * FROM autoriza')) autoriza.set(Number(r.Pac), r);

  const [{ n: total }] = await q<{ n: number }>('SELECT COUNT(*) n FROM paciente');
  log(`paciente: ${total} linhas; segsoc ${segsoc.size}; autoriza ${autoriza.size}`);

  const stats: UpsertStats = { inserted: 0, updated: 0, skipped: 0 };
  let done = 0;
  const t0 = Date.now();

  const sql = `
    SELECT ${await safeCols('paciente', `PMecano, PNome, PProcesso, PDiaProces, PMorada, PLocalid, PCodPos, PNascim, PTlfEmpr, PTlfCasa,
           PContrib, PBenefi, PTitular, PEntidade, PProfis, PMascul, PECivil, PFilhos, PPai, PMae,
           PApresent, PUltCons, PEmail, PCorresp, PMeses, PMedico, PMemoObs, PIndicadoPor, PTMovel,
           PTitulo, PNumBI, PDataBI, PPayWarning, PIsento, MotivoConsulta, PFalecido, PNacionalidade,
           PBloqueado, PAnonimo, pValidadeCC, RefClinica,
           (PFoto IS NOT NULL AND LENGTH(PFoto) > 0) AS temFoto`)}
    FROM paciente WHERE PMecano > ? ORDER BY PMecano LIMIT ?`;

  for await (const rows of pageByKey<Pac>(sql, r => Number(r.PMecano), args.batch)) {
    const docs: Record<string, any>[] = [];
    for (const p of rows) {
      if (done >= args.limit) break;
      done++;
      const mecano = Number(p.PMecano);
      const ss = segsoc.get(mecano);
      const aut = autoriza.get(mecano);
      const birth = lisbonDate(p.PNascim);
      const created = lisbonDate(p.PDiaProces) ?? lisbonDate(p.PApresent) ?? new Date('2010-01-01T00:00:00Z');
      const anonymized = yn(p.PAnonimo);
      const deceased = yn(p.PFalecido);
      const mobile = phoneE164(p.PTMovel);
      const home = phoneE164(p.PTlfCasa);
      const work = phoneE164(p.PTlfEmpr);
      const sns = String(ss?.NumSSoc ?? '').replace(/\D/g, '');
      const notesParts = [str(p.PMemoObs), str(p.MotivoConsulta) ? `Motivo consulta (Dentoral): ${str(p.MotivoConsulta)}` : null, yn(p.PPayWarning) ? 'AVISO PAGAMENTO (Dentoral)' : null].filter(Boolean);

      docs.push({
        legacyId: dk(mecano),
        processNumber: IS_BURACA ? BURACA_PROCESS_OFFSET + mecano : mecano,
        name: anonymized ? `Paciente anonimizado ${IS_BURACA ? 'Buraca ' : ''}${mecano}` : (str(p.PNome, 160) ?? `Paciente ${mecano}`),
        birthDate: birth,
        nif: anonymized ? null : nif(p.PContrib),
        sex: p.PMascul === 'Feminino' ? 'F' : p.PMascul === 'Masculino' ? 'M' : null,
        snsNumber: /^\d{9}$/.test(sns) ? sns : null,
        homePhone: home ?? work ?? null,
        emergencyContact: { name: null, phone: null },
        insurance: { company: null, cardNumber: null },
        relatives: [],
        phone: anonymized ? null : (mobile ?? home ?? work ?? null),
        email: anonymized ? null : email(p.PEmail),
        address: {
          street: anonymized ? null : str(p.PMorada, 200),
          postalCode: postalCode(p.PCodPos),
          city: str(p.PLocalid, 80),
        },
        profession: profissa.get(Number(p.PProfis)) ?? null,
        maritalStatus: MARITAL[String(p.PECivil)] ?? null,
        nationality: nac.get(Number(p.PNacionalidade)) ?? null,
        referredBy: str(p.PIndicadoPor, 120),
        deceasedAt: deceased ? (lisbonDate(p.PUltCons) ?? created) : null,
        photoPublicId: null,
        preferredChannel: mobile ? 'sms' : 'phone',
        preferredDoctorId: doctorMap.get(dk(p.PMedico)) ?? null,
        notes: (IS_BURACA ? [`Ficha da Clínica Dentária da Buraca (Dentoral n.º ${mecano}).`, ...notesParts] : notesParts).join('\n').slice(0, 2000) || null,
        consents: { dataProcessingAt: null, remindersAt: null, marketingAt: null, gdprSignedAt: null, gdprDocumentId: null },
        status: anonymized ? 'anonymized' : yn(p.PBloqueado) ? 'inactive' : 'active',
        anonymizedAt: anonymized ? created : null,
        legacyData: {
          ...(IS_BURACA ? { buraca: { processo: mecano }, clinicaOrigem: 'buraca' } : {}),
          processo: str(p.PProcesso),
          titulo: str(p.PTitulo),
          beneficiario: str(p.PBenefi),
          titular: str(p.PTitular),
          entidade: Number(p.PEntidade),
          profissaoCod: Number(p.PProfis),
          filhos: Number(p.PFilhos),
          pai: str(p.PPai),
          mae: str(p.PMae),
          apresentacao: p.PApresent,
          ultimaConsulta: p.PUltCons,
          correspondencia: p.PCorresp,
          meses: Number(p.PMeses),
          medicoCod: Number(p.PMedico),
          numBI: anonymized ? null : str(p.PNumBI),
          dataBI: p.PDataBI,
          validadeCC: p.pValidadeCC,
          payWarning: yn(p.PPayWarning),
          isento: yn(p.PIsento),
          bloqueado: yn(p.PBloqueado),
          temFoto: Number(p.temFoto) === 1,
          telefonesRaw: { movel: str(p.PTMovel), casa: str(p.PTlfCasa), empresa: str(p.PTlfEmpr) },
          nifRaw: nif(p.PContrib) ? null : str(p.PContrib),
          codPostalRaw: postalCode(p.PCodPos) ? null : str(p.PCodPos),
          segsoc: ss ? { numSSoc: str(ss.NumSSoc), centroSaude: str(ss.CentroSaude), codCartao: str(ss.CodCartao) } : null,
          autoriza: aut ? { sms: yn(aut.aut_SMS), email: yn(aut.aut_email), tel: yn(aut.aut_tel), correio: yn(aut.aut_correio), noticias: yn(aut.info_noticias), newsletters: yn(aut.info_NewsLetters), campanhas: yn(aut.info_Campanhas), inqueritos: yn(aut.info_Inqueritos), marcacoes: yn(aut.info_marcacoes) } : null,
        },
        createdAt: created,
      });
    }
    const toUpsert = merger ? await merger.apply(docs, args) : docs;
    await upsertByLegacyId(Patient, toUpsert, args, stats);
    progress('patients', done, Number(total), t0);
    if (done >= args.limit) break;
  }
  console.log();
  log('patients', stats);
  if (merger) merger.report();
});

// -----------------------------------------------------------------------------
// Buraca: junção às fichas do Colombo (decideMerge) + lista de revisão
// -----------------------------------------------------------------------------
async function buracaMerger(Patient: any) {
  // fichas que NÃO vieram da Buraca (Colombo migrado + criadas no CDC)
  const byNif = new Map<string, MergeCandidate[]>();
  const byNameBirth = new Map<string, MergeCandidate[]>();
  const linkedTo = new Map<string, number>(); // _id do Colombo → processo da Buraca já ligado
  const cursor = Patient.find(
    { legacyId: { $not: /^buraca:/ } },
    { name: 1, birthDate: 1, nif: 1, processNumber: 1, status: 1, 'legacyData.buraca.processo': 1 },
  ).lean().cursor({ batchSize: 5000 });
  let n = 0;
  for await (const p of cursor) {
    n++;
    const c: MergeCandidate = { _id: p._id, name: p.name, birthDate: p.birthDate ?? null, processNumber: p.processNumber ?? null, status: p.status };
    if (p.nif) (byNif.get(p.nif) ?? byNif.set(p.nif, []).get(p.nif)!).push(c);
    const k = `${normName(p.name)}|${dayKey(p.birthDate)}`;
    if (p.birthDate && normName(p.name)) (byNameBirth.get(k) ?? byNameBirth.set(k, []).get(k)!).push(c);
    const linked = p.legacyData?.buraca?.processo;
    if (typeof linked === 'number') linkedTo.set(String(p._id), linked);
  }
  // fichas da Buraca já criadas numa corrida anterior: ficam como estão (não se juntam depois)
  const existingNew = new Set<string>((await Patient.find({ legacyId: /^buraca:dentoral:/ }, { legacyId: 1 }).lean()).map((p: any) => String(p.legacyId)));
  log(`Buraca: ${n} fichas no CDC para comparar · ${linkedTo.size} já ligadas à Buraca · ${existingNew.size} fichas da Buraca já criadas`);

  const review: string[] = [csvLine(['motivo', 'buraca_n', 'buraca_nome', 'buraca_nascimento', 'buraca_nif', 'cdc_processo', 'cdc_nome', 'cdc_nascimento'])];
  const counts = { juntados: 0, porNome: 0, porNascimento: 0, porAmbos: 0, novos: 0, paraRever: 0, jaLigados: 0 };

  return {
    async apply(docs: Record<string, any>[], args: { dryRun: boolean; update: boolean }): Promise<Record<string, any>[]> {
      const keep: Record<string, any>[] = [];
      const ops: any[] = [];
      for (const d of docs) {
        const processo = d.legacyData.buraca.processo as number;
        if (existingNew.has(d.legacyId) || d.status === 'anonymized') { keep.push(d); counts.novos++; continue; }
        const dec = decideMerge(
          { name: d.name, birthDate: d.birthDate, nif: d.nif },
          d.nif ? byNif.get(d.nif) ?? [] : [],
          d.birthDate ? byNameBirth.get(`${normName(d.name)}|${dayKey(d.birthDate)}`) ?? [] : [],
        );
        if (dec.kind === 'merge') {
          const tid = String(dec.target._id);
          const prev = linkedTo.get(tid);
          if (prev === processo) { counts.jaLigados++; if (!args.update) continue; }
          else if (prev !== undefined) {
            // a ficha do Colombo já está ligada a OUTRO paciente da Buraca → este fica à parte
            counts.novos++; counts.paraRever++;
            review.push(csvLine([`NIF igual, mas a ficha do Colombo já está ligada à Buraca n.º ${prev}`, processo, d.name, d.birthDate, d.nif, dec.target.processNumber, dec.target.name, dec.target.birthDate]));
            keep.push(d);
            continue;
          }
          linkedTo.set(tid, processo);
          counts.juntados++;
          if (dec.by === 'nome') counts.porNome++; else if (dec.by === 'nascimento') counts.porNascimento++; else counts.porAmbos++;
          const buraca = { processo, nome: d.name, nif: d.nif, nascimento: d.birthDate, telefone: d.phone, email: d.email, juntadoPor: dec.by, dados: d.legacyData };
          const fill = (field: string, v: unknown) => ({ $ifNull: [`$${field}`, { $literal: v ?? null }] });
          ops.push({ updateOne: { filter: { _id: dec.target._id }, update: [{ $set: {
            legacyData: { $mergeObjects: [{ $ifNull: ['$legacyData', {}] }, { buraca: { $literal: buraca } }] },
            phone: fill('phone', d.phone),
            email: fill('email', d.email),
            birthDate: fill('birthDate', d.birthDate),
            snsNumber: fill('snsNumber', d.snsNumber),
          } }] } });
          continue;
        }
        counts.novos++;
        if (dec.review) {
          counts.paraRever++;
          for (const o of dec.review.others) review.push(csvLine([dec.review.reason, processo, d.name, d.birthDate, d.nif, o.processNumber, o.name, o.birthDate]));
        }
        keep.push(d);
      }
      // driver nativo: atualização por pipeline (não passa pelo cast do mongoose)
      if (!args.dryRun && ops.length) await Patient.collection.bulkWrite(ops, { ordered: false });
      return keep;
    },
    report() {
      log('Buraca — pacientes', counts);
      try {
        mkdirSync(REVIEW_DIR, { recursive: true });
        writeFileSync(REVIEW_CSV, '\ufeff' + review.join('\r\n'), 'utf8');
        log(`lista de revisão (${review.length - 1} linhas): ${REVIEW_CSV}`);
      } catch {
        log(`lista de revisão (${review.length - 1} linhas) — não foi possível gravar ${REVIEW_CSV}; primeiras linhas:\n${review.slice(0, 30).join('\n')}`);
      }
    },
  };
}
