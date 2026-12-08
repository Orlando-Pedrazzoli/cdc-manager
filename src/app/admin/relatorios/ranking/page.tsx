// 📄 src/app/admin/relatorios/ranking/page.tsx
// =============================================================================
// CDC Clínicas — Ranking dos médicos (pedidos de 04/12, ponto 20; Victor B3)
// Ordem por faturado; pacientes, atos, orçamentos apresentados, tempo médio
// (chegada → cobrança), turnos (dias trabalhados). Filtros: dia, intervalo,
// mês, ano e clínica. Excel (CSV) e PDF. Só administração. Clicar num médico
// abre a Faturação do médico com o mesmo período.
// =============================================================================

import Link from 'next/link';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Doctor from '@/models/Doctor';
import { getActiveClinics } from '@/models/Clinic';
import { clinicsPostFirst } from '@/lib/post-clinic';
import { clinicLabel } from '@/lib/branding';
import { formatCents } from '@/lib/commissions';
import { lisbonToUtc } from '@/lib/availability';
import { lisbonMonthOf } from '@/lib/commission-accounting';
import { parseBillingPeriod, billingPeriodDays } from '@/lib/invoice-doctor';
import { loadDoctorRanking } from '@/lib/doctor-ranking';
import { ExportCsvButton } from '@/components/relatorios/ExportCsvButton';
import { PrintButton } from '@/components/faturacao-medico/BillingClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Ranking dos médicos' };

const th: React.CSSProperties = { textAlign: 'left', padding: '9px 12px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', color: '#6A7186', borderBottom: '1px solid #EEF1F8', whiteSpace: 'nowrap' };
const thNum: React.CSSProperties = { ...th, textAlign: 'right' };
const td: React.CSSProperties = { padding: '8px 12px', fontSize: 13, color: '#1B2A6B', borderBottom: '1px solid #F4F6FB' };
const tdNum: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' };
const input: React.CSSProperties = { border: '1px solid #D8DEEF', borderRadius: 8, padding: '6px 8px', fontSize: 13, color: '#1B2A6B', backgroundColor: '#fff' };
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#6A7186' };

const fmtMin = (m: number | null) => (m == null ? '—' : m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`);
const csvCents = (c: number) => (c / 100).toFixed(2).replace('.', ',');

export default async function RankingPage({
  searchParams,
}: {
  searchParams: Promise<{ clinica?: string; dia?: string; ate?: string; mes?: string; ano?: string }>;
}) {
  const session = await auth();
  if (!session?.user || session.user.role !== 'admin') {
    return <p style={{ color: '#6A7186' }}>Só a administração vê o ranking dos médicos.</p>;
  }
  const sp = await searchParams;
  const period = parseBillingPeriod(sp, lisbonMonthOf(new Date()));
  const [fromDay, toDay] = billingPeriodDays(period);
  const start = lisbonToUtc(fromDay, 0);
  const end = lisbonToUtc(toDay, 0);

  await dbConnect();
  const clinics = await getActiveClinics().then(clinicsPostFirst);
  const clinicId = clinics.some(c => String(c._id) === sp.clinica) ? (sp.clinica as string) : '';
  const [rows, doctors] = await Promise.all([
    loadDoctorRanking({ start, end, clinicId: clinicId || null }),
    Doctor.find({}).select('name').lean(),
  ]);
  const name = new Map(doctors.map(d => [String(d._id), String(d.name)]));
  const dmy = (s: string) => s.split('-').reverse().join('/');
  const [ty, tm, tday] = toDay.split('-').map(Number);
  const lastDay = new Date(Date.UTC(ty, tm - 1, tday - 1)).toISOString().slice(0, 10); // fim exclusivo → último dia
  const periodText = fromDay === lastDay ? dmy(fromDay) : `${dmy(fromDay)} a ${dmy(lastDay)}`;
  const billingLink = (doctorId: string) => {
    const p = new URLSearchParams({ medico: doctorId });
    for (const [k, v] of Object.entries({ dia: sp.dia, ate: sp.ate, mes: sp.mes, ano: sp.ano, clinica: clinicId })) if (v) p.set(k, v);
    return `/admin/faturacao-medico?${p.toString()}`;
  };

  return (
    <div className='print-area'>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#1B2A6B', margin: 0 }}>Ranking dos médicos</h1>
          <p style={{ fontSize: 13, color: '#6A7186', margin: '4px 0 0' }}>
            {periodText} · {clinicId ? clinicLabel(clinics.find(c => String(c._id) === clinicId)!) : 'Colombo e Buraca'} · ordem por faturado
          </p>
        </div>
        <div className='cdc-no-print' style={{ display: 'flex', gap: 8 }}>
          <ExportCsvButton
            filename={`ranking-medicos-${fromDay}.csv`}
            label='Excel'
            headers={['Posição', 'Médico', 'Faturado', 'Pacientes', 'Atos', 'Orçamentos apresentados', 'Valor dos orçamentos', 'Orçamentos aceites', 'Tempo médio (min)', 'Turnos (dias)', 'Comissão a pagar', 'Parte da clínica']}
            rows={rows.map((r, i) => [
              String(i + 1),
              name.get(r.doctorId) ?? '(removido)',
              csvCents(r.producedCents),
              String(r.patients),
              String(r.acts),
              String(r.plansPresented),
              csvCents(r.plansPresentedCents),
              String(r.plansAccepted),
              r.avgMinutes == null ? '' : String(r.avgMinutes),
              String(r.days),
              csvCents(r.payableCents),
              csvCents(r.clinicShareCents),
            ])}
          />
          <PrintButton />
        </div>
      </div>

      <form method='get' action='/admin/relatorios/ranking' className='cdc-no-print' style={{ backgroundColor: '#fff', border: '1px solid #EEF1F8', borderRadius: 14, padding: 14, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', marginBottom: 18 }}>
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
      </form>

      <div style={{ backgroundColor: '#fff', border: '1px solid #EEF1F8', borderRadius: 14, overflow: 'hidden' }}>
        <div className='cdc-table-scroll'>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thNum}>#</th>
                <th style={th}>Médico</th>
                <th style={thNum}>Faturado</th>
                <th style={thNum}>Pacientes</th>
                <th style={thNum}>Atos</th>
                <th style={thNum}>Orçamentos apresentados</th>
                <th style={thNum}>Aceites</th>
                <th style={thNum}>Tempo médio</th>
                <th style={thNum}>Turnos</th>
                <th style={thNum}>Comissão</th>
                <th style={thNum}>Parte da clínica</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.doctorId}>
                  <td style={{ ...tdNum, color: '#6A7186' }}>{i + 1}</td>
                  <td style={td}>
                    <Link href={billingLink(r.doctorId)} style={{ color: '#2743A6', fontWeight: 600, textDecoration: 'none' }}>
                      {name.get(r.doctorId) ?? '(removido)'}
                    </Link>
                  </td>
                  <td style={tdNum}>{formatCents(r.producedCents)}</td>
                  <td style={tdNum}>{r.patients}</td>
                  <td style={tdNum}>{r.acts}</td>
                  <td style={tdNum}>
                    {r.plansPresented}
                    {r.plansPresented > 0 && <span style={{ color: '#6A7186', fontWeight: 400 }}> · {formatCents(r.plansPresentedCents)}</span>}
                  </td>
                  <td style={tdNum}>{r.plansAccepted}</td>
                  <td style={tdNum}>{fmtMin(r.avgMinutes)}</td>
                  <td style={tdNum}>{r.days}</td>
                  <td style={tdNum}>{formatCents(r.payableCents)}</td>
                  <td style={tdNum}>{formatCents(r.clinicShareCents)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td style={td} colSpan={11}>Sem atividade neste período.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <p style={{ fontSize: 11, color: '#6A7186', lineHeight: 1.5, marginTop: 10 }}>
        Faturado, comissão e parte da clínica: os mesmos números dos Relatórios e da Faturação do médico. Pacientes: pacientes
        diferentes nos atos. Orçamentos apresentados: planos apresentados ao paciente no período (valor com desconto) e quantos foram
        aceites. Tempo médio: da chegada à cobrança (sem cobrança, até ao fim da consulta). Turnos: dias com consultas concluídas.
      </p>
    </div>
  );
}
