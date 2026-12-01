'use client';
// Presentational pieces for the chat view. No service calls and no state beyond local UI state.
import { VerificationWarning } from './verification-warning';
import { useState } from 'react';
import { AnswerVisuals } from './answer-visuals';
import { PresentationBoundary } from './presentation-boundary';
import { extractionFactors, categorizedFactors, factorCategory as category, type ModelFactor } from '../lib/model-factors';
import { factLabel, factText } from '../lib/fact-presentation';
import { type CalculationResponse } from '../lib/calculation-contract';
import type { Assumption, ExtractionResponse } from '../lib/extraction';
import { money } from '../lib/workspace-model';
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

export { category };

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
  return { income, spending, months, surplus, projected: surplus * months };
}

function surplusFactor(preview: NonNullable<ReturnType<typeof savingsPreview>>): ModelFactor {
  return {
    variable: 'monthly_surplus', value: preview.surplus, unit: '$/month', role: 'derived', source: 'inferred',
    source_detail: `Monthly income (${money(preview.income)}) minus monthly spending (${money(preview.spending)})`,
  };
}

function summaryFactors(extraction: ExtractionResponse, math?: CalculationResponse | null) {
  const original = extractionFactors(extraction);
  const factors = new Map(original.map(factor => [factor.variable, factor]));
  for (const factor of math?.factors ?? []) {
    const previous = factors.get(factor.variable);
    // Older calculators omit profile evidence on their response factors.
    if (previous && category(previous) === 'profile' && previous.value === factor.value &&
        previous.source_detail === factor.source_detail) continue;
    factors.set(factor.variable, factor);
  }
  const preview = savingsPreview(extraction, original);
  if (preview) {
    // Older extractions do not carry the calculated surplus.
    if (!factors.has('monthly_surplus') || factors.get('monthly_surplus')?.role === 'missing') {
      factors.set('monthly_surplus', surplusFactor(preview));
    }
    if (!factors.has('projected_new_savings')) {
      factors.set('projected_new_savings', {
        variable: 'projected_new_savings', value: preview.projected, unit: '$', role: 'derived',
        source: 'inferred', source_detail: 'Monthly surplus multiplied by the number of months',
      });
    }
  }
  for (const question of extraction.clarification_questions) {
    if (!question.required) continue;
    const originalFactor = original.find(factor => factor.variable === question.target_variable);
    if (originalFactor && originalFactor.value !== null) continue;
    factors.set(question.target_variable, originalFactor ?? {
      variable: question.target_variable, value: null, unit: null, role: 'missing',
      source: 'missing', source_detail: question.question,
    });
  }
  return { factors: [...factors.values()], preview };
}

function summaryTarget(extraction: ExtractionResponse, math?: CalculationResponse | null) {
  const target = math?.target_variable ?? extraction.target_variable;
  return target === 'monthly_surplus' && extraction.monthly_surplus_clarified ? undefined : target;
}

// Clicking a chip pre-fills the composer so corrections happen in conversation.
export function Understood({ extraction, math, onPick }: { extraction: ExtractionResponse; math?: CalculationResponse | null; onPick: (text: string) => void }) {
  const { factors, preview } = summaryFactors(extraction, math);
  const target = summaryTarget(extraction, math);
  const groups = categorizedFactors(factors.filter(f => f.variable !== 'goal_description'), target);
  return <div>
    <p className={s.bubbleText}>{typeof extraction.assistant_message === 'string' && extraction.assistant_message.trim() ? extraction.assistant_message : extraction.goal_summary || 'Here is what I understood.'}</p>
    {preview && <p className={s.bubbleText}>I calculated that you have about {money(Math.abs(preview.surplus))} {preview.surplus < 0 ? 'more in spending than income' : 'left'} each month ({money(preview.income)} − {money(preview.spending)}). If your income and spending stay about the same, {preview.projected < 0 ? 'your savings could decrease by about' : 'you could set aside about'} {money(Math.abs(preview.projected))} over {preview.months} {preview.months === 1 ? 'month' : 'months'}.</p>}
    {groups.map(g => <div key={g.source} className={s.chipGroup}>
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
  const [open, setOpen] = useState(false);
  return <section className={s.reasoning} aria-label="Check how I worked it out">
    <button type="button" className={s.reasoningToggle} aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <span>Check how I worked it out</span><span className={s.link}>{open ? 'Hide' : 'Show'}</span></button>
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
  const { factors, preview } = extraction ? summaryFactors(extraction, math) : { factors: [], preview: null };
  return <aside className={s.sheet} aria-label="Working sheet">
    <h2>Working sheet</h2>
    {!extraction ? intro && <SheetIntro profileSummary={profileSummary} onProfile={onProfile} /> :
      categorizedFactors(factors, summaryTarget(extraction, math)).map(group =>
        <section key={group.source} className={s.sheetGroup}>
          <h3><span className={`${s.dot} ${s[group.source === 'profile' ? 'fromProfile' : group.source]}`} aria-hidden="true" /> {group.title}</h3>
          <ul aria-label={group.title}>{group.factors.map(a => <li key={a.variable} data-source={group.source} title={`${group.title}: ${a.source_detail}`}>
            <span className={s.sheetLabel}>{factLabel(a.variable)}</span><strong className={s.sheetValue}>{factText(a.value, a.unit, a.variable)}</strong></li>)}</ul>
        </section>
      )}
    {preview && <><h2>The math</h2>
      <p className={s.sheetMath}><strong>1. Monthly surplus</strong><br />{money(preview.income)} − {money(preview.spending)} = {money(preview.surplus)}/mo</p>
      <p className={s.sheetMath}><strong>2. Projected new savings</strong><br />{money(preview.surplus)} × {preview.months} = {money(preview.projected)}</p>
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
      <div><dt><span className={`${s.dot} ${s.fromProfile}`} aria-hidden="true" />From your profile</dt><dd>saved on this device</dd></div>
      <div><dt><span className={`${s.dot} ${s.inferred}`} aria-hidden="true" />I inferred</dt><dd>worked out from the available information</dd></div>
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
