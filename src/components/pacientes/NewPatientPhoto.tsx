// 📄 src/components/pacientes/NewPatientPhoto.tsx
// =============================================================================
// CDC Clínicas — Ficha nova: fotografia do paciente (opcional) — 30/11/2026
// -----------------------------------------------------------------------------
// Pedido do Orlando: ao criar a ficha ao balcão, tirar logo a fotografia com
// a câmara do posto, sem ter de gravar e voltar a abrir a ficha. Nunca é
// obrigatória (marcações por telefone não têm fotografia).
//
// A fotografia fica só neste computador até a ficha ser gravada: o ficheiro
// é guardado pelo formulário (onChange) e enviado depois de a ficha existir
// (uploadNewPatientPhoto), pelo mesmo circuito da fotografia da ficha.
// =============================================================================

'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, Trash2, Upload } from 'lucide-react';
import toast from 'react-hot-toast';
import { WebcamCapture } from '@/components/pacientes/WebcamCapture';
import { fileInfo, putFile } from '@/lib/upload-client';
import {
  createPatientPhotoTicketAction,
  setPatientPhotoAction,
} from '@/actions/patients';

const MAX_BYTES = 15 * 1024 * 1024;

/** Envia a fotografia escolhida para a ficha acabada de criar */
export async function uploadNewPatientPhoto(
  patientId: string,
  file: File,
): Promise<boolean> {
  try {
    const t = await createPatientPhotoTicketAction({
      patientId,
      file: fileInfo(file),
    });
    if (!t.ok) return false;
    if (!(await putFile(t.ticket, file))) return false;
    const set = await setPatientPhotoAction({ patientId });
    return set.ok;
  } catch {
    return false;
  }
}

export function NewPatientPhoto({
  patientName,
  disabled = false,
  onChange,
}: {
  patientName: string;
  disabled?: boolean;
  onChange: (file: File | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);

  // liberta a imagem local ao sair do formulário
  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const choose = (file: File | null) => {
    if (file && !file.type.startsWith('image/')) {
      toast.error('A fotografia tem de ser uma imagem.');
      return;
    }
    if (file && file.size > MAX_BYTES) {
      toast.error('Fotografia com mais de 15 MB — reduza a resolução.');
      return;
    }
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    const url = file ? URL.createObjectURL(file) : null;
    previewRef.current = url;
    setPreview(url);
    onChange(file);
    if (fileRef.current) fileRef.current.value = '';
  };

  const btn = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    borderRadius: '8px',
    border: '1px solid #C9D4FF',
    padding: '7px 12px',
    fontSize: '13px',
    fontWeight: 600,
    color: '#2743A6',
    backgroundColor: '#FFFFFF',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.6 : 1,
  } as const;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: '50%',
          border: '2px solid #E4EBFF',
          backgroundColor: '#F4F6FB',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          flexShrink: 0,
        }}
      >
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- imagem local ainda por enviar
          <img
            src={preview}
            alt='Fotografia escolhida'
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <Camera size={24} color='#8A93B0' />
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: '13px', fontWeight: 600, color: '#1C2233' }}>
          Fotografia do paciente{' '}
          <span style={{ fontWeight: 400, color: '#6A7186' }}>(opcional)</span>
        </span>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type='button'
            disabled={disabled}
            onClick={() => setCameraOpen(true)}
            style={btn}
          >
            <Camera size={15} />
            {preview ? 'Tirar outra' : 'Tirar fotografia'}
          </button>
          <button
            type='button'
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
            style={btn}
          >
            <Upload size={15} /> Carregar ficheiro
          </button>
          {preview && (
            <button
              type='button'
              disabled={disabled}
              onClick={() => choose(null)}
              style={{ ...btn, border: '1px solid #F1C7C3', color: '#B3261E' }}
            >
              <Trash2 size={15} /> Retirar
            </button>
          )}
        </div>
        <span style={{ fontSize: '12px', color: '#6A7186' }}>
          {preview
            ? 'Fica guardada na ficha quando gravar.'
            : 'Pode ser acrescentada mais tarde, na ficha.'}
        </span>
      </div>
      <input
        ref={fileRef}
        type='file'
        accept='image/*'
        style={{ display: 'none' }}
        onChange={e => choose(e.target.files?.[0] ?? null)}
      />
      {cameraOpen && (
        <WebcamCapture
          patientName={patientName.trim() || 'Paciente novo'}
          onClose={() => setCameraOpen(false)}
          onCapture={file => {
            setCameraOpen(false);
            choose(file);
          }}
        />
      )}
    </div>
  );
}
