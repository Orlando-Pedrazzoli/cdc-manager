// 📄 src/app/admin/faturacao-medico/page.tsx
// Faturação do médico — acesso da administração (pedidos de 04/12: 19b, 19d).
// Todos os médicos, com total por clínica; só administração (Victor B3/19b).
import { auth } from '@/lib/auth';
import { DoctorBillingPage, type BillingSearchParams } from '@/components/faturacao-medico/DoctorBillingPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Faturação do médico' };

export default async function Page({ searchParams }: { searchParams: Promise<BillingSearchParams> }) {
  const session = await auth();
  if (!session?.user || session.user.role !== 'admin') {
    return <p style={{ color: '#6A7186' }}>Só a administração vê a faturação dos médicos.</p>;
  }
  return <DoctorBillingPage mode='admin' sp={await searchParams} />;
}
