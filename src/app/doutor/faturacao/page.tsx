// 📄 src/app/doutor/faturacao/page.tsx
// Faturação do médico — acesso do médico (pedidos de 04/12: 01). Só os seus
// atos e documentos, filtrados pelo doctorId da SESSÃO; os valores abrem
// ocultos ("Mostrar valores").
import { auth } from '@/lib/auth';
import { DoctorBillingPage, type BillingSearchParams } from '@/components/faturacao-medico/DoctorBillingPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'A minha faturação' };

export default async function Page({ searchParams }: { searchParams: Promise<BillingSearchParams> }) {
  const session = await auth();
  if (!session?.user) return null;
  const sp = await searchParams;
  // o médico nunca escolhe outro médico
  return <DoctorBillingPage mode='doctor' sp={{ ...sp, medico: undefined }} sessionDoctorId={session.user.doctorId ?? null} />;
}
