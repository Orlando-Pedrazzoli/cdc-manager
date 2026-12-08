// 📄 scripts/diagnostico/moloni-meios-pagamento.ts
// =============================================================================
// Áudio do Victor (07/12): ligar os RECIBOS do Moloni (pagamento em duas
// vezes → recibo do que foi pago). Para isso a Vercel precisa de
// MOLONI_PAYMENT_METHODS = {"cash":id,"card":id,"mbway":id,"transfer":id}
// com os ids dos meios de pagamento da empresa no Moloni.
// Este script SÓ LÊ: lista os meios do Moloni e propõe o JSON.
//
//   npx tsx --env-file=.env.local scripts/diagnostico/moloni-meios-pagamento.ts
// =============================================================================

import { moloni, companyId } from '@/lib/moloni';

type Method = { payment_method_id: number; name: string };

const GUESS: Record<string, RegExp> = {
  cash: /numer[aá]rio|dinheiro|cash/i,
  card: /multibanco|cart[aã]o|tpa|d[eé]bito|cr[eé]dito|card/i,
  mbway: /mb ?way/i,
  transfer: /transfer[eê]ncia|iban|banc/i,
};

async function main() {
  if (!companyId()) throw new Error('MOLONI_COMPANY_ID em falta no .env.local');
  const list = await moloni<Method[]>('paymentMethods/getAll', { company_id: companyId() });
  console.log('Meios de pagamento no Moloni:');
  for (const m of list) console.log(`  ${m.payment_method_id}  ${m.name}`);
  const map: Record<string, number> = {};
  for (const [key, re] of Object.entries(GUESS)) {
    // MB WAY antes de "cartão"/"multibanco" (não confundir)
    const hit = list.find(m => re.test(m.name) && !(key === 'card' && /mb ?way/i.test(m.name)));
    if (hit) map[key] = hit.payment_method_id;
  }
  console.log('\nProposta para MOLONI_PAYMENT_METHODS (confirmar com a lista acima):');
  console.log(JSON.stringify(map));
  const missing = Object.keys(GUESS).filter(k => !(k in map));
  if (missing.length) console.log(`Sem correspondência: ${missing.join(', ')} — escolher à mão um id da lista.`);
}

main().catch(e => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
