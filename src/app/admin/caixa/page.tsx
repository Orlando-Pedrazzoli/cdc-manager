// 📄 src/app/admin/caixa/page.tsx
// =============================================================================
// CDC Clínicas — Fecho de caixa por turno (auditoria 3, 03/12/2026,
// primeiro dia/14: "fecho de caixa de manhã e de noite — turno, médico na
// linha e PDF").
// -----------------------------------------------------------------------------
// Filtros em GET (o endereço guarda-se): dia, clínica (a do posto por
// omissão) e turno. Victor, 03/12/2026: no Colombo o turno da manhã fecha-se
// quando a receção carrega em "Fechar turno da manhã" (sem hora fixa); na
// Buraca há um fecho único no dia. Uma linha por pagamento; totais por meio
// e por médico; "PDF do fecho" abre o mesmo fecho em A4 para imprimir.
// Regras em lib/cash-close.ts, leitura em lib/cash-close-data.ts.
// =============================================================================

import Link from 'next/link';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import { getActiveClinics } from '@/models/Clinic';
import User, { canOperateClinic } from '@/models/User';
import { clinicsPostFirst } from '@/lib/post-clinic';
import { todayLisbon } from '@/lib/availability';
import { formatCents } from '@/lib/commissions';
import { CASH_SHIFT_LABEL, type CashShift } from '@/lib/cash-close';
import { loadCashClose, resolveCashShift } from '@/lib/cash-close-data';
import { ShiftCloseButtons } from '@/components/caixa/ShiftCloseButtons';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Fecho de caixa' };


export default async function CashClosePage({
  searchParams,
}: {
  searchParams: Promise<{ data?: string; clinic?: string; turno?: string }>;
}) {
  const sp = await searchParams;
  const session = await auth();
  if (!session?.user?.id) return null;

  await dbConnect();
  const [clinicsAll, me] = await Promise.all([
    getActiveClinics().then(clinicsPostFirst),
    User.findById(session.user.id).select('role clinicIds').lean(),
  ]);
  const clinics = me
    ? clinicsAll.filter(c => canOperateClinic(me, String(c._id)))
    : [];
  const clinic = clinics.find(c => c.slug === sp.clinic) ?? clinics[0];
  if (!clinic) return <p>Sem clínicas disponíveis para este utilizador.</p>;

  const today = todayLisbon();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.data ?? '') ? (sp.data as string) : today;
  // Sem turno escolhido, hoje no Colombo: a manhã se ainda não fechou, a
  // noite se já fechou; outros dias: o dia todo
  const firstPass = await resolveCashShift({
    clinicId: String(clinic._id),
    clinicSlug: clinic.slug,
    date,
    shiftParam: 'dia',
  });
  const shiftParam: CashShift | string =
    sp.turno ?? (date === today ? (firstPass.closed ? 'noite' : 'manha') : 'dia');
  const { twoShifts, shift, window, closed, shiftText } = await resolveCashShift({
    clinicId: String(clinic._id),
    clinicSlug: clinic.slug,
    date,
    shiftParam,
  });
  const data = window
    ? await loadCashClose({ clinicId: String(clinic._id), from: window.from, to: window.to })
    : { rows: [], count: 0, totalCents: 0, byMethod: [], byDoctor: [] };

  const pdfHref = `/admin/caixa/pdf?${new URLSearchParams({
    clinic: clinic.slug,
    data: date,
    turno: shift,
  }).toString()}`;

  const card: React.CSSProperties = {
    backgroundColor: '#FFFFFF',
    border: '1px solid #EEF1F8',
    borderRadius: '14px',
  };
  const field: React.CSSProperties = {
    border: '1px solid #D8DEEF',
    borderRadius: 8,
    padding: '6px 8px',
    fontSize: '13px',
    color: '#1B2A6B',
    backgroundColor: '#FFFFFF',
  };
  const th: React.CSSProperties = {
    textAlign: 'left',
    padding: '8px 12px',
    fontSize: '12px',
    fontWeight: 700,
    color: '#6A7186',
    borderBottom: '1px solid #EEF1F8',
    whiteSpace: 'nowrap',
  };
  const td: React.CSSProperties = {
    padding: '8px 12px',
    fontSize: '13px',
    color: '#1C2233',
    borderBottom: '1px solid #F4F6FB',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 700, color: '#1B2A6B' }}>
          Fecho de caixa
        </h1>
        <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#6A7186' }}>
          {clinic.name} · {date.split('-').reverse().join('/')} · {shiftText}
        </p>
      </div>

      <form
        method='get'
        style={{ ...card, padding: '12px 16px', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}
      >
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Dia
          <br />
          <input type='date' name='data' defaultValue={date} style={field} />
        </label>
        <label style={{ fontSize: '12px', color: '#6A7186' }}>
          Clínica
          <br />
          <select name='clinic' defaultValue={clinic.slug} style={field}>
            {clinics.map(c => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {twoShifts && (
          <label style={{ fontSize: '12px', color: '#6A7186' }}>
            Turno
            <br />
            <select name='turno' defaultValue={shift} style={field}>
              {(Object.keys(CASH_SHIFT_LABEL) as CashShift[]).map(k => (
                <option key={k} value={k}>
                  {CASH_SHIFT_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type='submit'
          style={{ ...field, backgroundColor: '#2743A6', color: '#FFFFFF', fontWeight: 700, cursor: 'pointer', border: 'none' }}
        >
          Ver
        </button>
        <a
          href={pdfHref}
          target='_blank'
          rel='noopener noreferrer'
          style={{ ...field, fontWeight: 700, textDecoration: 'none' }}
        >
          PDF do fecho
        </a>
      </form>

      {twoShifts && (
        <div
          style={{
            ...card,
            padding: '10px 16px',
            display: 'flex',
            gap: 12,
            alignItems: 'center',
            flexWrap: 'wrap',
            backgroundColor: closed ? '#F2FBF5' : '#FFF8E6',
            borderColor: closed ? '#BFE5CC' : '#F2D48A',
          }}
        >
          <span style={{ fontSize: '13px', color: '#1C2233' }}>
            {closed
              ? `Turno da manhã fechado às ${closed.time} por ${closed.byName}. A noite conta a partir daí.`
              : date === today
                ? 'O turno da manhã ainda não foi fechado. Quando fechar a caixa da manhã, carregue no botão: a manhã vai até esse momento e a noite começa nele.'
                : 'Neste dia o turno da manhã não foi fechado: veja o dia todo.'}
          </span>
          <ShiftCloseButtons
            clinicSlug={clinic.slug}
            day={date}
            isToday={date === today}
            closedTime={closed?.time ?? null}
            canReopen={session.user.role === 'admin'}
          />
        </div>
      )}

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ ...card, padding: '14px 18px', minWidth: 260, flex: 1 }}>
          <p style={{ margin: '0 0 6px', fontSize: '13px', fontWeight: 700, color: '#1B2A6B' }}>
            Por meio de pagamento
          </p>
          {data.byMethod.length === 0 && (
            <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>—</p>
          )}
          {data.byMethod.map(m => (
            <div key={m.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', padding: '2px 0' }}>
              <span>{m.label}</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCents(m.cents)}</span>
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: 700, color: '#1B2A6B', borderTop: '1px solid #EEF1F8', marginTop: 6, paddingTop: 6 }}>
            <span>Total ({data.count})</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCents(data.totalCents)}</span>
          </div>
        </div>
        <div style={{ ...card, padding: '14px 18px', minWidth: 260, flex: 1 }}>
          <p style={{ margin: '0 0 6px', fontSize: '13px', fontWeight: 700, color: '#1B2A6B' }}>
            Por médico
          </p>
          {data.byDoctor.length === 0 && (
            <p style={{ margin: 0, fontSize: '13px', color: '#6A7186' }}>—</p>
          )}
          {data.byDoctor.map(d => (
            <div key={d.name} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', padding: '2px 0' }}>
              <span>{d.name}</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCents(d.cents)}</span>
            </div>
          ))}
          <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#6A7186' }}>
            Faturas com atos de vários médicos repartem-se pelo valor dos atos de cada um.
          </p>
        </div>
      </div>

      <div style={{ ...card, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={th}>Hora</th>
              <th style={th}>Paciente</th>
              <th style={th}>Documento</th>
              <th style={th}>Médico</th>
              <th style={th}>Meio</th>
              <th style={th}>Recebido por</th>
              <th style={{ ...th, textAlign: 'right' }}>Valor</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 ? (
              <tr>
                <td style={{ ...td, color: '#6A7186' }} colSpan={7}>
                  {window ? 'Sem pagamentos neste turno.' : 'A noite começa quando se fechar o turno da manhã.'}
                </td>
              </tr>
            ) : (
              data.rows.map((r, i) => (
                <tr key={i}>
                  <td style={{ ...td, fontVariantNumeric: 'tabular-nums' }}>{r.time}</td>
                  <td style={td}>{r.patient}</td>
                  <td style={td}>{r.document}</td>
                  <td style={td}>{r.doctors}</td>
                  <td style={td}>{r.method}</td>
                  <td style={td}>{r.receivedBy}</td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
                    {formatCents(r.amountCents)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p style={{ margin: 0, fontSize: '12px', color: '#6A7186' }}>
        Conta cada pagamento à hora em que foi registado, incluindo o que se recebeu das dívidas antigas do Dentoral. O total do dia continua em{' '}
        <Link href='/admin/listagens/diario-caixa' style={{ color: '#2743A6' }}>
          Listagens → Diário de caixa
        </Link>
        .
      </p>
    </div>
  );
}
