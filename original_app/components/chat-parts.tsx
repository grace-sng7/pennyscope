'use client';
// Presentational pieces for the chat view. No service calls and no state beyond local UI state.
import { VerificationWarning } from './verification-warning';
import { useState } from 'react';
import { AnswerVisuals } from './answer-visuals';
import { PresentationBoundary } from './presentation-boundary';
import { extractionFactors, factorGroups, displayFactors, ROLE_SOURCE, type ModelFactor } from '../lib/model-factors';
import { factLabel, factText } from '../lib/fact-presentation';
import { type CalculationResponse } from '../lib/calculation-contract';
import type { Assumption, ExtractionResponse } from '../lib/extraction';
import { money } from '../lib/workspace-model';
import { fromProfile } from '../lib/profile';
import type { Reasoning } from '../lib/reasoning';
import s from '../app/chat/chat.module.css';

export function show(a: Pick<Assumption, 'value' | 'unit'>): string {
  if (a.value === null || a.value === '') return 'unknown';
  const unit = a.unit ?? '';
  if (typeof a.value === 'number') {
    if (unit.startsWith('$')) return `${money(a.value)}${unit === '$/month' ? '/mo' : unit === '$/occurrence' ? ' each time' : ''}`;
    return `${a.value.toLocaleString('en-US')}${unit && unit !== 'text' ? ` ${unit}` : ''}`;
  }
  return a.value;
}

// One rule for every place a value is shown (chips, working sheet): the factor's role, not its source.
// The backend keeps approximate amounts the user supplied as role=known with source=inferred, so the
// source alone would wrongly show something the user said as "I worked out".
// known -> You told me (stated), derived -> I worked out (inferred), missing -> Still unknown; profile values apart.
export type Category = 'stated' | 'inferred' | 'missing' | 'profile';
export const category = (f: ModelFactor): Category => fromProfile(f) ? 'profile' : ROLE_SOURCE[f.role] ?? f.source;
const CATEGORY_TEXT: Record<Category, string> = { stated: 'you told me', inferred: 'I worked out', missing: 'still unknown', profile: 'from your profile' };

function savingsPreview(extraction: ExtractionResponse, factors: ModelFactor[]) {
  if (extraction.model !== 'savings_goal' || !['projected_savings', 'affordability_status'].includes(extraction.target_variable ?? '')) return null;
  if (!extraction.clarification_questions.some(q => q.required && ['available_savings', 'current_savings'].includes(q.target_variable))) return null;

  const value = (...names: string[]) => factors.find(f => names.includes(f.variable) && f.relevant !== false && typeof f.value === 'number')?.value;
  const income = value('monthly_income');
  const spending = value('monthly_spending', 'monthly_expenses');
  const months = value('months', 'contribution_months', 'goal_deadline');
  if (typeof income !== 'number' || typeof spending !== 'number' || typeof months !== 'number' ||
      !Number.isInteger(months) || months <= 0 ||
      value('monthly_contribution', 'monthly_savings', 'deposit_amount') != null ||
      factors.some(f => f.variable === 'contribution_entries' && f.value != null)) return null;

  const surplus = income - spending;
  return { income, spending, months, surplus, projected: Math.max(0, surplus) * months };
}

function surplusFactor(preview: NonNullable<ReturnType<typeof savingsPreview>>): ModelFactor {
  return {
    variable: 'monthly_surplus', value: preview.surplus, unit: '$/month', role: 'derived', source: 'inferred',
    source_detail: `Monthly income (${money(preview.income)}) minus monthly spending (${money(preview.spending)})`,
  };
}

// Read-only summary of what the model understood. Clicking a chip pre-fills the composer, so
// corrections happen in conversation rather than in form fields.
export function Understood({ extraction, onPick }: { extraction: ExtractionResponse; onPick: (text: string) => void }) {
  const factors = extractionFactors(extraction);
  const preview = savingsPreview(extraction, factors);
  const visible = preview ? [...factors.filter(f => f.variable !== 'monthly_surplus'), surplusFactor(preview)] : factors;
  const base = factorGroups(visible.filter(a => a.variable !== 'goal_description' && (extraction.factors || !(a.variable === 'monthly_surplus' && a.source === 'missing'))), extraction.target_variable);
  // Values the backend took from the saved profile get their own group, right after what the user said.
  const groups = base.flatMap(g => {
    const mine = g.factors.filter(f => !fromProfile(f)), saved = g.factors.filter(fromProfile);
    return [...(mine.length ? [{ ...g, key: g.source as string, factors: mine }] : []), ...(saved.length ? [{ ...g, key: 'profile', source: 'profile' as const, title: 'From your profile', factors: saved }] : [])];
  });
  return <div>
    <p className={s.bubbleText}>{typeof extraction.assistant_message === 'string' && extraction.assistant_message.trim() ? extraction.assistant_message : extraction.goal_summary || 'Here is what I understood.'}</p>
    {preview && <p className={s.bubbleText}>I calculated that you have about {money(Math.abs(preview.surplus))} {preview.surplus < 0 ? 'more in spending than income' : 'left'} each month ({money(preview.income)} − {money(preview.spending)}). If your income and spending stay about the same, you could set aside about {money(preview.projected)} over {preview.months} {preview.months === 1 ? 'month' : 'months'}.</p>}
    {groups.map(g => <div key={g.key} className={s.chipGroup}>
      <span className={s.chipCaption} data-source={g.source}>{g.title}</span>
      <div className={s.chips}>{g.factors.map(a => <button key={a.variable} type="button" className={`${s.chip} ${s[g.source === 'profile' ? 'fromProfile' : g.source]}`} title={`${a.source}: ${a.source_detail}`}
        onClick={() => onPick(preview && a.variable === 'monthly_surplus' ? 'I can actually set aside ' : `Actually, ${factLabel(a.variable).toLowerCase()} is `)}>
        <span>{factLabel(a.variable)}</span>{a.role !== 'missing' && <strong>{factText(a.value, a.unit, a.variable)}</strong>}</button>)}</div>
    </div>)}
    <p className={s.hint}>Tap anything to correct it, or just tell me in your own words.</p>
  </div>;
}

export function Typing() {
  return <span className={s.typing} aria-label="Thinking"><i /><i /><i /></span>;
}

export function QuickReplies({ replies, onPick, disabled }: { replies: string[]; onPick: (text: string) => void; disabled: boolean }) {
  return <div className={s.replies}>{replies.map(r => <button key={r} type="button" disabled={disabled} onClick={() => onPick(r)}>{r}</button>)}</div>;
}

export function QuestionText({ text, verification }: { text: string; verification?: CalculationResponse['verification'] }) {
  return <p className={s.bubbleText}>{text}<VerificationWarning verification={verification} /></p>;
}

// Keep the answer box independent of inputs, worksheet data and presentation details.
export function AnswerCard({ response }: { response: CalculationResponse; interactive: boolean; params: Record<string, string>; onParam: (key: string, value: string) => void }) {
  const ok = response.status === 'ready' || response.status === 'conditional';
  if (!ok) return <QuestionText text={response.message ?? ''} verification={response.verification} />;
  return <div className={`${s.answer} ${s.answerBox}`}>
    <p className={s.headline}>{response.answer.headline}<VerificationWarning verification={response.verification} /></p>
    {response.narrative && <PresentationBoundary resetKey={response.narrative} fallback={null}><p className={`${s.explain} ${s.answerExplanation}`}>{response.narrative.text}</p></PresentationBoundary>}
  </div>;
}

// Charts, math disclosure and what-if interactions live below
// the answer. Each optional section can fail without taking the answer with it.
export function AnswerSupporting({ response, interactive, disabled, onAsk }: { response: CalculationResponse; interactive: boolean; disabled: boolean; onAsk: (text: string) => void }) {
  if (response.status !== 'ready' && response.status !== 'conditional') return null;
  return <div className={s.supporting} aria-label="Supporting explanation">
    {response.visuals && <PresentationBoundary resetKey={response.visuals} fallback={null}><AnswerVisuals v={response.visuals} /></PresentationBoundary>}
    {response.reasoning?.route.path === 'model' ? <ReasoningPanel r={response.reasoning} /> : <MathPanel response={response} />}
    {interactive && !!response.narrative?.suggestions.length && <div><span className={s.chipCaption}>Try a what-if</span><QuickReplies replies={response.narrative.suggestions} disabled={disabled} onPick={onAsk} /></div>}
  </div>;
}

const HOW: Record<string, string> = { stated: 'you told me', inferred: 'I inferred', profile: 'from your profile' };
const cleanNote = (note: string) => note.replace(/^(Inferred|From your message):\s*/i, '');

// The model's working, in order: the model it picked, the inputs it used, then each formula with the numbers in.
function ReasoningPanel({ r }: { r: Reasoning }) {
  const [open, setOpen] = useState(true);
  return <section className={s.reasoning} aria-label="How I worked it out">
    <button type="button" className={s.reasoningToggle} aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <span>How I worked it out</span><span className={s.link}>{open ? 'Hide' : 'Show'}</span></button>
    {open && <ol className={s.stages}>
      <li><h4 className={s.stageTitle}>Picked a model</h4>
        <p className={s.routeLine}><strong>{r.route.path === 'model' ? r.route.title : 'Free thinking'}</strong>{r.route.reason && <> · {r.route.reason}</>}</p></li>
      {r.assumptions.length > 0 && <li><h4 className={s.stageTitle}>What I used</h4>
        <ul className={s.usedList}>{r.assumptions.map(a => <li key={a.variable} data-how={a.how}>
          <span className={s.usedLabel}>{factLabel(a.variable)}</span><strong className={s.usedValue}>{factText(a.value, a.unit, a.variable)}</strong>
          <span className={s.usedHow} data-how={a.how}>{HOW[a.how]}</span>
          {a.how === 'inferred' && cleanNote(a.note) && <span className={s.usedNote}>{cleanNote(a.note)}</span>}</li>)}</ul>
        {r.notes.map((n, i) => <p key={i} className={s.muted}>Assumes: {n.replace(/^Assumes\s+/i, '')}</p>)}</li>}
      {r.steps.length > 0 && <li><h4 className={s.stageTitle}>Ran the formulas</h4>
        <ol className={s.workSteps}>{r.steps.map((st, i) => <li key={i}>
          <div className={s.stepHead}><span>{st.label}</span><strong>{st.result}</strong></div>
          {st.formula && <div className={s.stepFormula}>{st.formula}</div>}
          {st.work && <code className={s.stepWork}>{st.work} {/[≥<>]/.test(st.work) ? '→' : '='} {st.result}</code>}
        </li>)}</ol></li>}
    </ol>}
  </section>;
}

function MathPanel({ response }: { response: CalculationResponse }) {
  const [open, setOpen] = useState(false);
  if (!response.explanations.length && !response.assumptions.length && !response.limitations.length) return null;
  return <div className={s.math}><button type="button" className={s.link} aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide the math' : 'Show the math'}</button>
    {open && <div>{response.explanations.map((step, i) => <p key={i}><strong>{step.label}</strong><br />{step.text}</p>)}
      {response.assumptions.map(item => <p key={item.id} className={s.muted}>Assumption: {item.text}</p>)}
      {response.limitations.map((item, i) => <p key={i} className={s.muted}>{item}</p>)}</div>}
  </div>;
}

// Always-visible record of every value and where it came from: the "framework in the background".
// intro: the home page shows a short explainer here. In a chat the sheet stays blank until values arrive.
export function WorkingSheet({ extraction, math, profileSummary, onProfile, intro = false }: { extraction: ExtractionResponse | null; math: CalculationResponse | null; profileSummary?: string; onProfile?: () => void; intro?: boolean }) {
  const factors = new Map(extraction ? extractionFactors(extraction).map(f => [f.variable, f]) : []);
  for (const factor of math?.factors ?? []) factors.set(factor.variable, factor);
  const preview = extraction && savingsPreview(extraction, extractionFactors(extraction));
  if (extraction && preview) {
    const surplus = surplusFactor(preview);
    factors.set(surplus.variable, surplus);
    for (const q of extraction.clarification_questions) {
      if (!q.required || !['available_savings', 'current_savings'].includes(q.target_variable)) continue;
      factors.set(q.target_variable, { variable: q.target_variable, value: null, unit: '$', role: 'missing', source: 'missing', source_detail: q.question });
    }
  }
  return <aside className={s.sheet} aria-label="Working sheet">
    <h2>Working sheet</h2>
    {!extraction ? intro && <SheetIntro profileSummary={profileSummary} onProfile={onProfile} /> : <ul>
      {displayFactors([...factors.values()], math?.target_variable ?? extraction.target_variable).map(a => <li key={a.variable} data-source={category(a)} title={`${CATEGORY_TEXT[category(a)]}: ${a.source_detail}`}>
        <span className={`${s.dot} ${s[category(a) === 'profile' ? 'fromProfile' : category(a)]}`} aria-label={CATEGORY_TEXT[category(a)]} /><span className={s.sheetLabel}>{factLabel(a.variable)}</span><strong className={s.sheetValue}>{factText(a.value, a.unit, a.variable)}</strong></li>)}</ul>}
    {extraction && <p className={s.legend}><span className={`${s.dot} ${s.stated}`} /> stated <span className={`${s.dot} ${s.fromProfile}`} /> profile <span className={`${s.dot} ${s.inferred}`} /> inferred <span className={`${s.dot} ${s.missing}`} /> missing</p>}
    {preview && <><h2>The math</h2>
      <p className={s.sheetMath}><strong>1. Monthly surplus</strong><br />{money(preview.income)} − {money(preview.spending)} = {money(preview.surplus)}/mo</p>
      <p className={s.sheetMath}><strong>2. Projected new savings</strong><br />{money(Math.max(0, preview.surplus))} × {preview.months} = {money(preview.projected)}</p>
    </>}
    {!preview && math && (math.status === 'ready' || math.status === 'conditional') && (math.reasoning?.steps.length
      ? <><h2>The math</h2>{math.reasoning.steps.map((st, i) => <p key={i} className={s.sheetMath}><strong>{i + 1}. {st.label === 'Monthly contribution' && st.formula === 'Monthly income − Monthly spending' ? 'Monthly surplus' : st.label}</strong><br />{st.work ? `${st.work} ${/[≥<>]/.test(st.work) ? '→' : '='} ${st.result}` : st.result}</p>)}</>
      : math.explanations.length > 0 && <><h2>The math</h2>{math.explanations.map((e, i) => <p key={i} className={s.sheetMath}><strong>{e.label}</strong><br />{e.text}</p>)}</>)}
  </aside>;
}

// Home-page version of the sheet: a sample of how values will appear, what the markings mean, and the flow.
function SheetIntro({ profileSummary, onProfile }: { profileSummary?: string; onProfile?: () => void }) {
  return <div className={s.sheetIntro}>
    <p className={s.sheetNote}>fills in as we talk. It looks like this:</p>
    <ul aria-label="Example working sheet">
      <li data-source="stated"><span className={`${s.dot} ${s.stated}`} aria-hidden="true" /><span className={s.sheetLabel}>Monthly income</span><strong className={s.sheetValue}>$2,400/mo</strong></li>
      <li data-source="inferred"><span className={`${s.dot} ${s.inferred}`} aria-hidden="true" /><span className={s.sheetLabel}>Goal amount</span><strong className={s.sheetValue}>$2,500</strong></li>
      <li data-source="missing"><span className={`${s.dot} ${s.missing}`} aria-hidden="true" /><span className={s.sheetLabel}>Current savings</span><strong className={s.sheetValue}>unknown</strong></li>
    </ul>
    <dl className={s.keyList}>
      <div><dt><span className={`${s.dot} ${s.stated}`} aria-hidden="true" />You told me</dt><dd>straight from your words</dd></div>
      <div><dt><span className={`${s.dot} ${s.fromProfile}`} aria-hidden="true" />Profile</dt><dd>saved on this device</dd></div>
      <div><dt><span className={`${s.dot} ${s.inferred}`} aria-hidden="true" />I worked out</dt><dd>my estimate, so check it</dd></div>
      <div><dt><span className={`${s.dot} ${s.missing}`} aria-hidden="true" />Still unknown</dt><dd>I still need it</dd></div>
    </dl>
    <h3 className={s.sheetSub}>How it goes</h3>
    <ol className={s.steps}><li>I show what I understood</li><li>A calculator does the math</li><li>You change anything, see it move</li></ol>
    {onProfile && <div className={s.stickyNote}>
      <p>{profileSummary ? <>Using your profile: {profileSummary}</> : 'Tired of typing your income and monthly commitments every time? Save them once.'}</p>
      <button type="button" onClick={onProfile}>{profileSummary ? 'Edit profile' : 'Set up profile'}</button>
    </div>}
  </div>;
}

// The four-step progression guides the conversation but is not shown as steps: just a quiet status line.
const STATUS = ['Getting the picture', 'A couple of questions', 'Running the numbers', 'Here’s where you stand'];
export function Status({ stage, active }: { stage: number; active: boolean }) {
  return active ? <p className={s.status} role="status">{STATUS[stage]}</p> : null;
}
