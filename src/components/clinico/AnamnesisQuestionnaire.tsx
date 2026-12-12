// 📄 src/components/clinico/AnamnesisQuestionnaire.tsx
// =============================================================================
// CDC Clínicas — Ficha de anamnese completa (Fase 3B, E19) — Client Component
// -----------------------------------------------------------------------------
// Um formulário para três contextos (`mode`):
//   staff   — receção/admin na ficha (saveQuestionnaireAction)
//   doctor  — médico na ficha (fica logo validada)
//   patient — portal (savePortalQuestionnaireAction; fica "por validar")
// Reproduz a ficha em papel bloco a bloco: Geral → Odontopediatria (só
// menores de 18, ou se o utilizador ligar) → Harmonização Orofacial (ligável).
// Campos uncontrolled com nomes por prefixo ("g.x", "p.x", "a.x"; listas com
// "[]") — o servidor faz o parse (lib/anamnesis.ts).
//
// 5.ª ronda/04 (Victor, nov. 2026): quatro perguntas OBRIGATÓRIAS (cirurgia,
// reação anestésica, medicação, alergias) com asterisco e fundo amarelo que
// passa a verde quando respondidas; "Guardar anamnese" só fica ativo com
// todas a verde. Essas quatro são controladas (estado `req`) para se saber
// em cada momento o que falta; o resto continua uncontrolled e opcional.
// `submitLabel`/`hideOptionalBlocks` servem a janela bloqueante da consulta.
// =============================================================================

'use client';

import {
  useEffect,
  useRef,
  useState,
  useTransition,
} from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  saveQuestionnaireAction,
  savePortalQuestionnaireAction,
  saveAnamnesisDraftAction,
  loadAnamnesisDraftAction,
  deleteAnamnesisDraftAction,
  type AnamnesisActionState,
} from '@/actions/anamnesis';
import {
  CONDITIONS,
  ALLERGIES,
  DENTAL_FREQUENCY,
  TREATMENTS_DONE,
  ORAL_HAS,
  ORAL_SYMPTOMS,
  PED_HABITS,
  PED_BREATHING,
  YES_NO_UNKNOWN,
  PED_BEHAVIOR,
  PED_BRUSHINGS,
  FREQ3,
  SMILE_SATISFACTION,
  HOF_IMPROVE,
  HOF_PROCEDURES,
  HOF_CONTRAINDICATIONS,
  REQUIRED_KEYS,
  REQUIRED_LABEL,
  requiredStatus,
  type QuestionnaireData,
} from '@/lib/anamnesis';
import { Button } from '@/components/ui/Button';
import {
  DRAFT_SKIP_FIELDS,
  DRAFT_VERSION,
  draftEntriesFrom,
  groupEntries,
  purgeAnamnesisDrafts,
  type AnamnesisDraft,
} from '@/lib/anamnesis-draft';

type Catalog = readonly (readonly [string, string])[];


export function AnamnesisQuestionnaire(props: {
  mode: 'staff' | 'doctor' | 'patient';
  patientId?: string; // obrigatório em staff/doctor
  initial: QuestionnaireData | null;
  isMinor: boolean;
  /** Auditoria 12/12/2026: revisão da ficha que esta página carregou */
  revision: number;
  /** Utilizador da sessão — isola o rascunho local (sem ele, não há rascunho) */
  draftScope?: string;
  onSaved?: () => void;
}) {
  // Uma versão nova vinda do servidor (refresh depois de gravar, gravação de
  // outra pessoa) só substitui o formulário se ele não tiver alterações por
  // gravar — senão fica o aviso de conflito e o rascunho (nada se apaga às
  // escondidas). Depois de gravar, a revisão-base passa a ser a devolvida
  // pelo servidor (gravar de novo não é um "conflito consigo próprio").
  const [view, setView] = useState({ revision: props.revision, initial: props.initial });
  const [dirty, setDirty] = useState(false);
  const [lastSaved, setLastSaved] = useState<number | null>(null);
  if (props.revision !== view.revision && !dirty) {
    setView({ revision: props.revision, initial: props.initial });
    setLastSaved(null);
  }
  const base = lastSaved ?? view.revision;
  return (
    <QuestionnaireForm
      key={view.revision}
      {...props}
      initial={view.initial}
      baseRevision={base}
      newerOnServer={dirty && props.revision > base}
      onDirtyChange={setDirty}
      onSavedRevision={setLastSaved}
    />
  );
}

/** Nomes dos campos controlados pelo estado `req` (repostos pelo rascunho) */
type ReqState = {
  surgeryLast12m: boolean | null;
  surgeryWhich: string;
  anesthesiaReaction: boolean | null;
  anesthesiaReactionWhich: string;
  takesMedication: boolean | null;
  medicationWhich: string;
  allergies: string[];
  allergiesOther: string;
  noKnownAllergies: boolean;
};

function QuestionnaireForm({
  mode,
  patientId,
  initial,
  isMinor,
  draftScope,
  onSaved,
  baseRevision,
  newerOnServer,
  onDirtyChange,
  onSavedRevision,
}: {
  mode: 'staff' | 'doctor' | 'patient';
  patientId?: string;
  initial: QuestionnaireData | null;
  isMinor: boolean;
  draftScope?: string;
  onSaved?: () => void;
  baseRevision: number;
  newerOnServer: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSavedRevision: (revision: number) => void;
}) {
  const router = useRouter();
  const serverAction =
    mode === 'patient'
      ? savePortalQuestionnaireAction
      : saveQuestionnaireAction;
  const [pending, startSave] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [dirty, setDirtyState] = useState(false);
  const setDirty = (v: boolean) => {
    setDirtyState(v);
    onDirtyChange(v);
  };
  const [conflict, setConflict] = useState(false);
  // Sobe a cada alteração: o efeito do rascunho grava com atraso
  const [editTick, setEditTick] = useState(0);

  // --- Rascunho NO SERVIDOR (auditoria de 12/12/2026) ---------------------
  // Dados clínicos não ficam no browser: o rascunho vai para a base, ligado a
  // quem o escreve e ao paciente (actions/anamnesis — mesmo acesso da ficha).
  // `draftScope` (utilizador da sessão) só liga/desliga a funcionalidade.
  const draftsOn = Boolean(draftScope);
  const draftPatient = patientId ?? null;
  const [serverDraft, setServerDraft] = useState<AnamnesisDraft | null>(null);
  const [draftHandled, setDraftHandled] = useState(false);
  // Oferece-se o rascunho que existia ao abrir a ficha; depois de começar a
  // escrever, o rascunho passa a ser o das alterações em curso (sem aviso)
  const draft = draftHandled || dirty ? null : serverDraft;
  const pendingRestore = useRef<AnamnesisDraft | null>(null);

  useEffect(() => {
    if (!draftsOn) return;
    let alive = true;
    loadAnamnesisDraftAction(draftPatient)
      .then(r => {
        if (!alive || !('draft' in r) || !r.draft) return;
        setServerDraft({
          v: DRAFT_VERSION,
          savedAt: r.draft.savedAt,
          baseRevision: r.draft.baseRevision,
          ...r.draft.payload,
        });
      })
      .catch(err => console.warn('[anamnese] rascunho indisponível', err));
    return () => {
      alive = false;
    };
  }, [draftsOn, draftPatient]);

  const clearDraft = () => {
    setServerDraft(null);
    if (!draftsOn) return;
    deleteAnamnesisDraftAction(draftPatient).catch(err =>
      console.warn('[anamnese] rascunho não descartado', err),
    );
  };

  // Versões anteriores guardavam o rascunho no sessionStorage: apagar o que
  // ainda lá estiver (dados clínicos não devem ficar no browser)
  useEffect(() => {
    try {
      purgeAnamnesisDrafts(window.sessionStorage);
    } catch {
      /* sessionStorage indisponível */
    }
  }, []);

  // Aviso do browser ao sair/recarregar com alterações por gravar
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const [includePediatric, setIncludePediatric] = useState(
    initial?.pediatric != null || isMinor,
  );
  const [includeAesthetic, setIncludeAesthetic] = useState(
    initial?.aesthetic != null,
  );

  const g = initial?.general;
  const p = initial?.pediatric;
  const a = initial?.aesthetic;

  // --- 5.ª ronda/04: respostas obrigatórias (controladas) -------------------
  const [req, setReq] = useState<ReqState>({
    surgeryLast12m: g?.surgeryLast12m ?? null,
    surgeryWhich: g?.surgeryWhich ?? '',
    anesthesiaReaction: g?.anesthesiaReaction ?? null,
    anesthesiaReactionWhich: g?.anesthesiaReactionWhich ?? '',
    takesMedication: g?.takesMedication ?? null,
    medicationWhich: g?.medicationWhich ?? '',
    allergies: [...(g?.allergies ?? [])] as string[],
    allergiesOther: g?.allergiesOther ?? '',
    noKnownAllergies: g?.noKnownAllergies ?? false,
  });
  const done = requiredStatus(req);
  const missing = REQUIRED_KEYS.filter(k => !done[k]);
  const complete = missing.length === 0;

  // Gravar o rascunho no servidor (com atraso, não a cada tecla)
  useEffect(() => {
    if (!dirty || !draftsOn) return;
    const t = setTimeout(() => {
      const form = formRef.current;
      if (!form) return;
      saveAnamnesisDraftAction(draftPatient, baseRevision, {
        entries: draftEntriesFrom(new FormData(form)),
        req,
        includePediatric,
        includeAesthetic,
      })
        .then(r => {
          if ('error' in r) console.warn('[anamnese] rascunho não guardado:', r.error);
        })
        .catch(err => console.warn('[anamnese] rascunho não guardado', err));
    }, 1500);
    return () => clearTimeout(t);
  }, [dirty, draftsOn, draftPatient, editTick, req, includePediatric, includeAesthetic, baseRevision]);

  // Qualquer alteração (campos livres, obrigatórios, blocos) passa por aqui:
  // os eventos de input/change sobem até ao <form>
  const markDirty = () => {
    if (!dirty) setDirty(true);
    setEditTick(t => t + 1);
  };

  // Repor um rascunho: primeiro o estado (que monta os blocos opcionais),
  // depois — já com os blocos no ecrã — os campos não controlados
  const [restoreTick, setRestoreTick] = useState(0);
  const restoreDraft = (d: AnamnesisDraft) => {
    pendingRestore.current = d;
    setIncludePediatric(d.includePediatric);
    setIncludeAesthetic(d.includeAesthetic);
    setReq(r => ({ ...r, ...(d.req as Partial<ReqState>) }));
    setDraftHandled(true);
    setDirty(true);
    setRestoreTick(t => t + 1);
  };
  useEffect(() => {
    const d = pendingRestore.current;
    const form = formRef.current;
    if (!d || !form) return;
    pendingRestore.current = null;
    const values = groupEntries(d.entries);
    for (const el of Array.from(form.elements)) {
      if (
        !(el instanceof HTMLInputElement) &&
        !(el instanceof HTMLTextAreaElement) &&
        !(el instanceof HTMLSelectElement)
      ) {
        continue;
      }
      const name = el.name;
      if (!name || DRAFT_SKIP_FIELDS.has(name)) continue;
      const v = values.get(name) ?? [];
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        el.checked = v.includes(el.value);
      } else if (!(el instanceof HTMLInputElement && el.type === 'hidden')) {
        el.value = v[0] ?? '';
      }
    }
    toast.success('Rascunho recuperado. Reveja as respostas e grave.');
  }, [restoreTick]);

  const save = async (fd: FormData) => {
    let res: AnamnesisActionState;
    try {
      res = await serverAction(undefined, fd);
    } catch {
      // Falha de rede/servidor: a ficha NÃO foi gravada; nada se apaga
      res = {
        error:
          'Não foi possível contactar o servidor — a ficha NÃO foi gravada. As respostas continuam no formulário; tente gravar de novo.',
      };
    } finally {
      submitting.current = false;
    }
    if (!res || 'error' in res) {
      const conflictNow = Boolean(res && 'conflict' in res && res.conflict);
      if (conflictNow) setConflict(true);
      toast.error(res?.error ?? 'A ficha não foi gravada.', {
        duration: conflictNow ? 10000 : 6000,
      });
      return;
    }
    // Só aqui (resposta positiva do servidor) a ficha conta como gravada
    clearDraft();
    setDirty(false);
    if (typeof res.revision === 'number') onSavedRevision(res.revision);
    toast.success(
      mode === 'patient'
        ? 'Ficha enviada. Obrigado — o seu médico vai validá-la na consulta.'
        : 'Ficha de anamnese guardada.',
    );
    router.refresh();
    onSaved?.();
  };

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    // Sem o reset automático dos <form action>: se o servidor recusar ou a
    // rede falhar, as respostas ficam todas no formulário
    e.preventDefault();
    if (pending || submitting.current || !complete) return;
    submitting.current = true;
    const fd = new FormData(e.currentTarget);
    startSave(() => save(fd));
  };

  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      onInput={markDirty}
      onChange={markDirty}
      style={{ display: 'flex', flexDirection: 'column', gap: 22 }}
    >
      {patientId && <input type='hidden' name='patientId' value={patientId} />}
      <input type='hidden' name='anamnesisRevision' value={baseRevision} />

      {draft && (
        <div
          role='status'
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: '10px 12px',
            borderRadius: '8px',
            backgroundColor: '#EEF2FF',
            border: '1px solid #C9D3F5',
            fontSize: '13px',
            color: '#1B2A6B',
          }}
        >
          <span style={{ flex: 1, minWidth: 220 }}>
            Há respostas por gravar desta ficha (rascunho de{' '}
            {new Date(draft.savedAt).toLocaleTimeString('pt-PT', {
              hour: '2-digit',
              minute: '2-digit',
            })}
            ).
            {draft.baseRevision !== baseRevision && (
              <>
                {' '}
                <strong>
                  Atenção: a ficha foi gravada por outra pessoa depois desse
                  rascunho.
                </strong>{' '}
                Ao recuperar, as respostas do rascunho substituem as da versão
                atual — reveja-as antes de gravar.
              </>
            )}
          </span>
          <Button size='sm' type='button' onClick={() => restoreDraft(draft)}>
            Recuperar rascunho
          </Button>
          <Button
            size='sm'
            type='button'
            variant='ghost'
            onClick={() => {
              clearDraft();
              setDraftHandled(true);
            }}
          >
            Descartar
          </Button>
        </div>
      )}

      {(conflict || newerOnServer) && (
        <p
          role='alert'
          style={{
            margin: 0,
            padding: '10px 12px',
            borderRadius: '8px',
            backgroundColor: '#FBE9E7',
            border: '1px solid #E5B9B5',
            fontSize: '13px',
            color: '#7A1D14',
          }}
        >
          Outra pessoa gravou esta ficha depois de a abrir. As suas alterações
          NÃO foram gravadas e estão guardadas no rascunho deste separador.
          Recarregue a página e use “Recuperar rascunho” para as rever sobre a
          versão atual.
        </p>
      )}

      <p
        style={{
          margin: 0,
          padding: '8px 12px',
          borderRadius: '8px',
          backgroundColor: complete ? REQ_OK.bg : REQ_TODO.bg,
          border: `1px solid ${complete ? REQ_OK.border : REQ_TODO.border}`,
          fontSize: '12.5px',
          color: '#3A3F4A',
        }}
      >
        Os campos com <strong>*</strong> são obrigatórios: ficam a amarelo
        enquanto faltam e a verde quando estão respondidos.{' '}
        {complete
          ? 'Estão todos preenchidos.'
          : `Falta${missing.length === 1 ? '' : 'm'}: ${missing.map(k => REQUIRED_LABEL[k]).join(' · ')}.`}
      </p>

      {/* ================= ANAMNESE GERAL ================= */}
      <Block title='Anamnese geral · Medicina dentária'>
        <Field label='Motivo da consulta'>
          <TextInput name='g.reason' defaultValue={g?.reason} maxLength={300} />
        </Field>

        <Group title='História médica — assinale se possui ou já possuiu'>
          <CheckGrid
            name='g.conditions[]'
            cat={CONDITIONS}
            selected={g?.conditions}
          />
          <Field label='Outra'>
            <TextInput
              name='g.conditionsOther'
              defaultValue={g?.conditionsOther}
            />
          </Field>
        </Group>

        <Group title='Cirurgia e anestesia'>
          <RequiredYesNoWhich
            label='Fez alguma cirurgia nos últimos 12 meses?'
            name='g.surgeryLast12m'
            whichName='g.surgeryWhich'
            value={req.surgeryLast12m}
            which={req.surgeryWhich}
            ok={done.surgery}
            onChange={(value, which) =>
              setReq(r => ({ ...r, surgeryLast12m: value, surgeryWhich: which }))
            }
          />
          <YesNoWhich
            label='Já foi submetido(a) a anestesia?'
            name='g.anesthesiaBefore'
            whichName='g.anesthesiaWhich'
            value={g?.anesthesiaBefore}
            which={g?.anesthesiaWhich}
          />
          <RequiredYesNoWhich
            label='Teve alguma reação ou complicação anestésica?'
            name='g.anesthesiaReaction'
            whichName='g.anesthesiaReactionWhich'
            value={req.anesthesiaReaction}
            which={req.anesthesiaReactionWhich}
            ok={done.anesthesia}
            danger
            onChange={(value, which) =>
              setReq(r => ({
                ...r,
                anesthesiaReaction: value,
                anesthesiaReactionWhich: which,
              }))
            }
          />
        </Group>

        <Group title='Medicação e alergias'>
          <Field label='Observações médicas relevantes'>
            <TextInput
              name='g.medicalObservations'
              defaultValue={g?.medicalObservations}
              maxLength={500}
            />
          </Field>
          <RequiredYesNoWhich
            label='Toma medicação regularmente?'
            name='g.takesMedication'
            whichName='g.medicationWhich'
            value={req.takesMedication}
            which={req.medicationWhich}
            ok={done.medication}
            whichPlaceholder='Qual? Indicar sempre anticoagulantes e bisfosfonatos'
            onChange={(value, which) =>
              setReq(r => ({ ...r, takesMedication: value, medicationWhich: which }))
            }
          />
          <YesNoWhich
            label='Toma suplementos?'
            name='g.takesSupplements'
            whichName='g.supplementsWhich'
            value={g?.takesSupplements}
            which={g?.supplementsWhich}
          />
          {/* 5.ª ronda/04: obrigatório — pelo menos uma opção ou "Sem
              alergias conhecidas" */}
          <div style={reqBox(done.allergies)}>
            <p style={{ ...subLabel, margin: 0 }}>
              Alergias ou intolerâncias <ReqMark ok={done.allergies} />
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                gap: '6px 14px',
              }}
            >
              {ALLERGIES.map(([k, label]) => (
                <label key={k} style={checkLabel(req.noKnownAllergies)}>
                  <input
                    type='checkbox'
                    name='g.allergies[]'
                    value={k}
                    checked={req.allergies.includes(k)}
                    disabled={req.noKnownAllergies}
                    onChange={e =>
                      setReq(r => ({
                        ...r,
                        allergies: e.target.checked
                          ? [...r.allergies, k]
                          : r.allergies.filter(x => x !== k),
                      }))
                    }
                    style={{ width: 16, height: 16, accentColor: '#B3261E' }}
                  />
                  {label}
                </label>
              ))}
            </div>
            <Field label='Outra — qual?'>
              <input
                className='cdc-field'
                name='g.allergiesOther'
                value={req.allergiesOther}
                disabled={req.noKnownAllergies}
                onChange={e =>
                  setReq(r => ({ ...r, allergiesOther: e.target.value }))
                }
                maxLength={200}
                style={{ ...inputStyle, opacity: req.noKnownAllergies ? 0.5 : 1 }}
              />
            </Field>
            <label style={{ ...checkLabel(false), fontWeight: 700 }}>
              <input
                type='checkbox'
                name='g.noKnownAllergies'
                checked={req.noKnownAllergies}
                onChange={e =>
                  setReq(r => ({
                    ...r,
                    noKnownAllergies: e.target.checked,
                    // "sem alergias" limpa as que estavam marcadas
                    ...(e.target.checked
                      ? { allergies: [], allergiesOther: '' }
                      : {}),
                  }))
                }
                style={{ width: 16, height: 16, accentColor: '#1B7A3D' }}
              />
              Sem alergias conhecidas
            </label>
          </div>
        </Group>

        <Group title='História de medicina dentária'>
          <div style={grid2}>
            <Field label='Última consulta de medicina dentária'>
              <TextInput
                type='date'
                name='g.lastDentalVisit'
                defaultValue={g?.lastDentalVisit}
              />
            </Field>
            <Field label='Frequência'>
              <RadioRow
                name='g.frequency'
                cat={DENTAL_FREQUENCY}
                value={g?.frequency}
              />
            </Field>
          </div>
          <p style={subLabel}>Tratamentos realizados</p>
          <CheckGrid
            name='g.treatmentsDone[]'
            cat={TREATMENTS_DONE}
            selected={g?.treatmentsDone}
          />
          <Field label='Outro'>
            <TextInput
              name='g.treatmentsOther'
              defaultValue={g?.treatmentsOther}
            />
          </Field>
        </Group>

        <Group title='Higiene oral'>
          <div style={grid2}>
            <Field label='Escovagem por dia'>
              <TextInput
                name='g.brushingsPerDay'
                defaultValue={g?.brushingsPerDay}
                maxLength={40}
                placeholder='ex.: 2'
              />
            </Field>
            <YesNo
              label='Usa fio dentário diariamente?'
              name='g.flossDaily'
              value={g?.flossDaily}
            />
            <YesNo
              label='Escovilhões?'
              name='g.interdentalBrushes'
              value={g?.interdentalBrushes}
            />
            <YesNo
              label='Elixir para bochechar?'
              name='g.mouthwash'
              value={g?.mouthwash}
            />
          </div>
          <p style={subLabel}>Possui</p>
          <CheckGrid name='g.has[]' cat={ORAL_HAS} selected={g?.has} />
        </Group>

        <Group title='Sintomas orais'>
          <CheckGrid
            name='g.symptoms[]'
            cat={ORAL_SYMPTOMS}
            selected={g?.symptoms}
          />
          <Field label='Outros'>
            <TextInput name='g.symptomsOther' defaultValue={g?.symptomsOther} />
          </Field>
        </Group>
      </Block>

      {/* ================= ODONTOPEDIATRIA ================= */}
      <Block
        title='Anamnese · Odontopediatria'
        toggle={{
          name: 'includePediatric',
          checked: includePediatric,
          onChange: setIncludePediatric,
          label: isMinor
            ? 'Paciente menor de 18 — bloco aplicável'
            : 'Aplicar bloco de odontopediatria',
        }}
      >
        {includePediatric && (
          <>
            <Group title='Hábitos'>
              <CheckGrid
                name='p.habits[]'
                cat={PED_HABITS}
                selected={p?.habits}
              />
              <Field label='Outro'>
                <TextInput name='p.habitsOther' defaultValue={p?.habitsOther} />
              </Field>
              <div style={grid2}>
                <Field label='Respiração'>
                  <RadioRow
                    name='p.breathing'
                    cat={PED_BREATHING}
                    value={p?.breathing}
                  />
                </Field>
                <Field label='Bruxismo noturno'>
                  <RadioRow
                    name='p.nocturnalBruxism'
                    cat={YES_NO_UNKNOWN}
                    value={p?.nocturnalBruxism}
                  />
                </Field>
                <Field label='Range ou aperta os dentes'>
                  <RadioRow
                    name='p.clenching'
                    cat={YES_NO_UNKNOWN}
                    value={p?.clenching}
                  />
                </Field>
                <Field label='Fala ou deglutição alterada'>
                  <RadioRow
                    name='p.speechSwallow'
                    cat={YES_NO_UNKNOWN}
                    value={p?.speechSwallow}
                  />
                </Field>
              </div>
              <YesNoWhich
                label='Problemas de sono?'
                name='p.sleepProblems'
                whichName='p.sleepWhich'
                value={p?.sleepProblems}
                which={p?.sleepWhich}
              />
            </Group>

            <Group title='Comportamento'>
              <CheckGrid
                name='p.behavior[]'
                cat={PED_BEHAVIOR}
                selected={p?.behavior}
              />
              <Field label='Outro — qual?'>
                <TextInput
                  name='p.behaviorOther'
                  defaultValue={p?.behaviorOther}
                />
              </Field>
              <YesNoWhich
                label='Já teve alguma experiência negativa no dentista?'
                name='p.negativeExperience'
                whichName='p.negativeWhich'
                value={p?.negativeExperience}
                which={p?.negativeWhich}
              />
            </Group>

            <Group title='Dados médicos'>
              <YesNoWhich
                label='Doenças infantis?'
                name='p.childhoodDiseases'
                whichName='p.childhoodWhich'
                value={p?.childhoodDiseases}
                which={p?.childhoodWhich}
              />
              <YesNoWhich
                label='Alergias?'
                name='p.allergies'
                whichName='p.allergiesWhich'
                value={p?.allergies}
                which={p?.allergiesWhich}
                danger
              />
              <YesNoWhich
                label='Doenças infectocontagiosas?'
                name='p.infectious'
                whichName='p.infectiousWhich'
                value={p?.infectious}
                which={p?.infectiousWhich}
              />
            </Group>

            <Group title='Higiene e alimentação'>
              <div style={grid2}>
                <Field label='Quem realiza a escovagem'>
                  <TextInput name='p.brushedBy' defaultValue={p?.brushedBy} />
                </Field>
                <Field label='Escovagens por dia'>
                  <RadioRow
                    name='p.brushingsPerDay'
                    cat={PED_BRUSHINGS}
                    value={p?.brushingsPerDay}
                  />
                </Field>
                <YesNo
                  label='Usa fio dentário?'
                  name='p.floss'
                  value={p?.floss}
                />
                <YesNo
                  label='Usa dentífrico fluoretado?'
                  name='p.fluorideToothpaste'
                  value={p?.fluorideToothpaste}
                />
                <Field label='Consumo de açúcar / doces'>
                  <RadioRow name='p.sugar' cat={FREQ3} value={p?.sugar} />
                </Field>
                <Field label='Bebidas açucaradas / refrigerantes'>
                  <RadioRow name='p.sodas' cat={FREQ3} value={p?.sodas} />
                </Field>
              </div>
              <YesNoWhich
                label='Restrições alimentares?'
                name='p.dietRestrictions'
                whichName='p.dietWhich'
                value={p?.dietRestrictions}
                which={p?.dietWhich}
              />
            </Group>
          </>
        )}
      </Block>

      {/* ================= HARMONIZAÇÃO OROFACIAL ================= */}
      <Block
        title='Anamnese · Harmonização orofacial'
        toggle={{
          name: 'includeAesthetic',
          checked: includeAesthetic,
          onChange: setIncludeAesthetic,
          label: 'Aplicar bloco de harmonização / estética',
        }}
      >
        {includeAesthetic && (
          <>
            <Field label='Qual o grau de satisfação com o seu sorriso?'>
              <RadioRow
                name='a.satisfaction'
                cat={SMILE_SATISFACTION}
                value={a?.satisfaction}
              />
            </Field>
            <p style={subLabel}>O que gostaria de melhorar?</p>
            <CheckGrid
              name='a.improve[]'
              cat={HOF_IMPROVE}
              selected={a?.improve}
            />
            <p style={subLabel}>Procedimentos anteriores</p>
            <CheckGrid
              name='a.procedures[]'
              cat={HOF_PROCEDURES}
              selected={a?.procedures}
            />
            <Field label='Outro — qual?'>
              <TextInput
                name='a.proceduresOther'
                defaultValue={a?.proceduresOther}
              />
            </Field>
            <p style={subLabel}>Contraindicações / histórico</p>
            <CheckGrid
              name='a.contraindications[]'
              cat={HOF_CONTRAINDICATIONS}
              selected={a?.contraindications}
              danger
            />
          </>
        )}
      </Block>

      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
          gap: 12,
          position: 'sticky',
          // por cima do menu inferior do telemóvel (0 onde ele não existe)
          bottom: 'var(--cdc-bottom-nav-h, 0px)',
          padding: '10px 0',
          backgroundColor: '#FFFFFF',
          borderTop: '1px solid #EEF1F8',
        }}
      >
        <span style={{ fontSize: '12px', color: '#6A7186' }} aria-live='polite'>
          {pending
            ? 'A gravar… não feche esta página.'
            : dirty
              ? 'Há alterações por gravar.'
              : mode === 'patient'
                ? 'Ao enviar, declara que as respostas são verdadeiras.'
                : 'Guardar substitui a ficha anterior e renova a validade por 1 ano.'}
        </span>
        <Button
          type='submit'
          loading={pending}
          disabled={!complete || pending}
          title={
            complete
              ? undefined
              : `Falta: ${missing.map(k => REQUIRED_LABEL[k]).join(' · ')}`
          }
        >
          {mode === 'patient' ? 'Enviar ficha' : 'Guardar anamnese'}
        </Button>
      </div>
    </form>
  );
}

// -----------------------------------------------------------------------------
// Building blocks (estilos inline — convenção do projeto)
// -----------------------------------------------------------------------------
const grid2: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
  gap: '12px 18px',
};
const subLabel: React.CSSProperties = {
  margin: '4px 0 0',
  fontSize: '13px',
  fontWeight: 600,
  color: '#1B2A6B',
};
const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: '1.5px solid #B9C3E0',
  borderRadius: '8px',
  padding: '8px 10px',
  fontSize: '14px',
  color: '#1B2A6B',
  backgroundColor: '#FBFCFF',
};

function Block({
  title,
  toggle,
  children,
}: {
  title: string;
  toggle?: {
    name: string;
    checked: boolean;
    onChange: (v: boolean) => void;
    label: string;
  };
  children: React.ReactNode;
}) {
  return (
    <section
      style={{
        border: '1px solid #EEF1F8',
        borderRadius: '14px',
        overflow: 'hidden',
        backgroundColor: '#FFFFFF',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '12px 16px',
          backgroundColor: '#1B2A6B',
          color: '#FFFFFF',
          fontSize: '13px',
          fontWeight: 700,
          letterSpacing: '0.4px',
          textTransform: 'uppercase',
        }}
      >
        <span>{title}</span>
        {toggle && (
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontSize: '12px',
              fontWeight: 600,
              textTransform: 'none',
              letterSpacing: 0,
              cursor: 'pointer',
            }}
          >
            <input
              type='checkbox'
              name={toggle.name}
              checked={toggle.checked}
              onChange={e => toggle.onChange(e.target.checked)}
              style={{ accentColor: '#FFFFFF' }}
            />
            {toggle.label}
          </label>
        )}
      </div>
      {(!toggle || toggle.checked) && (
        <div
          style={{
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          {children}
        </div>
      )}
    </section>
  );
}

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        borderTop: '1px dashed #E3E8F5',
        paddingTop: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <h4
        style={{
          margin: 0,
          fontSize: '13px',
          fontWeight: 700,
          color: '#2743A6',
        }}
      >
        {title}
      </h4>
      {children}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#3A3F4A' }}>
        {label}
      </span>
      {children}
    </label>
  );
}

// --- 5.ª ronda/04: campos obrigatórios (amarelo → verde) ---------------------
const REQ_TODO = { bg: '#FFF8D6', border: '#E6C84A' };
const REQ_OK = { bg: '#E7F6EC', border: '#8FCFA3' };

function reqBox(ok: boolean): React.CSSProperties {
  const c = ok ? REQ_OK : REQ_TODO;
  return {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '10px 12px',
    borderRadius: '10px',
    backgroundColor: c.bg,
    border: `1px solid ${c.border}`,
  };
}

function checkLabel(disabled: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    fontSize: '13.5px',
    color: '#1C2233',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.5 : 1,
  };
}

function ReqMark({ ok }: { ok: boolean }) {
  return (
    <span
      title='Campo obrigatório'
      style={{ color: ok ? '#1B7A3D' : '#B3261E', fontWeight: 800 }}
    >
      *
    </span>
  );
}

/** Sim/Não + "Qual?" obrigatório e controlado; sem resposta pré-selecionada */
function RequiredYesNoWhich({
  label,
  name,
  whichName,
  value,
  which,
  ok,
  danger,
  whichPlaceholder = 'Qual?',
  onChange,
}: {
  label: string;
  name: string;
  whichName: string;
  value: boolean | null;
  which: string;
  ok: boolean;
  danger?: boolean;
  whichPlaceholder?: string;
  onChange: (value: boolean | null, which: string) => void;
}) {
  return (
    <div
      style={{
        ...reqBox(ok),
        display: 'grid',
        gridTemplateColumns:
          'minmax(220px, 1fr) minmax(120px, auto) minmax(200px, 2fr)',
        gap: '6px 14px',
        alignItems: 'center',
      }}
    >
      <span style={{ fontSize: '13.5px', color: '#1C2233' }}>
        {label} <ReqMark ok={ok} />
      </span>
      <div style={{ display: 'flex', gap: 14 }}>
        {(['nao', 'sim'] as const).map(v => (
          <label
            key={v}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: '13.5px',
              cursor: 'pointer',
            }}
          >
            <input
              type='radio'
              name={name}
              value={v}
              checked={value === (v === 'sim')}
              onChange={() => onChange(v === 'sim', v === 'sim' ? which : '')}
              style={{ accentColor: danger ? '#B3261E' : '#2743A6' }}
            />
            {v === 'sim' ? 'Sim' : 'Não'}
          </label>
        ))}
      </div>
      <input
        className='cdc-field'
        name={whichName}
        value={which}
        onChange={e => onChange(value, e.target.value)}
        placeholder={whichPlaceholder}
        maxLength={200}
        disabled={value !== true}
        style={{ ...inputStyle, opacity: value === true ? 1 : 0.5 }}
      />
    </div>
  );
}

function TextInput({
  defaultValue,
  ...rest
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'defaultValue'> & {
  defaultValue?: string | null;
}) {
  return (
    <input
      className='cdc-field'
      style={inputStyle}
      defaultValue={defaultValue ?? ''}
      {...rest}
    />
  );
}

function CheckGrid({
  name,
  cat,
  selected,
  danger,
}: {
  name: string;
  cat: Catalog;
  selected?: readonly string[] | null;
  danger?: boolean;
}) {
  const set = new Set(selected ?? []);
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
        gap: '6px 14px',
      }}
    >
      {cat.map(([k, label]) => (
        <label
          key={k}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: '13.5px',
            color: '#1C2233',
            cursor: 'pointer',
          }}
        >
          <input
            type='checkbox'
            name={name}
            value={k}
            defaultChecked={set.has(k)}
            style={{
              width: 16,
              height: 16,
              accentColor: danger ? '#B3261E' : '#2743A6',
            }}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function RadioRow({
  name,
  cat,
  value,
}: {
  name: string;
  cat: Catalog;
  value?: string | null;
}) {
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', paddingTop: 4 }}>
      {cat.map(([k, label]) => (
        <label
          key={k}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: '13.5px',
            cursor: 'pointer',
          }}
        >
          <input
            type='radio'
            name={name}
            value={k}
            defaultChecked={value === k}
            style={{ accentColor: '#2743A6' }}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function YesNo({
  label,
  name,
  value,
}: {
  label: string;
  name: string;
  value?: boolean | null;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#3A3F4A' }}>
        {label}
      </span>
      <div style={{ display: 'flex', gap: 14 }}>
        {(['nao', 'sim'] as const).map(v => (
          <label
            key={v}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: '13.5px',
              cursor: 'pointer',
            }}
          >
            <input
              type='radio'
              name={name}
              value={v}
              defaultChecked={value === (v === 'sim')}
              style={{ accentColor: '#2743A6' }}
            />
            {v === 'sim' ? 'Sim' : 'Não'}
          </label>
        ))}
      </div>
    </div>
  );
}

function YesNoWhich({
  label,
  name,
  whichName,
  value,
  which,
  danger,
}: {
  label: string;
  name: string;
  whichName: string;
  value?: boolean | null;
  which?: string | null;
  danger?: boolean;
}) {
  const [yes, setYes] = useState(value === true);
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns:
          'minmax(220px, 1fr) minmax(120px, auto) minmax(200px, 2fr)',
        gap: '6px 14px',
        alignItems: 'center',
      }}
    >
      <span style={{ fontSize: '13.5px', color: '#1C2233' }}>{label}</span>
      <div style={{ display: 'flex', gap: 14 }}>
        {(['nao', 'sim'] as const).map(v => (
          <label
            key={v}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: '13.5px',
              cursor: 'pointer',
            }}
          >
            <input
              type='radio'
              name={name}
              value={v}
              defaultChecked={value === (v === 'sim')}
              onChange={() => setYes(v === 'sim')}
              style={{ accentColor: danger ? '#B3261E' : '#2743A6' }}
            />
            {v === 'sim' ? 'Sim' : 'Não'}
          </label>
        ))}
      </div>
      <input
        className='cdc-field'
        name={whichName}
        defaultValue={which ?? ''}
        placeholder='Qual?'
        disabled={!yes}
        style={{ ...inputStyle, opacity: yes ? 1 : 0.5 }}
      />
    </div>
  );
}