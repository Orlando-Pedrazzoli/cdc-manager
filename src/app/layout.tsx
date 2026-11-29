// 📄 src/app/layout.tsx
// =============================================================================
// CDC Clínicas — Layout raiz da aplicação
// Metadata global (título da tab, descrição, favicon) + fonte + Toaster.
// =============================================================================

import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { Toaster } from 'react-hot-toast';
import './globals.css';
import {
  APP_DESCRIPTION,
  APP_DEVELOPER,
  APP_DEVELOPER_URL,
  APP_NAME,
  APP_VERSION,
} from '@/lib/app-info';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: {
    default: `${APP_NAME} — Centro Dentário Colombo e Clínica Dentária da Buraca`,
    template: `%s · ${APP_NAME}`,
  },
  applicationName: APP_NAME,
  description: `${APP_DESCRIPTION}: pacientes, agendas, consultas, faturação e stocks. Desenvolvido por ${APP_DEVELOPER}.`,
  authors: [{ name: APP_DEVELOPER, url: APP_DEVELOPER_URL }],
  creator: APP_DEVELOPER,
  other: { version: APP_VERSION },
  robots: { index: false, follow: false }, // sistema interno: fora dos motores de busca
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang='pt-PT'>
      <body className={`${inter.className} antialiased`}>
        {children}
        <Toaster position='top-right' />
      </body>
    </html>
  );
}
