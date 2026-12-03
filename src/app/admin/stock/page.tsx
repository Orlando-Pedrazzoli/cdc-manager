// 📄 src/app/admin/stock/page.tsx
// =============================================================================
// CDC Clínicas — Admin/Receção: Stock
// -----------------------------------------------------------------------------
// Vista única com o catálogo completo e saldos por clínica lado a lado
// (o dia a dia da receção é uma tabela, não navegação). Os saldos vêm do
// stockCache (materialização do ledger), somando TODOS os locais da
// clínica (central + gabinetes…). O detalhe por local vive em /locais.
// =============================================================================

import { clinicsPostFirst, postClinicSlug } from '@/lib/post-clinic';
import { auth } from '@/lib/auth';
import { dbConnect } from '@/lib/mongodb';
import Product from '@/models/Product';
import Warehouse from '@/models/Warehouse';
import { getActiveClinics } from '@/models/Clinic';
import { previewUrl } from '@/lib/storage';
import {
  StockTable,
  type StockProductRow,
  type StockClinic,
} from '@/components/stock/StockTable';
import type { ProductUnit } from '@/lib/domain';
import { StockNav } from '@/components/stock/StockNav';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Stock' };

export default async function StockPage() {
  const session = await auth();
  if (!session?.user) return null;

  await dbConnect();
  const [clinicsRaw, warehouses, products] = await Promise.all([
    getActiveClinics(),
    Warehouse.find({}).select('clinicId').lean(),
    Product.find({}).sort({ family: 1, name: 1 }).lean(),
  ]);

  // Auditoria 3 (03/12/2026, ponto 11): a clínica do posto (ou o Colombo)
  // vem primeiro — tudo o que abre na primeira opção fica na clínica certa
  const clinics: StockClinic[] = (await clinicsPostFirst(clinicsRaw)).map(c => ({
    id: String(c._id),
    slug: c.slug,
    name: c.name,
  }));
  const clinicSlugById = new Map(clinics.map(c => [c.id, c.slug]));
  // 9.ª ronda/03: os movimentos abrem na unidade deste posto
  const postSlug = await postClinicSlug();
  const warehouseClinicSlug = new Map(
    warehouses.map(w => [
      String(w._id),
      clinicSlugById.get(String(w.clinicId)),
    ]),
  );

  const rows: StockProductRow[] = await Promise.all(products.map(async p => {
    const balances: Record<string, number> = {};
    for (const c of clinics) balances[c.slug] = 0;
    let total = 0;
    for (const cache of p.stockCache) {
      const slug = warehouseClinicSlug.get(String(cache.warehouseId));
      total += cache.quantity;
      if (slug) balances[slug] = (balances[slug] ?? 0) + cache.quantity;
    }
    return {
      id: String(p._id),
      name: p.name,
      family: p.family ?? null,
      unit: p.unit as ProductUnit,
      supplierName: p.supplierName ?? null,
      supplierRef: p.supplierRef ?? null,
      minStock: p.minStock ?? 0,
      active: !!p.active,
      imageThumbUrl: p.imagePublicId
        ? await previewUrl(p.imagePublicId, { width: 96, fresh: true })
        : null,
      balances,
      total,
    };
  }));

  // Taxonomia emergente: famílias em uso alimentam o datalist e o filtro
  const families = [
    ...new Set(products.map(p => p.family).filter((f): f is string => !!f)),
  ].sort((a, b) => a.localeCompare(b, 'pt'));

  return (
    <div
      style={{
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
      }}
    >
      <div>
        <h1
          style={{
            margin: 0,
            fontSize: '20px',
            fontWeight: 700,
            color: '#1C2233',
          }}
        >
          Stock
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#6A7186' }}>
          Catálogo e existências por clínica (soma de todos os locais). As
          entradas de fornecedor entram sempre no armazém central; a
          distribuição por gabinete faz-se em «Locais e gabinetes».
        </p>
      </div>
      <StockNav active='/admin/stock' />

      <StockTable
        products={rows}
        clinics={clinics}
        families={families}
        defaultClinicId={(clinics.find(c => c.slug === postSlug) ?? clinics[0])?.id}
      />
    </div>
  );
}
