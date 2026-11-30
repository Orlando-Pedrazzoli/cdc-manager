// 📄 src/components/orcamentos/PatientBudgets.tsx
// =============================================================================
// CDC Clínicas — Ficha do paciente (gestão e receção): separador "Orçamentos"
// -----------------------------------------------------------------------------
// Pedidos de 30/11 (04), ajuste das 14:19: o separador que o médico já tem
// passa a existir também para a receção e a gestão. Lista os planos e
// orçamentos do paciente (todos os médicos), do mais recente para o mais
// antigo, com número, médico, data, estado, valor e "Imprimir" (A4).
// Só leitura: os planos fazem-se e alteram-se no odontograma.
// =============================================================================

import { dbConnect } from '@/lib/mongodb';
import TreatmentPlan from '@/models/TreatmentPlan';
import Doctor from '@/models/Doctor';
import { formatCents } from '@/lib/commissions';
import { shortDatePt } from '@/lib/document-merge';
import { PrintBudgetLink } from '@/components/orcamentos/PrintBudgetLink';

const STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  proposed: 'Proposto',
  approved: 'Aprovado',
  'in-progress': 'Em execução',
  completed: 'Concluído',
  declined: 'Recusado',
  expired: 'Expirado',
};
const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  draft: { bg: '#EAECF3', fg: '#3D4257' },
  proposed: { bg: '#FFF4DE', fg: '#8A5A00' },
  approved: { bg: '#E0F5EA', fg: '#0F7B4D' },
  'in-progress': { bg: '#E4EBFF', fg: '#2743A6' },
  completed: { bg: '#1B2A6B', fg: '#FFFFFF' },
  declined: { bg: '#F6E4E3', fg: '#B3261E' },
  expired: { bg: '#F6E4E3', fg: '#B3261E' },
};

const th = {
  textAlign: 'left' as const,
  padding: '8px 10px',
  fontSize: '12px',
  fontWeight: 700,
  color: '#6A7186',
  borderBottom: '1px solid #E4E8F2',
};
const td = {
  padding: '10px',
  fontSize: '13px',
  color: '#1C2233',
  borderBottom: '1px solid #F0F2F8',
  verticalAlign: 'top' as const,
};

export async function PatientBudgets({ patientId }: { patientId: string }) {
  await dbConnect();
  const plans = await TreatmentPlan.find({ patientId })
    .select('number title status doctorId totalCents discountCents proposedAt createdAt items')
    .sort({ createdAt: -1 })
    .lean();
  const doctorIds = [...new Set(plans.map(p => String(p.doctorId)))];
  const doctors = doctorIds.length
    ? await Doctor.find({ _id: { $in: doctorIds } }).select('name').lean()
    : [];
  const doctorName = new Map(doctors.map(d => [String(d._id), d.name]));

  if (plans.length === 0) {
    return (
      <p style={{ margin: 0, fontSize: '14px', color: '#6A7186' }}>
        Este paciente ainda não tem planos de tratamento nem orçamentos.
      </p>
    );
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>N.º</th>
            <th style={th}>Orçamento</th>
            <th style={th}>Médico</th>
            <th style={th}>Data</th>
            <th style={th}>Estado</th>
            <th style={{ ...th, textAlign: 'right' }}>Valor</th>
            <th style={th} />
          </tr>
        </thead>
        <tbody>
          {plans.map(p => {
            const st = STATUS_STYLE[p.status] ?? STATUS_STYLE.draft;
            const date = (p.proposedAt ?? p.createdAt) as Date | null;
            const finalCents = Math.max((p.totalCents ?? 0) - (p.discountCents ?? 0), 0);
            return (
              <tr key={String(p._id)}>
                <td style={td}>{p.number ?? '—'}</td>
                <td style={{ ...td, fontWeight: 600 }}>
                  {p.title}
                  <div style={{ fontSize: '12px', fontWeight: 400, color: '#6A7186' }}>
                    {p.items?.length ?? 0}{' '}
                    {(p.items?.length ?? 0) === 1 ? 'tratamento' : 'tratamentos'}
                  </div>
                </td>
                <td style={td}>{doctorName.get(String(p.doctorId)) ?? '—'}</td>
                <td style={td}>{date ? shortDatePt(date) : '—'}</td>
                <td style={td}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '2px 10px',
                      borderRadius: '999px',
                      fontSize: '12px',
                      fontWeight: 700,
                      backgroundColor: st.bg,
                      color: st.fg,
                    }}
                  >
                    {STATUS_LABEL[p.status] ?? p.status}
                  </span>
                </td>
                <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {formatCents(finalCents)}
                </td>
                <td style={{ ...td, textAlign: 'right' }}>
                  <PrintBudgetLink planId={String(p._id)} area='admin' />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
