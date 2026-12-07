// 📄 src/app/admin/pacientes/page.tsx
// =============================================================================
// CDC Clínicas — Admin: Listagem de Pacientes
// -----------------------------------------------------------------------------
// Server Component puro: a pesquisa e a paginação vivem nos URL params
// (?q=&status=&page=), o que dá URLs partilháveis/bookmarkáveis, back/forward
// do browser a funcionar, e ZERO estado de cliente na listagem — essencial
// para performar com os ~86.000 registos do Dentoral.
//
// Pesquisa: filtro único de src/lib/patient-search.ts (processo, telemóvel,
// NIF, nº de utente, data de nascimento, nome) — o mesmo do header e dos
// pickers da agenda (apontamento 02 da 2.ª reunião: homónimos).
// =============================================================================

import { mergePreBookings } from '@/lib/patient-list-order';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, UserPlus } from 'lucide-react';
import { dbConnect } from '@/lib/mongodb';
import Patient from '@/models/Patient';
import { searchPatientsSchema } from '@/lib/validations/patient';
import { patientSearchOr } from '@/lib/patient-search';
import { numberedPatientsFilter } from '@/lib/patient-search-keys';
import { PatientSearch } from '@/components/pacientes/PatientSearch';
import { Button } from '@/components/ui/Button';
import { PatientStatusBadge } from '@/components/ui/Badge';
import {
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  TableEmpty,
} from '@/components/ui/Table';

export const dynamic = 'force-dynamic'; // listagem sempre fresca

/** dd/mm/aaaa (Lisboa) — desambiguação de homónimos na receção */
const birthFmt = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Lisbon',
});

type Search = { q?: string; status?: string; page?: string };

export default async function PatientsPage({
  searchParams,
}: {
  // Next 15+: searchParams é uma Promise
  searchParams: Promise<Search>;
}) {
  const raw = await searchParams;
  const parsed = searchPatientsSchema.safeParse(raw);
  const { q, status, page, perPage } = parsed.success
    ? parsed.data
    : { q: '', status: 'active' as const, page: 1, perPage: 25 };

  await dbConnect();

  // --- Construção do filtro -------------------------------------------------
  const filter: Record<string, unknown> = {};
  // 02/12/2026 (Victor): "pesquisar pacientes que não têm ficha, os que
  // são de primeira vez" — só as pré-marcações (ficha por completar)
  const onlyFirst = status === 'first';
  if (status === 'all' || onlyFirst) {
    filter.status = { $ne: 'anonymized' };
  } else {
    filter.status = status;
  }

  const term = q.trim();
  if (term) {
    const or = patientSearchOr(term);
    if (or.length > 0) filter.$or = or;
  }

  // --- Query paginada -------------------------------------------------------
  // 6.ª ronda/01: as pré-marcações não têm n.º de processo — ordenadas por
  // número ficariam no fim da lista. Vão à parte e entram na 1.ª página pela
  // data da ficha (pedidos de 04/12, 07 — lib/patient-list-order)
  const SELECT =
    'processNumber name phone email status birthDate deceasedAt nif snsNumber createdAt';
  // Desempenho 2c (04/12): numeradas com $type — a ordem por n.º vem do
  // índice parcial em vez de ordenar ~100 mil fichas em memória
  const numbered = onlyFirst
    ? { ...filter, provisional: true }
    : numberedPatientsFilter(filter);
  const [totalNumbered, numberedRows, preBookings] = await Promise.all([
    Patient.countDocuments(numbered),
    Patient.find(numbered)
      // mais recentes primeiro (1.ª vez: sem n.º — pela data da ficha)
      .sort(onlyFirst ? { createdAt: -1 } : { processNumber: -1 })
      .skip((page - 1) * perPage)
      .limit(perPage)
      .select(SELECT)
      .lean(),
    page === 1 && !onlyFirst
      ? Patient.find({ ...filter, provisional: true })
          .sort({ createdAt: -1 })
          .limit(50)
          .select(SELECT)
          .lean()
      : Promise.resolve([]),
  ]);
  // Pedidos de 04/12 (07): na mesma ordem das outras fichas (pela data)
  const patients = mergePreBookings(numberedRows, preBookings);
  const total = totalNumbered + preBookings.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const pageHref = (p: number) => {
    const sp = new URLSearchParams();
    if (term) sp.set('q', term);
    if (status !== 'active') sp.set('status', status);
    if (p > 1) sp.set('page', String(p));
    const qs = sp.toString();
    return qs ? `/admin/pacientes?${qs}` : '/admin/pacientes';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Cabeçalho da página */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: '22px',
              fontWeight: 700,
              color: '#1B2A6B',
            }}
          >
            Pacientes
          </h1>
          <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#6A7186' }}>
            {total.toLocaleString('pt-PT')}{' '}
            {total === 1 ? 'paciente' : 'pacientes'}
            {term ? ` para “${term}”` : ''}
          </p>
        </div>
        <Link href='/admin/pacientes/novo'>
          <Button>
            <UserPlus size={16} style={{ marginRight: 6 }} />
            Novo paciente
          </Button>
        </Link>
      </div>

      {/* Pesquisa + filtro de estado (client, escreve nos URL params) */}
      <PatientSearch initialQ={term} initialStatus={status} />

      {/* Tabela */}
      <Table>
        <THead>
          <TR>
            <TH width={90}>N.º Pac.</TH>
            <TH>Nome</TH>
            <TH width={110}>Nascimento</TH>
            <TH width={150}>Telefone</TH>
            <TH width={170}>NIF · Utente</TH>
            <TH>Email</TH>
            <TH width={110}>Estado</TH>
          </TR>
        </THead>
        <TBody>
          {patients.length === 0 ? (
            <TableEmpty
              colSpan={7}
              message={
                term
                  ? 'Nenhum paciente corresponde à pesquisa.'
                  : 'Ainda não existem pacientes registados.'
              }
            />
          ) : (
            patients.map(p => (
              <TR key={String(p._id)} hover>
                <TD>
                  <span style={{ fontWeight: 600 }}>
                    {p.processNumber ?? (
                      <span style={{ fontWeight: 500, color: '#9A6B00' }}>
                        pré-marcação
                      </span>
                    )}
                  </span>
                </TD>
                <TD>
                  <Link
                    href={`/admin/pacientes/${String(p._id)}`}
                    style={{
                      color: '#2743A6',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    {p.name}
                  </Link>
                </TD>
                <TD>{p.birthDate ? birthFmt.format(p.birthDate) : '—'}</TD>
                <TD>{p.phone ?? '—'}</TD>
                <TD>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {p.nif ?? '—'}
                    <span style={{ color: '#9AA1B4' }}> · </span>
                    {p.snsNumber ?? '—'}
                  </span>
                </TD>
                <TD>{p.email ?? '—'}</TD>
                <TD>
                  <span
                    style={{
                      display: 'inline-flex',
                      gap: '4px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <PatientStatusBadge status={p.status} />
                    {p.deceasedAt && (
                      <span
                        style={{
                          borderRadius: '999px',
                          padding: '2px 10px',
                          fontSize: '11px',
                          fontWeight: 700,
                          backgroundColor: '#3D4257',
                          color: '#FFFFFF',
                        }}
                      >
                        Falecido
                      </span>
                    )}
                  </span>
                </TD>
              </TR>
            ))
          )}
        </TBody>
      </Table>

      {/* Paginação */}
      {totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '14px',
          }}
        >
          {page > 1 ? (
            <Link href={pageHref(page - 1)}>
              <Button variant='outline' size='sm'>
                <ChevronLeft size={15} style={{ marginRight: 4 }} />
                Anterior
              </Button>
            </Link>
          ) : (
            <Button variant='outline' size='sm' disabled>
              <ChevronLeft size={15} style={{ marginRight: 4 }} />
              Anterior
            </Button>
          )}
          <span style={{ fontSize: '13px', color: '#6A7186' }}>
            Página {page} de {totalPages}
          </span>
          {page < totalPages ? (
            <Link href={pageHref(page + 1)}>
              <Button variant='outline' size='sm'>
                Seguinte
                <ChevronRight size={15} style={{ marginLeft: 4 }} />
              </Button>
            </Link>
          ) : (
            <Button variant='outline' size='sm' disabled>
              Seguinte
              <ChevronRight size={15} style={{ marginLeft: 4 }} />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
