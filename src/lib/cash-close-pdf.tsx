// 📄 src/lib/cash-close-pdf.tsx
// =============================================================================
// CDC Clínicas — PDF do fecho de caixa por turno (auditoria 3, 03/12/2026,
// primeiro dia/14). A4 ao alto: cabeçalho da clínica, data e turno, uma linha
// por pagamento (hora, paciente, documento, médico, meio, valor, quem
// recebeu), totais por meio e por médico, e espaço para assinar. Os dados vêm
// de lib/cash-close-data.ts.
// =============================================================================

import React from 'react';
import {
  Document,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
  renderToBuffer,
} from '@react-pdf/renderer';
import { eurPdf } from '@/lib/budget-print';
import type { CashCloseData } from '@/lib/cash-close-data';

export interface CashClosePdfInput {
  clinicName: string;
  logoDataUrl?: string | null;
  dateLabel: string; // "03/12/2026"
  shiftLabel: string; // "Manhã (até às 16:00)"
  printedAtLabel: string; // "03/12/2026 16:05 · Fulana"
  data: CashCloseData;
}

const s = StyleSheet.create({
  page: {
    paddingTop: 36,
    paddingBottom: 54,
    paddingHorizontal: 36,
    fontSize: 9,
    fontFamily: 'Helvetica',
    color: '#1C2233',
    lineHeight: 1.3,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1.5,
    borderBottomColor: '#1B2A6B',
    paddingBottom: 8,
    marginBottom: 12,
  },
  logo: { width: 40, height: 40, marginRight: 10, objectFit: 'contain' },
  clinicName: { fontSize: 13, fontFamily: 'Helvetica-Bold', color: '#1B2A6B' },
  title: { fontSize: 14, fontFamily: 'Helvetica-Bold', color: '#1B2A6B', marginBottom: 2 },
  meta: { fontSize: 9, color: '#3D4257', marginBottom: 10 },
  th: {
    flexDirection: 'row',
    backgroundColor: '#EEF1F8',
    paddingVertical: 4,
    paddingHorizontal: 4,
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: '#3D4257',
  },
  tr: {
    flexDirection: 'row',
    paddingVertical: 4,
    paddingHorizontal: 4,
    borderBottomWidth: 0.5,
    borderBottomColor: '#E3E7F2',
    fontSize: 8.5,
  },
  cTime: { width: 34 },
  cPatient: { flex: 2.2, paddingRight: 4 },
  cDoc: { flex: 1.4, paddingRight: 4 },
  cDoctor: { flex: 1.8, paddingRight: 4 },
  cMethod: { flex: 1.2, paddingRight: 4 },
  cUser: { flex: 1.2, paddingRight: 4 },
  cAmount: { width: 60, textAlign: 'right' },
  boxes: { flexDirection: 'row', marginTop: 14, gap: 14 },
  box: { flex: 1, borderWidth: 0.75, borderColor: '#D8DEEF', borderRadius: 4, padding: 8 },
  boxTitle: { fontSize: 9, fontFamily: 'Helvetica-Bold', color: '#1B2A6B', marginBottom: 4 },
  line: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 1.5 },
  grand: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#1B2A6B',
    marginTop: 4,
    paddingTop: 4,
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: '#1B2A6B',
  },
  sign: { flexDirection: 'row', marginTop: 34, gap: 30 },
  signBox: { flex: 1, borderTopWidth: 0.75, borderTopColor: '#3D4257', paddingTop: 4, fontSize: 8.5, color: '#3D4257' },
  footer: {
    position: 'absolute',
    bottom: 22,
    left: 36,
    right: 36,
    fontSize: 7.5,
    color: '#6A7186',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  empty: { paddingVertical: 10, color: '#6A7186' },
});

function CashClosePdf({ input }: { input: CashClosePdfInput }) {
  const { data } = input;
  return (
    <Document title={`Fecho de caixa ${input.dateLabel} ${input.shiftLabel}`}>
      <Page size='A4' style={s.page}>
        <View style={s.header}>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          {input.logoDataUrl ? <Image src={input.logoDataUrl} style={s.logo} /> : null}
          <Text style={s.clinicName}>{input.clinicName}</Text>
        </View>
        <Text style={s.title}>Fecho de caixa</Text>
        <Text style={s.meta}>
          {input.dateLabel} · {input.shiftLabel} · {data.count} pagamento
          {data.count === 1 ? '' : 's'}
        </Text>

        <View style={s.th} fixed>
          <Text style={s.cTime}>Hora</Text>
          <Text style={s.cPatient}>Paciente</Text>
          <Text style={s.cDoc}>Documento</Text>
          <Text style={s.cDoctor}>Médico</Text>
          <Text style={s.cMethod}>Meio</Text>
          <Text style={s.cUser}>Recebido por</Text>
          <Text style={s.cAmount}>Valor</Text>
        </View>
        {data.rows.length === 0 ? (
          <Text style={s.empty}>Sem pagamentos neste turno.</Text>
        ) : (
          data.rows.map((r, i) => (
            <View key={i} style={s.tr} wrap={false}>
              <Text style={s.cTime}>{r.time}</Text>
              <Text style={s.cPatient}>{r.patient}</Text>
              <Text style={s.cDoc}>{r.document}</Text>
              <Text style={s.cDoctor}>{r.doctors}</Text>
              <Text style={s.cMethod}>{r.method}</Text>
              <Text style={s.cUser}>{r.receivedBy}</Text>
              <Text style={s.cAmount}>{eurPdf(r.amountCents)}</Text>
            </View>
          ))
        )}

        <View style={s.boxes} wrap={false}>
          <View style={s.box}>
            <Text style={s.boxTitle}>Por meio de pagamento</Text>
            {data.byMethod.map(m => (
              <View key={m.label} style={s.line}>
                <Text>{m.label}</Text>
                <Text>{eurPdf(m.cents)}</Text>
              </View>
            ))}
            <View style={s.grand}>
              <Text>Total</Text>
              <Text>{eurPdf(data.totalCents)}</Text>
            </View>
          </View>
          <View style={s.box}>
            <Text style={s.boxTitle}>Por médico</Text>
            {data.byDoctor.map(d => (
              <View key={d.name} style={s.line}>
                <Text>{d.name}</Text>
                <Text>{eurPdf(d.cents)}</Text>
              </View>
            ))}
            <Text style={{ fontSize: 7.5, color: '#6A7186', marginTop: 4 }}>
              Faturas com atos de vários médicos repartem-se pelo valor dos atos de cada um.
            </Text>
          </View>
        </View>

        <View style={s.sign} wrap={false}>
          <Text style={s.signBox}>Entregue por</Text>
          <Text style={s.signBox}>Conferido por</Text>
        </View>

        <View style={s.footer} fixed>
          <Text>Impresso: {input.printedAtLabel}</Text>
          <Text render={({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export async function renderCashClosePdf(input: CashClosePdfInput): Promise<Buffer> {
  return renderToBuffer(<CashClosePdf input={input} />);
}
