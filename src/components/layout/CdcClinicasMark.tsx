// 📄 src/components/layout/CdcClinicasMark.tsx
// =============================================================================
// CDC Clínicas — Símbolo do software (dente estilizado num quadrado azul)
// -----------------------------------------------------------------------------
// Marca do PRODUTO, distinta do logótipo do Centro Dentário Colombo
// (/logo-cdc.png). O software gere duas clínicas — Centro Dentário Colombo
// e Clínica Dentária da Buraca — por isso o login apresenta o produto com
// este símbolo e as clínicas à parte. SVG inline: sem pedidos extra.
// =============================================================================

type Props = {
  size?: number;
  /** 'solid' = quadrado azul + dente branco · 'light' = quadrado branco + dente azul */
  variant?: 'solid' | 'light';
};

export function CdcClinicasMark({ size = 44, variant = 'solid' }: Props) {
  const solid = variant === 'solid';
  return (
    <svg
      width={size}
      height={size}
      viewBox='0 0 48 48'
      role='img'
      aria-label='CDC Clínicas'
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id='cdc-mark-bg' x1='0' y1='0' x2='1' y2='1'>
          <stop offset='0%' stopColor='#2743A6' />
          <stop offset='100%' stopColor='#4A66D0' />
        </linearGradient>
      </defs>
      <rect
        width='48'
        height='48'
        rx='12'
        fill={solid ? 'url(#cdc-mark-bg)' : '#FFFFFF'}
      />
      <path
        d='M17 11.5c-3.6 0-6.5 2.9-6.5 6.8 0 3.2 1.1 5.8 2.1 8.6 1 2.9 1.3 6 2 9.1.5 2.6 1.5 4.6 3.2 4.6 2.3 0 2.6-3.2 3.2-6.1.5-2.3 1.3-4.2 4-4.2s3.5 1.9 4 4.2c.6 2.9.9 6.1 3.2 6.1 1.7 0 2.7-2 3.2-4.6.7-3.1 1-6.2 2-9.1 1-2.8 2.1-5.4 2.1-8.6 0-3.9-2.9-6.8-6.5-6.8-3.1 0-4.9 1.6-8 1.6s-4.9-1.6-8-1.6z'
        fill='none'
        stroke={solid ? '#FFFFFF' : '#2743A6'}
        strokeWidth='2.6'
        strokeLinejoin='round'
      />
      <path
        d='M20 19.5c1.3.8 2.6 1.2 4 1.2s2.7-.4 4-1.2'
        fill='none'
        stroke={solid ? '#9FB0F0' : '#4A66D0'}
        strokeWidth='2.2'
        strokeLinecap='round'
      />
    </svg>
  );
}
