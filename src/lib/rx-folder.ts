// 📄 src/lib/rx-folder.ts
// =============================================================================
// CDC Clínicas — Raio-X: pasta Kodak das fichas sem pasta do Dentoral
// -----------------------------------------------------------------------------
// Victor (02/12/2026): "Não aparece a opção Kodak para esse paciente […]
// pelo jeito é em fichas de primeira vez". As fichas criadas no CDC Clínicas
// não têm Patient.kodakFolder (era o Dentoral que o atribuía no 1.º clique),
// por isso o botão "Abrir no Kodak" não aparecia.
//
// Aqui atribui-se a pasta nova (lib/rx-launch.kodakNewFolder) e grava-se na
// ficha na primeira vez que a ficha, a consulta ou a fila do Raio-X é aberta.
// O filtro `kodakFolder: null` garante que nunca se sobrepõe uma pasta que
// já exista (migrada ou atribuída noutro pedido em simultâneo).
// =============================================================================

import Patient from '@/models/Patient';
import { kodakNewFolder } from '@/lib/rx-launch';

export async function ensureKodakFolder(patient: {
  _id: { toString(): string };
  processNumber?: number | null;
  name?: string | null;
  kodakFolder?: string | null;
}): Promise<string | null> {
  if (patient.kodakFolder) return patient.kodakFolder;
  const folder = kodakNewFolder(patient.processNumber, patient.name);
  if (!folder) return null;
  try {
    const id = String(patient._id);
    const updated = await Patient.findOneAndUpdate(
      {
        _id: id,
        $or: [{ kodakFolder: null }, { kodakFolder: { $exists: false } }],
      },
      { $set: { kodakFolder: folder } },
      { returnDocument: 'after', projection: { kodakFolder: 1 } },
    ).lean();
    if (updated) return (updated.kodakFolder as string | null) ?? folder;
    // Outro pedido gravou primeiro: usa a que ficou na ficha
    const current = await Patient.findById(id)
      .select('kodakFolder')
      .lean();
    return (current?.kodakFolder as string | null | undefined) ?? null;
  } catch (err) {
    console.error('[rx-folder] falhou a gravar a pasta Kodak', err);
    return null;
  }
}
