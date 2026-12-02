# Migração Dentoral (MySQL 5.5 `drdata`) → CDC Clínicas (MongoDB Atlas)

Scripts TypeScript corridos com `tsx` a partir da raiz do projeto. Todos são **idempotentes**
(chave `legacyId`): podem correr-se várias vezes; só inserem o que falta. Com `--update`
reescrevem o que já existe.

## 1. Preparação (uma vez)

```powershell
npm i mysql2   # tsx e o SDK S3 (R2) já estão no projeto
```

`.env.local` (raiz do projeto) — acrescentar:

```
DENTORAL_MYSQL_URL=mysql://root@127.0.0.1:3308/drdata
# Ficheiros (R2): usa as variáveis que a app já tem (R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET)
```

`MONGODB_URI` já lá está (Atlas `cdc-manager`). **Aponta para o cluster certo antes de correr.**

MySQL local tem de estar a correr (terminal 1):

```powershell
& C:\cdc\mysql55-local\mysql\bin\mysqld.exe --defaults-file=C:\cdc\mysql55-local\my.ini --console
```

## 2. Ordem de execução

| # | Script | Origem → Destino | Volume | Tempo estimado |
|---|--------|------------------|--------|----------------|
| 00 | `00-setup.ts` | verifica ligações; cria utilizador-sistema, médico-placeholder, 2 tipos de ato legacy | — | segundos |
| 01 | `01-treatment-types.ts` | `tabelat` (Entidade 12) → `TreatmentType` (match por `dentoralCode`) | ~1.4k | segundos |
| 02 | `02-doctors.ts` | `medicos` + `agdconf` → `Doctor` / `Employee` | dezenas | segundos |
| 03 | `03-patients.ts` | `paciente` + `segsoc` + `autoriza` → `Patient` | 89 925 | 2–5 min |
| 04 | `04-appointments.ts` | `agenda` (com paciente) + `faltas` → `Appointment` | ~815k | 15–40 min |
| 05 | `05-procedures.ts` | `tratexec` → `Procedure` | ~640k | 10–30 min |
| 06 | `06-treatment-plans.ts` | `planotrat` + `orclivre` → `TreatmentPlan` (+ liga `Procedure.treatmentPlanId`) | 15k planos | 2–5 min |
| 07 | `07-clinical-records.ts` | `obsger` + `obsdent` + `anmtexto/anmtitulo` → `ClinicalRecord` | 164k notas | 5–10 min |
| 08 | `08-legacy-invoices.ts` | `ccorrentes` + `doclin` + `defdocs` + `ccconcilia` → `LegacyInvoice` | 329k | 10–20 min |
| 8b | `08b-concilia.ts` | `ccconcilia` → `LegacyInvoice.relatedLegacyIds` (recibo ↔ fatura) | 11.7k | segundos |
| 09 | `09-documents.ts` | `documents` + `documentspac` (BLOB) → R2 + `Document` | 11k / 2.2 GB | horas (retomável) |
| 10 | `10-photos.ts` | `paciente.PFoto` → R2 + `Patient.photoPublicId` | 77k | horas (retomável) |
| 11 | `11-users.ts` | `data/medicos-ativos.json` (lista do Victor) → `Doctor.active` + `User` (invited) | 22 | segundos |
| 12 | `12-fix-nif.ts` | anula NIFs placeholder/inválidos nos pacientes (original em legacyData) | — | segundos |
| 13 | `13-chart-effects.ts` | infere `TreatmentType.chartEffect` (como o ato pinta o odontograma) + CSV para revisão | 1 290 | segundos |
| 14 | `14-odontogram.ts` | `tratexec` (estado inicial + atos por dente) → `Odontogram` v1 por paciente | ~60k pacientes | 5–10 min |
| 15 | `15-fix-split-appointments.ts` | Reparação: junta as marcações importadas "uma por intervalo" (só Mongo; simulação por omissão, `--apply` grava) | todas as marcações importadas | minutos |
| 16 | `16-rx-kodak.ts` | `rx_kodak` → `Patient.kodakFolder` (pasta do paciente no Kodak; simulação por omissão, `--apply` grava) + relatório do `PRXLink` | ~22,9k | segundos |
| 17 | `17-sync-agenda.ts` | Migração final: retira do CDC as marcações importadas da agenda que já não existem no Dentoral (remarcadas, apagadas ou passadas a falta desde a cópia anterior). Simulação por omissão, `--apply` apaga; exige `--since`; correr depois do 04 com `--since … --update` | marcações desde `--since` | segundos |
| 18 | `18-precheck-final.ts` | Migração final, ANTES do 03: só lê. Pacientes novos por importar e fichas criadas no CDC que ocupam o n.º de processo de um paciente novo do Dentoral | — | segundos |
| 19 | `19-renumerar-fichas-cdc.ts` | Migração final, depois do 18 e ANTES do 03: dá às fichas criadas no CDC que colidem (as que o 18 lista) o 1.º n.º de processo livre acima do maior do Dentoral e do CDC. Nada é apagado. Simulação por omissão, `--apply` grava | as colisões do 18 | segundos |
| 99 | `99-verify.ts` | contagens MySQL vs Mongo, integridade, amostra | — | 1 min |

Correr sempre pela ordem. Primeiro **a seco e com limite**:

```powershell
npx tsx --env-file=.env.local scripts/migracao/00-setup.ts
npx tsx --env-file=.env.local scripts/migracao/01-treatment-types.ts --dry-run
npx tsx --env-file=.env.local scripts/migracao/03-patients.ts --dry-run --limit 200
```

Depois a sério, um de cada vez:

```powershell
npx tsx --env-file=.env.local scripts/migracao/00-setup.ts
npx tsx --env-file=.env.local scripts/migracao/01-treatment-types.ts
npx tsx --env-file=.env.local scripts/migracao/02-doctors.ts
npx tsx --env-file=.env.local scripts/migracao/03-patients.ts
npx tsx --env-file=.env.local scripts/migracao/04-appointments.ts
npx tsx --env-file=.env.local scripts/migracao/05-procedures.ts
npx tsx --env-file=.env.local scripts/migracao/06-treatment-plans.ts
npx tsx --env-file=.env.local scripts/migracao/07-clinical-records.ts
npx tsx --env-file=.env.local scripts/migracao/08-legacy-invoices.ts
npx tsx --env-file=.env.local scripts/migracao/08b-concilia.ts
npx tsx --env-file=.env.local scripts/migracao/11-users.ts
npx tsx --env-file=.env.local scripts/migracao/12-fix-nif.ts
npx tsx --env-file=.env.local scripts/migracao/13-chart-effects.ts
npx tsx --env-file=.env.local scripts/migracao/14-odontogram.ts --faces "1=O,2=M,4=D,16=V,32=L"
npx tsx --env-file=.env.local scripts/migracao/99-verify.ts
# BLOBs — vão para o R2 da clínica (até 21/11/2026 iam para a Cloudinary):
npx tsx --env-file=.env.local scripts/migracao/09-documents.ts --limit 50     # teste
npx tsx --env-file=.env.local scripts/migracao/09-documents.ts
npx tsx --env-file=.env.local scripts/migracao/10-photos.ts --limit 50        # teste
npx tsx --env-file=.env.local scripts/migracao/10-photos.ts
npx tsx --env-file=.env.local scripts/migracao/99-verify.ts
```

Flags comuns: `--dry-run` (não escreve) · `--limit N` · `--batch N` (default 2000) · `--update`
(reescreve existentes) · `--since AAAA-MM-DD` (04 e 09).

## 2b. Buraca (`--origem buraca`, desde 30/11/2026)

A Clínica Dentária da Buraca tem uma base Dentoral **própria** (MySQL 5.5 no PC da receção
da Buraca, cópia de 30/11/2026 em `C:\cdc\dentoral-buraca-2026-11-30`). Os mesmos scripts
migram-na com `--origem buraca` (ou `MIGRACAO_ORIGEM=buraca`):

- MySQL local na **porta 3309** (`DENTORAL_BURACA_MYSQL_URL`, por omissão
  `mysql://root@127.0.0.1:3309/drdata`); os scripts recusam correr se a base não parecer a certa
  (Colombo ≥ 50 000 pacientes, Buraca < 50 000 — `--sem-verificar-base` para forçar).
- Chaves legacy com prefixo `buraca:` (`buraca:dentoral:<n>`, `buraca:tratexec:<n>`, …);
  `clinicId` = clínica `buraca`. As rotinas do Colombo não tocam nestes registos.
- **N.º de processo = 500 000 + n.º antigo** (1234 → 501234). Os pacientes novos continuam a
  numeração normal abaixo de 500 000 e a pesquisa por "1234" encontra também o 501234
  (`PROCESS_NUMBER_RESERVED_FROM` em `src/lib/domain.ts`).
- **Pacientes nas duas clínicas**: só se juntam à ficha do Colombo com NIF válido igual (numa só
  ficha) **e** nome ou data de nascimento iguais (`lib/buraca.ts → decideMerge`). A ficha do
  Colombo recebe `legacyData.buraca` e só ganha os contactos que tinha vazios. Os duvidosos
  entram como fichas novas e saem em `C:\cdc\inventario\buraca-pacientes-revisao.csv`.
- **Médicos/funcionários**: ligados pelo nome aos que já existem (`legacyData.buraca.codigo`);
  horários e estado não mudam. Só os que não existem são criados.
- **Kodak/iRYS**: a pasta e o PRXLink da Buraca vão para `legacyData.buraca.kodakFolder/prxLink`
  — nunca para `kodakFolder` (os botões do Colombo abririam o paciente errado).
- **Atos**: a tabela da Buraca não é a do Colombo (o mesmo código é muitas vezes outro ato — 002 é
  selamento de fissuras na Buraca e consulta no Colombo). O 01 cria tipos próprios, inativos, com o
  nome da Buraca e o efeito no odontograma inferido (`dentoralCode` `BURACA:<código>`); o catálogo do
  Colombo não é tocado. Os passos 05, 06, 08 e 14 usam esses tipos.
- Não se correm na Buraca: 11, 13, 15, 17, 18 (recusam).

Ordem (cada um primeiro com `--dry-run`, depois a sério):

```powershell
npx tsx --env-file=.env.local scripts/migracao/00-setup.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/01-treatment-types.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/02-doctors.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/03-patients.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/04-appointments.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/05-procedures.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/06-treatment-plans.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/07-clinical-records.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/08-legacy-invoices.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/08b-concilia.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/12-fix-nif.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/14-odontogram.ts --origem buraca --faces "1=O,2=M,4=D,16=V,32=L"
npx tsx --env-file=.env.local scripts/migracao/16-rx-kodak.ts --origem buraca            # simulação; depois --apply
npx tsx --env-file=.env.local scripts/migracao/09-documents.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/10-photos.ts --origem buraca
npx tsx --env-file=.env.local scripts/migracao/99-verify.ts --origem buraca
```

**Sem pendências (30/11/2026, as duas clínicas):** todos os atos JÁ EXECUTADOS que vêm do Dentoral
entram como `invoiced` (nunca `completed`) — a fila de cobrança e o "por cobrar" começam vazios;
a clínica lança à mão o que estiver em dívida. No Colombo isto aplica-se aos atos já importados
ao correr o `05-procedures.ts --update` da migração final. O 99 confirma ("tem de ser 0").

Um `--update` do Colombo grava `legacyData` campo a campo — nunca apaga `legacyData.buraca`.

## 3. Repor e recomeçar (se for preciso)

Na base Atlas, apagar só o que veio do Dentoral:

```js
db.patients.deleteMany({ legacyId: /^dentoral:/ })
db.appointments.deleteMany({ legacyId: /^(agenda|faltas):/ })
db.procedures.deleteMany({ legacyId: /^tratexec:/ })
db.treatmentplans.deleteMany({ legacyId: /^(planotrat|orclivre):/ })
db.clinicalrecords.deleteMany({})          // só se ainda não houver registos novos
db.legacyinvoices.deleteMany({})
db.documents.deleteMany({ legacyId: /^documents:/ })
```

Os ficheiros no R2 ficam (os scripts 09/10 detetam-nos e não voltam a enviar).

Só a Buraca (não toca no Colombo):

```js
const buraca = (await db.clinics.findOne({ slug: 'buraca' }))._id
db.appointments.deleteMany({ legacyId: /^buraca:/ })
db.procedures.deleteMany({ legacyId: /^buraca:/ })
db.treatmentplans.deleteMany({ legacyId: /^buraca:/ })
db.legacyinvoices.deleteMany({ legacyId: /^buraca:/ })
db.documents.deleteMany({ legacyId: /^buraca:/ })
db.clinicalrecords.updateMany({}, { $pull: { notes: { legacyId: /^buraca:/ } } })
db.odontograms.deleteMany({ patientId: { $in: db.patients.distinct('_id', { legacyId: /^buraca:/ }) } })
db.clinicalrecords.deleteMany({ patientId: { $in: db.patients.distinct('_id', { legacyId: /^buraca:/ }) } })
db.patients.deleteMany({ legacyId: /^buraca:/ })
db.patients.updateMany({ 'legacyData.buraca': { $exists: true } }, { $unset: { 'legacyData.buraca': '' } })
db.doctors.deleteMany({ legacyId: /^buraca:/ })
db.doctors.updateMany({ 'legacyData.buraca': { $exists: true } }, { $unset: { 'legacyData.buraca': '' } })
db.employees.deleteMany({ legacyId: /^buraca:/ })
db.employees.updateMany({ 'legacyData.buraca': { $exists: true } }, { $unset: { 'legacyData.buraca': '' }, $pull: { clinicIds: buraca } })
```

(Os contactos preenchidos nas fichas do Colombo juntadas ficam — só se preencheram os que estavam vazios.)

## 4. Decisões tomadas

- **Tudo vai para a clínica `colombo`** (só `RefClinica=1` existe no Dentoral do Colombo). A Buraca tem base própria — ver 2b.
- **Histórico clínico e financeiro completo** (2010→) — obrigação legal de conservação (processo
  clínico; documentos fiscais 10 anos).
- **Faturação antiga é arquivo só-leitura** (`LegacyInvoice`) — nunca se reemite nem altera.
  Faturação nova sai do `Invoice` do CDC.
- **Consentimentos não são fabricados**: só os PDFs RGPD digitalizados (ItemNumber 4) entram
  como `Document` categoria `consent`; `Patient.consents` fica a `null` → a clínica recolhe de
  novo na app. Autorizações do Dentoral (`autoriza`) ficam em `legacyData`.
- **Agenda sem paciente (2.3M linhas)** = bloqueios/slots vazios → não migrada.
- **Ficha de anamnese nova (questionnaire)** não é preenchida — os 14 Sim/Não do Dentoral vão
  para `anamnesisNotes` + `legacyData.anamnese`; o paciente volta a preencher a ficha.
- **Odontograma** (tratexec `Inicial='Sim'`, toothstat) — fase 2.
- **Não migrados**: `log`, `sms`, `avisosagd`, `tabelatomd`, `salas` (centros de custo),
  `toothstat` (estado de UI), `listaespera` (fila de chamada do dia, não é lista de espera),
  `urgencias`, `pacalternativo`, `telefones` (já absorvidos na ficha), `tratrecall`.
- Médicos **sem `User`** (não têm email no Dentoral) — criar contas à mão na app.

## 5. Pressupostos a validar com o Victor

1. **Dias da semana em `agdconf`**: assumi `DiaSemana` 1 = segunda-feira.
2. **Bitmask de faces** (`tratexec.Face`, `doclin.Faces`): 1=O, 2=M, 4=D, 16=V, 32=L.
3. **`tratexec.SitFac`**: 0 por faturar, 1 faturado, 2 faturado parcial, 50 ?, 99 anulado.
4. **`obsger.Tipo`**: 22 = observação geral, 15 = alerta (vai com prefixo `[Alerta]`).
5. **`ccorrentes.TipPag`**: 1 dinheiro, 2 cheque, 3 multibanco.
6. **`defdocs`**: tipos 120–129 (série CL) — nomes/siglas são lidos da tabela se existir.
7. **`TipoAcesso` 5/6 ou `Cedula` preenchida** = médico; resto = funcionário.
8. `obsdent`, `anmtexto`, `anmtitulo`, `defdocs`, `ccconcilia` têm mapeamento **dinâmico**
   (o script imprime as colunas que escolheu no arranque — confirmar no log).

## 6. Depois da migração

- Atlas: subir para **Flex/M10** e ligar backups antes do go-live (M0 não tem backup).
- Rodar password `contacto_db_user` (ficou exposta num screenshot) e atualizar `.env.local` + Vercel.
- Criar `User` para cada médico/funcionário e ligar a `doctorId`/`employeeId`.
- Rever médicos-placeholder (`dentoral:0`): consultas/atos cujo código de médico não existe em `medicos`.
