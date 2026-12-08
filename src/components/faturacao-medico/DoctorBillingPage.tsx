// 📄 src/components/faturacao-medico/DoctorBillingPage.tsx
// =============================================================================
// CDC Clínicas — Faturação do médico (pedidos de 04/12: 01, 19b, 19d)
// -----------------------------------------------------------------------------
// Um só ecrã, dois acessos (Victor B1, 07/12):
//   · Administração (/admin/faturacao-medico): todos os médicos, com total
//     por clínica; clicar num médico abre o relatório dele.
//   · Médico (/doutor/faturacao): só o seu, com os valores OCULTOS ao abrir.
// Relatório de um médico, no modelo do apuramento do Dentoral:
//   resumo (faturado, recebido, por receber, comissão, a pagar, parte da
//   clínica) → linhas por origem (Dentoral 01/12 / CDC) → tratamentos →
//   documentos. Filtros: clínica, dia, intervalo, mês, ano. Excel (CSV) e PDF.
// Sem descontos ao médico (Victor B2). Os totais vêm de
// lib/doctor-month-totals — o mesmo cálculo dos Relatórios.
// =============================================================================

import Link from 'next/link';
import mongoose from 'mongoose';
import { dbConnect } from '@/lib/mongodb';
import Doctor from '@/models/Doctor';
import { getActiveClinics } from '@/models/Clinic';
import { clinicsPostFirst } from '@/lib/post-clinic';
import { clinicLabel } from '@/lib/branding';
import { formatCents } from '@/lib/commissions';
import { lisbonToUtc } from '@/lib/availability';
import { parseBillingPeriod, billingPeriodDays, type BillingPeriod } from '@/lib/invoice-doctor';
import { lisbonMonthOf } from '@/lib/commission-accounting';
import {
  loadDoctorClinicTotals,
  rowPayable,
  rowClinicShare,
  type DoctorClinicRow,
} from '@/lib/doctor-month-totals';
import { loadDoctorBillingDetail, totalsByOrigin } from '@/lib/doctor-billing-data';
import { ExportCsvButton } from '@/components/relatorios/ExportCsvButton';
import { HiddenValues, PrintButton } from './BillingClient';

export interface BillingSearchParams {
  medico?: string;
  clinica?: string;
  dia?: string;
  ate?: string;
  mes?: string;
  ano?: string;
}

const card: React.CSSProperties = {
  backgroundColor: '#FFFFFF',
  border: '1px solid #EEF1F8',
  borderRadius: 14,
  overflow: 'hidden',
  marginBottom: 18,
};
const th: React.CSSProperties = {
  textAlign: 'left',
  padding: '9px 14px',
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  color: '#6A7186',
  borderBottom: '1px solid #EEF1F8',
  whiteSpace: 'nowrap',
};
const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
const td: React.CSSProperties = {
  padding: '8px 14px',
  fontSize: 13,
  color: '#1B2A6B',
  borderBottom: '1px solid #F4F6FB',
};
const tdNum: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' };
const tdTotal: React.CSSProperties = { ...tdNum, fontWeight: 800, backgroundColor: '#F7F9FD' };
const head: React.CSSProperties = { padding: '12px 14px', fontSize: 14, fontWeight: 700, color: '#1B2A6B', borderBottom: '1px solid #EEF1F8' };
const input: React.CSSProperties = { border: '1px solid #D8DEEF', borderRadius: 8, padding: '6px 8px', fontSize: 13, color: '#1B2A6B', backgroundColor: '#fff' };
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#6A7186' };

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function periodLabel(p: BillingPeriod): string {
  const dmy = (s: string) => s.split('-').reverse().join('/');
  if (p.kind === 'day') return dmy(p.day);
  if (p.kind === 'range') return `${dmy(p.from)} a ${dmy(p.to)}`;
  if (p.kind === 'year') return `Ano de ${p.year}`;
  const [y, m] = p.month.split('-').map(Number);
  return `${MONTHS[m - 1].charAt(0).toUpperCase()}${MONTHS[m - 1].slice(1)} de ${y}`;
}

function dateLisbon(d: Date | null): string {
  if (!d) return '—';
  return new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Lisbon' }).format(d);
}

const csvCents = (c: number) => (c / 100).toFixed(2).replace('.', ',');

/** Valor monetário (oculto no acesso do médico até "Mostrar valores") */
function Money({ cents, color }: { cents: number; color?: string }) {
  return (
    <span className='cdc-money' style={color ? { color } : undefined}>
      {formatCents(cents)}
    </span>
  );
}

function sumRows(rows: DoctorClinicRow[]) {
  return rows.reduce(
    (t, r) => ({
      n: t.n + r.n,
      produced: t.produced + r.producedCents,
      received: t.received + r.receivedCents,
      due: t.due + r.patientDueCents,
      pending: t.pending + r.pendingCents,
      payable: t.payable + rowPayable(r),
      clinic: t.clinic + rowClinicShare(r),
    }),
    { n: 0, produced: 0, received: 0, due: 0, pending: 0, payable: 0, clinic: 0 },
  );
}

export async function DoctorBillingPage({
  mode,
  sp,
  sessionDoctorId,
}: {
  mode: 'admin' | 'doctor';
  sp: BillingSearchParams;
  sessionDoctorId?: string | null;
}) {
  const basePath = mode === 'admin' ? '/admin/faturacao-medico' : '/doutor/faturacao';
  const period = parseBillingPeriod(sp, lisbonMonthOf(new Date()));
  const [fromDay, toDay] = billingPeriodDays(period);
  const start = lisbonToUtc(fromDay, 0);
  const end = lisbonToUtc(toDay, 0);

  await dbConnect();
  const clinics = await getActiveClinics().then(clinicsPostFirst);
  const clinicName = new Map(clinics.map(c => [String(c._id), clinicLabel(c)]));
  const clinicId = clinics.some(c => String(c._id) === sp.clinica) ? (sp.clinica as string) : '';

  const doctorId =
    mode === 'doctor'
      ? (sessionDoctorId ?? '')
      : mongoose.isValidObjectId(sp.medico ?? '')
        ? (sp.medico as string)
        : '';
  if (mode === 'doctor' && !doctorId) {
    return <p style={{ color: '#B3261E' }}>Esta conta não está ligada a um médico. Fale com a administração.</p>;
  }

  const allDoctors = await Doctor.find({ excludeFromReports: { $ne: true } }).select('name active').sort({ name: 1 }).lean();
  const doctorName = new Map(allDoctors.map(d => [String(d._id), String(d.name)]));

  const { rows } = await loadDoctorClinicTotals({ start, end, doctorId: doctorId || null, clinicId: clinicId || null });
  // Na lista de escolha: médicos ativos + quem tem movimento no período (sem
  // as fichas antigas do Dentoral: BACKOFFICE, ORTOPANTOMOGRAFO…)
  const withRows = new Set(rows.map(r => String(r._id)));
  const doctors = allDoctors.filter(
    d => (d.active !== false && !/^(BACKOFFICE|ORTOPANTOMOGRAFO|MONTEIRO)$/i.test(String(d.name)) && !/não identificado/i.test(String(d.name))) || withRows.has(String(d._id)) || String(d._id) === doctorId,
  );

  // ligação mantendo o período e a clínica
  const qs = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ dia: sp.dia, ate: sp.ate, mes: sp.mes, ano: sp.ano, clinica: clinicId, ...extra })) {
      if (v) p.set(k, v);
    }
    const s = p.toString();
    return s ? `${basePath}?${s}` : basePath;
  };

  const filters = (
    <form method='get' action={basePath} className='cdc-no-print' style={{ ...card, padding: 14, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
      {mode === 'admin' && (
        <label style={label}>
          Médico
          <select name='medico' defaultValue={doctorId} style={input}>
            <option value=''>Todos os médicos</option>
            {doctors.map(d => (
              <option key={String(d._id)} value={String(d._id)}>
                {String(d.name)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label style={label}>
        Clínica
        <select name='clinica' defaultValue={clinicId} style={input}>
          <option value=''>Todas</option>
          {clinics.map(c => (
            <option key={String(c._id)} value={String(c._id)}>
              {clinicLabel(c)}
            </option>
          ))}
        </select>
      </label>
      <label style={label}>
        Mês
        <input type='month' name='mes' defaultValue={period.kind === 'month' ? period.month : ''} style={input} />
      </label>
      <label style={label}>
        Dia (ou de)
        <input type='date' name='dia' defaultValue={period.kind === 'day' ? period.day : period.kind === 'range' ? period.from : ''} style={input} />
      </label>
      <label style={label}>
        Até (opcional)
        <input type='date' name='ate' defaultValue={period.kind === 'range' ? period.to : ''} style={input} />
      </label>
      <label style={label}>
        Ano inteiro
        <input type='number' name='ano' min={2010} max={2100} placeholder='—' defaultValue={period.kind === 'year' ? period.year : ''} style={{ ...input, width: 90 }} />
      </label>
      <button type='submit' style={{ ...input, backgroundColor: '#2743A6', color: '#fff', fontWeight: 700, cursor: 'pointer', border: 'none', padding: '8px 16px' }}>
        Filtrar
      </button>
      <span style={{ fontSize: 11, color: '#6A7186' }}>Dia e ano têm prioridade sobre o mês.</span>
    </form>
  );

  const title = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: '#1B2A6B', margin: 0 }}>
          Faturação do médico{doctorId ? ` · ${doctorName.get(doctorId) ?? ''}` : ''}
        </h1>
        <p style={{ fontSize: 13, color: '#6A7186', margin: '4px 0 0' }}>
          {periodLabel(period)} · {clinicId ? clinicName.get(clinicId) : 'Colombo e Buraca'}
        </p>
      </div>
      <PrintButton />
    </div>
  );

  // ------------------------------------------------------------------ todos
  if (!doctorId) {
    const byClinic = clinics
      .map(c => ({ id: String(c._id), name: clinicLabel(c), rows: rows.filter(r => r.clinicId === String(c._id)) }))
      .filter(c => c.rows.length > 0);
    const csvRows = byClinic.flatMap(c =>
      c.rows.map(r => [
        c.name,
        doctorName.get(String(r._id)) ?? '(removido)',
        String(r.n),
        csvCents(r.producedCents),
        csvCents(r.receivedCents),
        csvCents(r.patientDueCents),
        csvCents(rowPayable(r)),
        csvCents(r.pendingCents),
        csvCents(rowClinicShare(r)),
      ]),
    );
    return (
      <div className='print-area'>
        {title}
        {filters}
        <div className='cdc-no-print' style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
          <ExportCsvButton
            filename={`faturacao-medicos-${fromDay}.csv`}
            label='Excel'
            headers={['Clínica', 'Médico', 'Atos', 'Faturado', 'Recebido', 'Por receber (pacientes)', 'Comissão a pagar', 'Comissão por receber', 'Parte da clínica']}
            rows={csvRows}
          />
        </div>
        {byClinic.length === 0 && <p style={{ color: '#6A7186' }}>Sem atos nem pagamentos neste período.</p>}
        {byClinic.map(c => {
          const t = sumRows(c.rows);
          return (
            <div key={c.id} style={card}>
              <div style={head}>{c.name}</div>
              <div className='cdc-table-scroll'>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={th}>Médico</th>
                      <th style={thNum}>Atos</th>
                      <th style={thNum}>Faturado</th>
                      <th style={thNum}>Recebido</th>
                      <th style={thNum}>Por receber</th>
                      <th style={thNum}>Comissão a pagar</th>
                      <th style={thNum}>Comissão por receber</th>
                      <th style={thNum}>Parte da clínica</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.rows.map(r => (
                      <tr key={r.key}>
                        <td style={td}>
                          <Link href={qs({ medico: String(r._id), clinica: c.id })} style={{ color: '#2743A6', fontWeight: 600, textDecoration: 'none' }}>
                            {doctorName.get(String(r._id)) ?? '(removido)'}
                          </Link>
                        </td>
                        <td style={tdNum}>{r.n}</td>
                        <td style={tdNum}><Money cents={r.producedCents} /></td>
                        <td style={tdNum}><Money cents={r.receivedCents} color='#0F7B4D' /></td>
                        <td style={tdNum}>{r.patientDueCents ? <Money cents={r.patientDueCents} color='#B3261E' /> : '—'}</td>
                        <td style={tdNum}><Money cents={rowPayable(r)} /></td>
                        <td style={tdNum}>{r.pendingCents ? <Money cents={r.pendingCents} /> : '—'}</td>
                        <td style={tdNum}><Money cents={rowClinicShare(r)} /></td>
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...tdTotal, textAlign: 'left' }}>Total {c.name}</td>
                      <td style={tdTotal}>{t.n}</td>
                      <td style={tdTotal}><Money cents={t.produced} /></td>
                      <td style={tdTotal}><Money cents={t.received} /></td>
                      <td style={tdTotal}><Money cents={t.due} /></td>
                      <td style={tdTotal}><Money cents={t.payable} /></td>
                      <td style={tdTotal}><Money cents={t.pending} /></td>
                      <td style={tdTotal}><Money cents={t.clinic} /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
        <Notes />
      </div>
    );
  }

  // -------------------------------------------------------------- um médico
  const { acts, documents } = await loadDoctorBillingDetail({ start, end, doctorId, clinicId: clinicId || null });
  const t = sumRows(rows);
  const origins = totalsByOrigin(acts.filter(a => a.status !== 'anulado depois do período'));
  const docTotal = documents.reduce((s, d) => s + d.doctorCents, 0);
  const name = doctorName.get(doctorId) ?? 'medico';
  const fileBase = `faturacao-${name.toLowerCase().replace(/[^a-z0-9]+/gi, '-')}-${fromDay}`;

  const summary: [string, number, string?][] = [
    ['Faturado', t.produced],
    ['Recebido', t.received, '#0F7B4D'],
    ['Por receber (pacientes)', t.due, t.due ? '#B3261E' : undefined],
    ['Comissão a pagar', t.payable],
    ['Comissão por receber', t.pending],
    ['Parte da clínica', t.clinic],
  ];

  const content = (
    <div className='print-area'>
      {title}
      {filters}
      {mode === 'admin' && (
        <p className='cdc-no-print' style={{ margin: '0 0 12px', fontSize: 13 }}>
          <Link href={qs({})} style={{ color: '#2743A6' }}>← Todos os médicos</Link>
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 18 }}>
        {summary.map(([l, cents, color]) => (
          <div key={l} style={{ ...card, marginBottom: 0, padding: '12px 14px' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#6A7186', textTransform: 'uppercase' }}>{l}</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: color ?? '#1B2A6B', marginTop: 4 }}>
              <Money cents={cents} />
            </div>
          </div>
        ))}
      </div>

      {/* 19d: linhas por origem e por clínica */}
      <div style={card}>
        <div style={head}>Resumo</div>
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Linha</th>
                <th style={thNum}>Atos</th>
                <th style={thNum}>Faturado</th>
              </tr>
            </thead>
            <tbody>
              {(['Dentoral 01/12', 'CDC'] as const)
                .filter(o => origins[o].n > 0)
                .map(o => (
                  <tr key={o}>
                    <td style={td}>{o === 'Dentoral 01/12' ? '01/12 — faturado no Dentoral' : 'CDC'}</td>
                    <td style={tdNum}>{origins[o].n}</td>
                    <td style={tdNum}><Money cents={origins[o].cents} /></td>
                  </tr>
                ))}
              {rows.map(r => (
                <tr key={r.key}>
                  <td style={td}>
                    {clinicName.get(r.clinicId) ?? 'Clínica'}: recebido <Money cents={r.receivedCents} /> · comissão{' '}
                    <Money cents={rowPayable(r)} />
                    {r.adjN > 0 && <> (inclui estornos <Money cents={r.adjCommissionCents} />)</>} · parte da clínica{' '}
                    <Money cents={rowClinicShare(r)} />
                  </td>
                  <td style={tdNum}>{r.n}</td>
                  <td style={tdNum}><Money cents={r.producedCents} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tratamentos */}
      <div style={card}>
        <div style={{ ...head, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Tratamentos ({acts.length})</span>
          <span className='cdc-no-print'>
            <ExportCsvButton
              filename={`${fileBase}-tratamentos.csv`}
              label='Excel'
              headers={['Data', 'Clínica', 'N.º processo', 'Paciente', 'Tratamento', 'Dentes', 'Valor', 'Comissão', 'Origem', 'Documento', 'Estado']}
              rows={acts.map(a => [
                dateLisbon(a.executedAt),
                clinicName.get(a.clinicId) ?? '',
                a.processNumber != null ? String(a.processNumber) : '',
                a.patientName,
                a.name,
                a.teeth,
                csvCents(a.priceCents),
                csvCents(a.commissionCents),
                a.origin,
                a.document,
                a.status,
              ])}
            />
          </span>
        </div>
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Paciente</th>
                <th style={th}>Tratamento</th>
                <th style={th}>Dentes</th>
                <th style={thNum}>Valor</th>
                <th style={thNum}>Comissão</th>
                <th style={th}>Documento</th>
                <th style={th}>Estado</th>
              </tr>
            </thead>
            <tbody>
              {acts.map(a => (
                <tr key={a.id} style={a.status === 'anulado depois do período' ? { opacity: 0.55 } : undefined}>
                  <td style={td}>{dateLisbon(a.executedAt)}</td>
                  <td style={td}>
                    {a.patientName}
                    {a.processNumber != null && <span style={{ color: '#6A7186' }}> · n.º {a.processNumber}</span>}
                  </td>
                  <td style={td}>{a.name}</td>
                  <td style={td}>{a.teeth || '—'}</td>
                  <td style={tdNum}><Money cents={a.priceCents} /></td>
                  <td style={tdNum}><Money cents={a.commissionCents} /></td>
                  <td style={td}>{a.document}</td>
                  <td style={td}>{a.status}</td>
                </tr>
              ))}
              {acts.length === 0 && (
                <tr>
                  <td style={td} colSpan={8}>Sem tratamentos neste período.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Documentos */}
      <div style={card}>
        <div style={{ ...head, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Documentos ({documents.length})</span>
          <span className='cdc-no-print'>
            <ExportCsvButton
              filename={`${fileBase}-documentos.csv`}
              label='Excel'
              headers={['Data', 'Clínica', 'Documento', 'Origem', 'N.º processo', 'Paciente', 'Total', 'Do médico', 'Em dívida', 'Estado']}
              rows={documents.map(d => [
                dateLisbon(d.date),
                clinicName.get(d.clinicId) ?? '',
                d.number,
                d.origin,
                d.processNumber != null ? String(d.processNumber) : '',
                d.patientName,
                csvCents(d.totalCents),
                csvCents(d.doctorCents),
                csvCents(d.dueCents),
                d.state,
              ])}
            />
          </span>
        </div>
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>Data</th>
                <th style={th}>Documento</th>
                <th style={th}>Paciente</th>
                <th style={thNum}>Total</th>
                <th style={thNum}>Do médico</th>
                <th style={thNum}>Em dívida</th>
                <th style={th}>Estado</th>
              </tr>
            </thead>
            <tbody>
              {documents.map(d => (
                <tr key={d.key}>
                  <td style={td}>{dateLisbon(d.date)}</td>
                  <td style={td}>
                    {d.number}
                    {d.origin === 'Dentoral 01/12' && <span style={{ color: '#6A7186' }}> · Dentoral</span>}
                  </td>
                  <td style={td}>
                    {d.patientName}
                    {d.processNumber != null && <span style={{ color: '#6A7186' }}> · n.º {d.processNumber}</span>}
                  </td>
                  <td style={tdNum}><Money cents={d.totalCents} /></td>
                  <td style={tdNum}><Money cents={d.doctorCents} /></td>
                  <td style={tdNum}>{d.dueCents ? <Money cents={d.dueCents} color='#B3261E' /> : '—'}</td>
                  <td style={td}>{d.state}</td>
                </tr>
              ))}
              {documents.length > 0 && (
                <tr>
                  <td style={{ ...tdTotal, textAlign: 'left' }} colSpan={4}>Total do médico nos documentos</td>
                  <td style={tdTotal}><Money cents={docTotal} /></td>
                  <td style={tdTotal} colSpan={2} />
                </tr>
              )}
              {documents.length === 0 && (
                <tr>
                  <td style={td} colSpan={7}>Sem documentos neste período.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <Notes />
    </div>
  );

  return <HiddenValues startHidden={mode === 'doctor'}>{content}</HiddenValues>;
}

function Notes() {
  return (
    <p style={{ fontSize: 11, color: '#6A7186', lineHeight: 1.5 }}>
      Faturado = valor dos atos feitos no período (sem descontos ao médico). Recebido = pagamentos do período, divididos pelos atos
      de cada fatura; inclui as faturas do Dentoral de 01/12. Por receber = o que os pacientes ainda devem destes atos, hoje.
      Comissão a pagar = atos até 02/12 no mês em que foram feitos + atos desde 03/12 no mês em que o paciente paga, com os estornos.
      Comissão por receber = comissão de atos já feitos que só se paga quando o paciente pagar. Parte da clínica = recebido −
      comissão a pagar. Os mesmos números dos Relatórios.
    </p>
  );
}
